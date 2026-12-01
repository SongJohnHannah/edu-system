import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import { chromium } from '@playwright/test'

if (process.env.TEST_ISOLATED_MYSQL !== '1' || process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '3307') {
  throw new Error('图书馆集成测试只允许本机 3307 隔离 MySQL')
}

const config = { host: '127.0.0.1', port: 3307, user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', multipleStatements: true }
const db = await mysql.createConnection(config)
const name = `edu_system_test_library_${process.pid}_${Date.now()}`
let conn, pool, server, browser, created = false

const isbn = '9787536692930'
const jpeg = (data) => ({ name: 'test.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(data.split(',')[1], 'base64') })

async function coverPhoto(page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 600
    canvas.height = 850
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f4f0dd'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.font = 'bold 94px Microsoft YaHei, sans-serif'
    ctx.fillStyle = '#252d20'
    ctx.fillText('三体', 75, 230)
    ctx.font = '32px Microsoft YaHei, sans-serif'
    ctx.fillText('刘慈欣 著', 82, 370)
    ctx.fillText('重庆出版社', 82, 765)
    return canvas.toDataURL('image/jpeg', 0.94)
  })
}

async function barcodePhoto(page, isbn) {
  return page.evaluate(value => {
    const left = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011']
    const even = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111']
    const parity = 'LGGLGL' // EAN-13 begins with 9.
    const bits = '101' + [...value.slice(1, 7)].map((digit, index) => (parity[index] === 'L' ? left : even)[digit]).join('') +
      '01010' + [...value.slice(7)].map(digit => left[digit].replace(/[01]/g, bit => bit === '0' ? '1' : '0')).join('') + '101'
    const canvas = document.createElement('canvas')
    canvas.width = 715
    canvas.height = 270
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'
    for (let i = 0; i < bits.length; i++) if (bits[i] === '1') ctx.fillRect(70 + i * 6, 40, 6, 190)
    return canvas.toDataURL('image/jpeg', 0.98)
  }, isbn)
}

try {
  const [[identity]] = await db.query('SELECT @@port AS port, @@datadir AS datadir')
  assert.equal(Number(identity.port), 3307)
  assert.match(String(identity.datadir).replaceAll('\\', '/').toLowerCase(), /\/\.qa\/mysql\/$/)
  await db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
  created = true
  conn = await mysql.createConnection({ ...config, database: name })
  for (const file of ['001_initial_schema.sql', '006_teacher_soft_delete.sql', '018_library.sql']) {
    let sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8')
    if (file.startsWith('001_')) sql = sql.replace(/CREATE DATABASE IF NOT EXISTS edu_system[^;]*;/i, '').replace(/USE edu_system;/i, '')
    await conn.query(sql)
  }

  const password = randomBytes(18).toString('base64url')
  const hash = await bcrypt.hash(password, 10)
  await conn.query("INSERT INTO teachers (id, name, status) VALUES ('teacher-a', '甲老师', 'active'), ('teacher-b', '乙老师', 'active')")
  await conn.query("INSERT INTO students (id, name, status) VALUES ('student-a', '小文', 'active'), ('student-b', '小余', 'active'), ('archived', '已归档学生', 'deleted')")
  await conn.query('INSERT INTO users (id, username, password_hash, role, teacher_id, display_name) VALUES ?', [[
    ['u1', 'library-a', hash, 'teacher', 'teacher-a', '甲老师'],
    ['u2', 'library-b', hash, 'teacher', 'teacher-b', '乙老师'],
    ['u3', 'library-admin', hash, 'admin', null, '管理员']
  ]])

  process.env.DB_NAME = name
  process.env.DB_USER = config.user
  process.env.DB_PASSWORD = config.password
  process.env.DB_SSL = '0'
  process.env.PORT = '0'
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  ;({ server } = await import('../src/index.js'))
  pool = (await import('../src/config/database.js')).default
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const call = (path, token, method = 'GET', payload) => fetch(`${base}/edusystem/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  })
  async function login(username) {
    const response = await call('/auth/login', '', 'POST', { username, password })
    assert.equal(response.status, 200)
    return response.json()
  }

  const teacher = await login('library-a')
  const other = (await login('library-b')).accessToken
  const admin = await login('library-admin')
  assert.equal((await call('/library/books', '')).status, 401)
  assert.equal((await call('/library/loans', '', 'POST', {})).status, 401)
  assert.equal((await call('/library/loans/anything/return', '', 'PUT', {})).status, 401)
  const adminStudents = await call('/library/students', admin.accessToken)
  assert.equal(adminStudents.status, 200)
  assert.deepEqual((await adminStudents.json()).map(student => student.id).sort(), ['student-a', 'student-b'])

  browser = await chromium.launch({ headless: true, channel: process.env.UI_BROWSER_CHANNEL || undefined })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  // The dashboard only serves as a navigation entry in this test.
  await context.route('**/edusystem/api/**', route => new URL(route.request().url()).pathname.startsWith('/edusystem/api/library/')
    ? route.continue() : route.fulfill({ json: [] }))
  await context.addInitScript(login => {
    localStorage.setItem('user', JSON.stringify(login.user))
    localStorage.setItem('access_token', login.accessToken)
    localStorage.setItem('refresh_token', login.refreshToken)
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.audio !== false || constraints.video.facingMode.ideal !== 'environment') throw new Error('需要后置相机，无需麦克风')
      const frame = new Image()
      frame.src = window.libraryCameraFrame
      await frame.decode()
      const canvas = document.createElement('canvas')
      canvas.width = frame.width
      canvas.height = frame.height
      const ctx = canvas.getContext('2d')
      const stream = canvas.captureStream(24)
      const [track] = stream.getTracks()
      window.libraryCameraTrack = track
      const timer = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(timer)
        else ctx.drawImage(frame, 0, 0)
      }, 50)
      return stream
    }
  }, teacher)
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`${base}/library/borrow`)
  const libraryNavigation = page.getByRole('navigation', { name: '图书馆导航' })
  await libraryNavigation.waitFor()
  assert.equal(await page.locator('.mobile-tab-bar').count(), 0)
  assert.equal(await page.getByRole('button', { name: '拍条码', exact: true }).isDisabled(), true)
  await page.locator('#library-student').click()
  await page.locator('.n-base-select-option').filter({ hasText: '小文' }).click()
  assert.equal(await page.getByText('已归档学生', { exact: true }).count(), 0)
  const barcode = await barcodePhoto(page, isbn)
  const cover = await coverPhoto(page)
  async function takePhoto(label, data) {
    await page.evaluate(image => { window.libraryCameraFrame = image }, data)
    await page.getByRole('button', { name: label, exact: true }).click()
    const camera = page.getByRole('dialog', { name: label })
    await camera.getByRole('button', { name: '拍照识别' }).click()
    await camera.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.libraryCameraTrack.readyState), 'ended')
  }
  await takePhoto('拍条码', barcode)
  await page.getByText('首次录入', { exact: true }).waitFor().catch(async error => {
    throw new Error(`条码照片未进入首次录入：${await page.locator('.library-panel').innerText()}`, { cause: error })
  })
  assert.equal(await page.getByLabel('ISBN', { exact: true }).inputValue(), isbn)

  const ocrResult = await call('/library/covers/recognize', admin.accessToken, 'POST', { cover })
  if (process.env.LIBRARY_MEDIAOCR_ROOT) {
    assert.equal(ocrResult.status, 200)
    assert.equal((await ocrResult.json()).titles[0], '三体')
  } else assert.equal(ocrResult.status, 503)
  await takePhoto('拍封面', cover)
  await page.getByRole('img', { name: '图书封面' }).waitFor()
  const title = page.getByLabel('书名', { exact: true })
  await title.fill('三体（教师修改）')
  await page.getByRole('button', { name: '确认借出' }).click()
  await page.getByText('已为小文借出《三体（教师修改）》一本').waitFor()
  const { book } = await (await call(`/library/books/lookup?isbn=${isbn}`, other)).json()
  assert.equal(book.title, '三体（教师修改）')
  assert.match(book.cover, /^data:image\/jpeg;base64,/)
  assert.ok(book.cover.length <= 58_000 && book.cover.length < cover.length)
  const denied = await call('/library/loans', other, 'POST', { requestId: randomUUID(), studentId: 'archived', book: { id: book.id } })
  assert.equal(denied.status, 404)

  const loan = { requestId: randomUUID(), studentId: 'student-b', book: { id: book.id } }
  const attempts = await Promise.all([1, 2].map(() => call('/library/loans', other, 'POST', loan)))
  assert.deepEqual(attempts.map(response => response.status), [201, 201])
  await conn.execute("UPDATE library_loans SET borrowed_at = DATE_SUB(borrowed_at, INTERVAL 2 DAY) WHERE student_id = 'student-b'")
  const pending = await (await call('/library/loans', teacher.accessToken)).json()
  assert.deepEqual(pending.items.map(item => [item.studentName, item.daysOut]), [['小余', 2], ['小文', 0]])

  await libraryNavigation.getByRole('link', { name: '还书', exact: true }).click()
  await page.locator('.library-panel input[type="file"]').last().setInputFiles(jpeg(barcode))
  await page.getByRole('radio', { name: /^小余/ }).waitFor()
  assert.equal(await page.getByRole('button', { name: '确认归还' }).isDisabled(), true)
  await page.getByRole('radio', { name: /^小余/ }).check()
  await page.getByRole('button', { name: '确认归还' }).click()
  await page.getByText('已归还 小余 的《三体（教师修改）》一本').waitFor()
  await page.getByLabel('ISBN', { exact: true }).fill(isbn)
  await page.getByRole('button', { name: '查找 ISBN' }).click()
  await page.getByRole('radio', { name: /^小文/ }).waitFor()
  assert.equal(await page.getByRole('radio', { name: /^小文/ }).isChecked(), true)
  await libraryNavigation.getByRole('link', { name: '记录', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: '历史记录' }).click()
  await page.getByRole('cell', { name: '小余' }).waitFor()
  assert.equal(await page.getByRole('cell', { name: '小文' }).count(), 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await libraryNavigation.getByRole('link', { name: '书库' }).click()
  await page.getByRole('button', { name: '编辑《三体（教师修改）》' }).click()
  await page.getByRole('heading', { name: '录入图书' }).waitFor()
  assert.equal(await page.getByRole('textbox', { name: '书名' }).inputValue(), '三体（教师修改）')
  await page.getByRole('link', { name: '返回教务系统' }).click()
  await page.getByRole('heading', { name: '教师工作台' }).waitFor()
  assert.deepEqual(pageErrors, [])

  const savedByAdmin = await call('/library/books', admin.accessToken, 'POST', { isbn: '9780306406157', title: '管理员录入测试', cover: book.cover })
  assert.equal(savedByAdmin.status, 201)
  const adminBook = await savedByAdmin.json()
  const adminRequest = { requestId: randomUUID(), studentId: 'student-b', book: { id: adminBook.id } }
  const borrowedByAdmin = await call('/library/loans', admin.accessToken, 'POST', adminRequest)
  assert.equal(borrowedByAdmin.status, 201)
  const adminLoan = await borrowedByAdmin.json()
  assert.equal(adminLoan.borrowedBy, '管理员')
  assert.equal((await call('/library/loans', admin.accessToken, 'POST', adminRequest)).status, 201)
  assert.equal((await call('/library/loans', teacher.accessToken, 'POST', adminRequest)).status, 409)
  const returnedByAdmin = await call(`/library/loans/${adminLoan.id}/return`, admin.accessToken, 'PUT')
  assert.equal(returnedByAdmin.status, 200)
  assert.equal((await returnedByAdmin.json()).returnedBy, '管理员')
  console.log('isolated library browser and HTTP passed')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  if (server) await new Promise(resolve => server.close(resolve))
  if (pool) await pool.end()
  if (conn) await conn.end()
  if (created) await db.query(`DROP DATABASE ${name}`)
  await db.end()
}
