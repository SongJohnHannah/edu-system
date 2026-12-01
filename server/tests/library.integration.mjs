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
const bookSearchLabel = '书名或 ISBN'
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
      const { data, width, height } = window.libraryCameraFrames.shift()
      frame.src = data
      await frame.decode()
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      const stream = canvas.captureStream(24)
      const [track] = stream.getTracks()
      window.libraryCameraTracks.push(track)
      const scale = Math.min(width * 0.62 / frame.width, height * 0.55 / frame.height)
      const dw = frame.width * scale, dh = frame.height * scale
      const timer = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(timer)
        else {
          ctx.fillStyle = '#dcb083'
          ctx.fillRect(0, 0, width, height)
          ctx.drawImage(frame, (width - dw) / 2, (height - dh) / 2, dw, dh)
        }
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
  assert.equal(await page.getByRole('button', { name: '扫描 ISBN', exact: true }).isDisabled(), true)
  await page.locator('#library-student').click()
  await page.locator('.n-base-select-option').filter({ hasText: '小文' }).click()
  assert.equal(await page.getByText('已归档学生', { exact: true }).count(), 0)
  const barcode = await barcodePhoto(page, isbn)
  const cover = await coverPhoto(page)
  async function openCamera(label, data, width = 600, height = 960, nextPhoto) {
    await page.evaluate(frames => {
      window.libraryCameraFrames = frames
      window.libraryCameraTracks = []
    }, [{ data, width, height }, ...(nextPhoto ? [{ data: nextPhoto, width, height }] : [])])
    await page.getByRole('button', { name: label, exact: true }).click()
    return page.getByRole('dialog', { name: label })
  }
  async function checkRelease(camera, index = 0) {
    await camera.waitFor({ state: 'hidden' })
    await page.waitForFunction(trackIndex => window.libraryCameraTracks[trackIndex]?.readyState === 'ended', index)
  }
  const scan = await openCamera('扫描 ISBN', barcode, 600, 960, cover)
  await scan.waitFor({ state: 'visible' })
  assert.equal(await scan.getByRole('button', { name: '拍照识别' }).count(), 0)
  await page.getByText('首次录入', { exact: true }).waitFor().catch(async error => {
    throw new Error(`实时扫码未进入首次录入：${await page.locator('.library-panel').innerText()}`, { cause: error })
  })
  await checkRelease(scan)
  assert.equal(await page.getByLabel(bookSearchLabel, { exact: true }).inputValue(), isbn)
  assert.equal(await page.getByRole('region', { name: '图书资料', exact: true }).getByLabel(bookSearchLabel, { exact: true }).count(), 1)

  const ocrResult = await call('/library/covers/recognize', admin.accessToken, 'POST', { cover })
  if (process.env.LIBRARY_MEDIAOCR_ROOT) {
    assert.equal(ocrResult.status, 200)
    assert.equal((await ocrResult.json()).titles[0], '三体')
  } else assert.equal(ocrResult.status, 503)
  const coverCamera = page.getByRole('dialog', { name: '拍封面', exact: true })
  await coverCamera.locator('video').waitFor({ state: 'visible' })
  assert.equal(await coverCamera.locator('video').evaluate(video => getComputedStyle(video).objectFit), 'cover')
  const coverRequest = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/library/covers/recognize'))
  await coverCamera.getByRole('button', { name: '拍照识别' }).click()
  await checkRelease(coverCamera, 1)
  assert.ok((await coverRequest).postDataJSON().cover.length <= 640_000)
  await page.getByRole('img', { name: '图书封面' }).waitFor()
  const title = page.getByLabel('书名', { exact: true })
  if (process.env.LIBRARY_MEDIAOCR_ROOT) await page.waitForFunction(() => document.querySelector('#library-borrow-heading-title')?.value === '三体')
  const coverPixels = await page.getByRole('img', { name: '图书封面' }).evaluate(async image => {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    return Array.from(ctx.getImageData(Math.round(canvas.width * .05), Math.round(canvas.height * .05), 1, 1).data)
  })
  assert.ok(coverPixels[0] > 235 && coverPixels[1] > 224 && coverPixels[2] > 198, '裁剪后应保留封面，去掉桌面底色')
  await title.fill('三体（教师修改）')
  await page.getByRole('button', { name: '裁剪封面', exact: true }).click()
  const crop = page.getByRole('dialog', { name: '裁剪封面', exact: true })
  await crop.getByRole('button', { name: '左上角' }).press('ArrowRight')
  await crop.getByRole('button', { name: '确认裁剪' }).click()
  await page.getByRole('button', { name: '确认借出' }).click()
  await page.getByText('已为小文借出《三体（教师修改）》一本').waitFor()
  const { book } = await (await call(`/library/books/lookup?isbn=${isbn}`, other)).json()
  assert.equal(book.title, '三体（教师修改）')
  assert.match(book.cover, /^data:image\/jpeg;base64,/)
  assert.ok(book.cover.length <= 58_000 && book.cover.length < cover.length)
  const englishIsbn = '9780140328721'
  const englishBook = await call('/library/books', admin.accessToken, 'POST', { isbn: englishIsbn, title: '三体 / The Three Body Problem', cover: book.cover })
  assert.equal(englishBook.status, 201)
  const denied = await call('/library/loans', other, 'POST', { requestId: randomUUID(), studentId: 'archived', book: { id: book.id } })
  assert.equal(denied.status, 404)

  const loan = { requestId: randomUUID(), studentId: 'student-b', book: { id: book.id } }
  const attempts = await Promise.all([1, 2].map(() => call('/library/loans', other, 'POST', loan)))
  assert.deepEqual(attempts.map(response => response.status), [201, 201])
  await conn.execute("UPDATE library_loans SET borrowed_at = DATE_SUB(borrowed_at, INTERVAL 2 DAY) WHERE student_id = 'student-b'")
  const pending = await (await call('/library/loans', teacher.accessToken)).json()
  assert.deepEqual(pending.items.map(item => [item.studentName, item.daysOut]), [['小余', 2], ['小文', 0]])
  const partialIsbn = await call('/library/books?q=6692930', teacher.accessToken)
  assert.equal(partialIsbn.status, 200)
  assert.deepEqual((await partialIsbn.json()).items.map(item => item.isbn), [isbn])
  const noMatchingLoans = await call(`/library/loans?${new URLSearchParams({ q: '不存在的测试书名' })}`, teacher.accessToken)
  assert.equal(noMatchingLoans.status, 200)
  assert.deepEqual((await noMatchingLoans.json()).items, [])

  await libraryNavigation.getByRole('link', { name: '还书', exact: true }).click()
  await page.setViewportSize({ width: 1024, height: 768 })
  const returnScan = await openCamera('扫描 ISBN', barcode, 960, 720)
  await page.getByRole('radio', { name: /^小余/ }).waitFor()
  await page.getByRole('img', { name: '图书封面' }).waitFor()
  await checkRelease(returnScan)
  assert.equal(await page.getByRole('button', { name: '确认归还' }).isDisabled(), true)
  await page.getByRole('radio', { name: /^小余/ }).check()
  await page.getByRole('button', { name: '确认归还' }).click()
  await page.getByText('已归还 小余 的《三体（教师修改）》一本').waitFor()
  await page.locator('.library-panel input[type="file"]').last().setInputFiles(jpeg(barcode))
  await page.getByRole('radio', { name: /^小文/ }).waitFor()
  assert.equal(await page.getByRole('radio', { name: /^小文/ }).isChecked(), true)
  await libraryNavigation.getByRole('link', { name: '记录', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: '历史记录' }).click()
  await page.getByRole('cell', { name: '小余' }).waitFor()
  assert.equal(await page.getByRole('cell', { name: '小文' }).count(), 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await libraryNavigation.getByRole('link', { name: '书库' }).click()
  const bookCard = page.getByRole('button', { name: '编辑《三体（教师修改）》' })
  assert.equal(await bookCard.locator('img').evaluate(image => getComputedStyle(image).objectFit), 'cover')
  await bookCard.click()
  await page.getByRole('heading', { name: '编辑图书' }).waitFor()
  assert.equal(await page.getByRole('textbox', { name: '书名' }).inputValue(), '三体（教师修改）')
  await page.getByRole('button', { name: '返回书库', exact: true }).click()
  await page.getByRole('button', { name: '录入图书', exact: true }).click()
  for (const [width, height] of [[768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    const knownScan = await openCamera('扫描 ISBN', barcode, 960, 720)
    await checkRelease(knownScan)
    await page.getByText('已入库', { exact: true }).waitFor()
    assert.equal(await page.getByRole('dialog', { name: '拍封面' }).count(), 0)
  }
  const bookSearch = page.getByLabel(bookSearchLabel, { exact: true })
  const submitSearch = () => page.getByRole('button', { name: '搜索', exact: true }).click()
  await bookSearch.fill('三体')
  await submitSearch()
  const matches = page.getByRole('list', { name: '匹配的图书' })
  await matches.getByRole('button', { name: /三体（教师修改）/ }).click()
  await page.getByText('已入库', { exact: true }).waitFor()
  assert.equal(await bookSearch.inputValue(), isbn)
  await bookSearch.fill('three body')
  await submitSearch()
  await page.getByText('已入库', { exact: true }).waitFor()
  assert.equal(await bookSearch.inputValue(), englishIsbn)
  await bookSearch.fill('不存在的测试书名')
  await submitSearch()
  await page.getByText('书库没有找到这本书。可修改书名，或扫描、输入 ISBN。', { exact: true }).waitFor()
  const pairedIsbn = '9787515108421'
  const pairedBarcode = await barcodePhoto(page, pairedIsbn)
  await page.locator('.library-book-editor input[multiple]').setInputFiles([jpeg(cover), jpeg(pairedBarcode)])
  await page.getByText('首次录入', { exact: true }).waitFor()
  await page.getByRole('img', { name: '图书封面' }).waitFor()
  assert.equal(await bookSearch.inputValue(), pairedIsbn)
  if (process.env.LIBRARY_MEDIAOCR_ROOT) await page.waitForFunction(() => document.querySelector('#library-catalog-editor-heading-title')?.value === '三体')
  await page.getByText('正在识别封面书名…', { exact: true }).waitFor({ state: 'hidden' })
  await page.route('**/edusystem/api/library/covers/recognize', route => route.fulfill({ json: { titles: ['B'] } }), { times: 1 })
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '选择封面照片', exact: true }).click()
  ])
  await chooser.setFiles(jpeg(cover))
  const addCandidate = page.getByRole('button', { name: '添加「B」到书名', exact: true })
  await addCandidate.waitFor()
  const catalogTitle = page.getByRole('textbox', { name: '书名', exact: true })
  await catalogTitle.fill('A ')
  await addCandidate.click()
  assert.equal(await catalogTitle.inputValue(), 'A B')
  await catalogTitle.clear()
  await addCandidate.click()
  assert.equal(await catalogTitle.inputValue(), 'B')
  await page.locator('.library-book-editor input[multiple]').setInputFiles([jpeg(barcode), jpeg(cover)])
  await page.getByText('已入库', { exact: true }).waitFor()
  assert.equal(await page.getByRole('img', { name: '图书封面' }).getAttribute('src'), book.cover)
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
