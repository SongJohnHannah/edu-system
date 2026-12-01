const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('node:util')

const rootKey = 'LIBRARY_MEDIAOCR_ROOT'
const pythonKey = 'LIBRARY_MEDIAOCR_PYTHON'
const isWindows = process.platform === 'win32'

function usage() {
  console.log(`
用法
  node mediaocr-config.cjs check [--server-dir /路径/edu-system/server] [--cover /路径/封面.jpg]
  node mediaocr-config.cjs fix --root /路径/mediaocr [--python /路径/python] [--server-dir /路径/edu-system/server] [--cover /路径/封面.jpg]

省略 --server-dir 时，从 Linux 上运行中的 PM2 edu-system 读取工作目录。
fix 会先验证目标引擎，再备份 .env，仅更新两个 OCR 项。服务需要另行重启。
`.trim())
}

function runningBackend() {
  if (process.platform !== 'linux') return null
  const pm2Home = process.env.PM2_HOME || path.join(os.homedir(), '.pm2')
  try {
    const daemon = Number(fs.readFileSync(path.join(pm2Home, 'pm2.pid'), 'utf8').trim())
    if (!Number.isSafeInteger(daemon) || daemon <= 0 || !fs.statSync(path.join(pm2Home, 'rpc.sock')).isSocket()) return null
    process.kill(daemon, 0)
  } catch {
    return null
  }
  const pm2 = spawnSync('pm2', ['pid', 'edu-system'], { encoding: 'utf8', timeout: 5000 })
  const pids = (pm2.stdout || '').trim().split(/\r?\n/).filter(line => /^[1-9]\d*$/.test(line.trim()))
  if (pm2.status !== 0 || pids.length !== 1) return null
  const proc = `/proc/${pids[0].trim()}`
  try {
    const directory = fs.realpathSync(`${proc}/cwd`)
    try {
      const overrides = fs.readFileSync(`${proc}/environ`, 'utf8').split('\0').filter(line =>
        line.startsWith(`${rootKey}=`) || line.startsWith(`${pythonKey}=`))
      return { directory, overrides: Object.fromEntries(overrides.map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])) }
    } catch {
      return { directory, overrides: null }
    }
  } catch {
    return null
  }
}

function pythonAt(root) {
  return path.join(root, '.venv', isWindows ? 'Scripts/python.exe' : 'bin/python')
}

function runPython(python, args, cwd) {
  const result = spawnSync(python, ['-IB', ...args], { cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 256_000, windowsHide: true })
  if (result.error) throw new Error(`Python 调用失败（${result.error.code || result.error.message}）`)
  if (result.status !== 0) {
    const details = result.stderr.trim().split(/\r?\n/).slice(-4).join('\n')
    throw new Error(`Python / MediaOCR 检查失败（退出状态 ${result.status ?? result.signal}）\n${details}`)
  }
  return result.stdout.trim()
}

function verifyEngine(root, python, directory) {
  if (!root || !path.isAbsolute(root)) throw new Error(`${rootKey} 需要填写 MediaOCR 项目的绝对路径`)
  if (!path.isAbsolute(python)) throw new Error(`${pythonKey} 需要使用绝对路径`)
  fs.accessSync(path.join(root, 'server.py'), fs.constants.R_OK)
  fs.accessSync(python, fs.constants.X_OK)
  if (process.platform === 'linux') fs.accessSync(path.join(root, 'engine', 'wxocr'), fs.constants.X_OK)
  const command = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'import wcocr',
    'from server import _find_engine',
    'if _find_engine() is None: raise RuntimeError("MediaOCR engine files are missing")',
    'print(sys.version.split()[0])'
  ].join('\n')
  const version = runPython(python, ['-c', command, root], directory).split(/\r?\n/).at(-1)
  console.log(`MediaOCR 模块和引擎文件检查通过，Python ${version}`)
}

function testCover(python, root, bridge, cover, directory) {
  const image = path.resolve(cover)
  fs.accessSync(image, fs.constants.R_OK)
  const output = runPython(python, [bridge, root, image], directory)
  const { lines } = JSON.parse(output.split(/\r?\n/).at(-1))
  const count = lines?.filter(line => /\p{L}/u.test(line.text || '')).length || 0
  if (!count) throw new Error('MediaOCR 已运行，但这张封面没有读出文字')
  console.log(`封面识别通过，读到 ${count} 行文字`)
}

function envLine(key, value, dotenv) {
  for (const quote of ["'", '"', '`']) {
    const line = `${key}=${quote}${value}${quote}`
    if (!value.includes(quote) && dotenv.parse(line)[key] === value) return line
  }
  throw new Error(`${key} 包含 .env 无法安全保存的字符`)
}

