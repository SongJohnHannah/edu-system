import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { decodeCover } from './libraryCover.js'

const run = promisify(execFile)
const bridge = fileURLToPath(new URL('../../scripts/library-cover-ocr.py', import.meta.url))
const error = (status, message) => Object.assign(new Error(message), { status })
let running = false

export function titleCandidates(lines = []) {
  const options = lines.flatMap(({ text, box }) => {
    const title = typeof text === 'string' ? text.trim().replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '') : ''
    const height = Math.max(0, Number(box?.bottom) - Number(box?.top)) || 0
    if (!title || [...title].length > 120 || !/\p{L}/u.test(title) || /^(ISBN\b|封面设计|图书在版编目|定价[ ：:]|著[ ：:]|译[ ：:])|出版社\s*$/i.test(title)) return []
    return [{ title, height }]
  })
  return [...new Set(options.sort((a, b) => b.height - a.height).map(option => option.title))].slice(0, 6)
}

export async function recognizeCover(cover) {
  const image = decodeCover(cover, 1_600_000, 1440)
  if (!image) throw error(400, '封面照片格式无效，请重新拍照或选择图片')
  const project = process.env.LIBRARY_MEDIAOCR_ROOT
  if (!project || !isAbsolute(project)) throw error(503, '封面识别尚未配置，请手动填写书名')
  const python = process.env.LIBRARY_MEDIAOCR_PYTHON || join(project, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  if (!isAbsolute(python)) throw error(503, '封面识别尚未配置，请手动填写书名')
  if (running) throw error(429, '封面识别正在处理其他照片，请稍后重试')
  running = true
  let directory
  try {
    directory = await mkdtemp(join(tmpdir(), 'edu-book-cover-'))
    const path = join(directory, 'cover.jpg')
    await writeFile(path, image, { mode: 0o600 })
    const { stdout } = await run(python, ['-IB', bridge, project, path], {
      timeout: 20_000,
      windowsHide: true,
      maxBuffer: 256_000
    })
    const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
    return { titles: titleCandidates(result.lines) }
  } catch {
    throw error(503, '封面识别暂不可用，可以手动填写书名')
  } finally {
    running = false
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}