function updateEnv(file, original, existing, changes, dotenv) {
  if (Object.entries(changes).every(([key, value]) => existing[key] === value)) {
    console.log('.env 中的 OCR 配置已经是指定值')
    return
  }
  const assignment = /^[\t ]*(?:export[\t ]+)?LIBRARY_MEDIAOCR_(?:ROOT|PYTHON)[\t ]*=[^\r\n]*(?:\r?\n|$)/gm
  const text = original.toString('utf8')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const retained = text.replace(assignment, '')
  const newLines = Object.entries(changes).map(([key, value]) => envLine(key, value, dotenv)).join(newline)
  const updated = `${retained}${retained && !retained.endsWith('\n') ? newline : ''}${newLines}${newline}`
  const parsed = dotenv.parse(updated)
  const expected = { ...existing, ...changes }
  if (Object.keys(parsed).length !== Object.keys(expected).length || Object.keys(expected).some(key => parsed[key] !== expected[key])) {
    throw new Error('更新会改变其他配置，请手动编辑这两个 OCR 项')
  }

  const stat = fs.statSync(file)
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edu-mediaocr-backup-'))
  const backup = path.join(backupDir, '.env')
  fs.writeFileSync(backup, original, { mode: 0o600, flag: 'wx' })
  console.log(`备份 ${backup}`)

  const stagingDir = fs.mkdtempSync(path.join(path.dirname(file), '.mediaocr-config-'))
  const staged = path.join(stagingDir, '.env')
  try {
    fs.writeFileSync(staged, updated, { mode: 0o600, flag: 'wx' })
    if (!isWindows) {
      const owner = fs.statSync(staged)
      if (owner.uid !== stat.uid || owner.gid !== stat.gid) fs.chownSync(staged, stat.uid, stat.gid)
      fs.chmodSync(staged, stat.mode & 0o777)
    }
    if (!fs.readFileSync(file).equals(original)) throw new Error('.env 在检查期间已被修改，请重新运行')
    fs.renameSync(staged, file)
  } finally {
    if (fs.existsSync(staged)) fs.unlinkSync(staged)
    fs.rmdirSync(stagingDir)
  }
  console.log('已更新 .env 中的两个 OCR 配置项')
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, 'server-dir': { type: 'string' },
    root: { type: 'string' }, python: { type: 'string' }, cover: { type: 'string' }
  } })
  if (values.help) return usage()
  const [mode] = positionals
  if (positionals.length !== 1 || !['check', 'fix'].includes(mode)) throw new Error('请指定 check 或 fix。用 --help 查看用法')
  if (mode === 'fix' && !values.root) throw new Error('fix 需要 --root /路径/mediaocr')
  if (mode === 'check' && (values.root || values.python)) throw new Error('check 读取已有配置。要指定路径请使用 fix')

  const backend = runningBackend()
  const target = values['server-dir'] || backend?.directory
  if (!target) throw new Error('未找到运行中的 PM2 edu-system，请用 --server-dir 指定后端目录')
  const directory = fs.realpathSync(target)
  const bridge = path.join(directory, 'scripts', 'library-cover-ocr.py')
  fs.accessSync(bridge, fs.constants.R_OK)
  const envFile = path.join(directory, '.env')
  console.log(`配置文件 ${envFile}`)
  if (!fs.existsSync(envFile)) throw new Error('这个目录没有 .env，请先核对部署目录和现有配置的加载方式')

  const file = fs.realpathSync(envFile)
  const original = fs.readFileSync(file)
  const dotenv = createRequire(path.join(directory, 'package.json'))('dotenv')
  const existing = dotenv.parse(original)
  const root = mode === 'fix' ? values.root : existing[rootKey] || ''
  const python = (mode === 'fix' ? values.python : existing[pythonKey]) || pythonAt(root)
  const overrides = backend?.directory === directory ? backend.overrides : null

  if (mode === 'fix') {
    verifyEngine(root, python, directory)
    if (values.cover) testCover(python, root, bridge, values.cover, directory)
    updateEnv(file, original, existing, { [rootKey]: root, [pythonKey]: python }, dotenv)
  }

  const effectiveRoot = overrides?.[rootKey] ?? root
  const effectivePython = (overrides?.[pythonKey] ?? (mode === 'fix' ? python : existing[pythonKey])) || pythonAt(effectiveRoot)
  const overridden = effectiveRoot !== root || effectivePython !== python
  if (overridden) console.log('PM2 启动时注入了不同的 OCR 路径。请在启动配置中同步这两个变量，再重启后端')
  else if (!overrides) console.log('本次只核对文件配置，未读到运行进程的启动环境')
  console.log(`${rootKey}=${effectiveRoot || '(未设置)'}`)
  console.log(`${pythonKey}=${effectiveRoot || overrides?.[pythonKey] || existing[pythonKey] ? effectivePython : '(未设置)'}`)

  if (mode === 'check' || overridden) {
    verifyEngine(effectiveRoot, effectivePython, directory)
    if (values.cover) testCover(effectivePython, effectiveRoot, bridge, values.cover, directory)
  }
  if (mode === 'fix') console.log('从教务项目根目录运行 npm run server:restart，然后重新拍一次封面')
  if (!values.cover) console.log('可用 check --cover /路径/封面.jpg 验证实际识别结果')
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
