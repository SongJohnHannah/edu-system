import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import { chromium } from '@playwright/test'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.TEST_ISOLATED_MYSQL !== '1' || process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '3307') {
  throw new Error('点名浏览器集成测试只允许显式指定本机 3307 隔离 MySQL 实例')
}

const name = `edu_system_test_attendance_${process.pid}_${Date.now()}`
const config = {
  host: '127.0.0.1', port: 3307, user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '', multipleStatements: true, timezone: '+08:00'
}
const admin = await mysql.createConnection(config)
let migration, pool, server, browser, created = false
try {
  const [[identity]] = await admin.query('SELECT @@port AS port, @@datadir AS datadir')
  if (Number(identity.port) !== 3307 || !String(identity.datadir).replaceAll('\\', '/').toLowerCase().endsWith('/.qa/mysql/')) {
    throw new Error('数据库实例并非项目 .qa/mysql 隔离目录')
  }
  await admin.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
  created = true
  migration = await mysql.createConnection({ ...config, database: name })
  for (const file of (await fs.readdir(path.join(root, 'migrations'))).filter(file => /^0\d{2}_.*\.sql$/.test(file)).sort()) {
    let sql = await fs.readFile(path.join(root, 'migrations', file), 'utf8')
    if (file.startsWith('001_')) sql = sql.replace(/CREATE DATABASE IF NOT EXISTS edu_system[^;]*;/i, '').replace(/USE edu_system;/i, '')
    if (file.startsWith('002_')) continue
    await migration.query(sql)
  }

  const password = randomBytes(18).toString('base64url')
  await migration.execute('INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, ?, ?)',
    ['admin-1', 'isolated-attendance-admin', await bcrypt.hash(password, 10), 'admin', '测试管理员'])
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  const weekday = new Date(`${date}T12:00:00+08:00`).getUTCDay() || 7
  await migration.execute("INSERT INTO teachers (id, name, status) VALUES ('teacher-1', '林老师', 'active')")
  await migration.execute(`INSERT INTO students (id, name, total_hours, used_hours, status, created_by, enrollment_stage)
    VALUES ('student-1', '学生甲', 2, 1, 'active', 'admin', 'enrolled'), ('student-2', '学生乙', 10, 0, 'active', 'admin', 'enrolled')`)
  await migration.execute(`INSERT INTO courses (id, name, teacher_id, weekday, start_time, end_time, hours_per_class, student_ids)
    VALUES ('course-1', '阅读课', 'teacher-1', ?, '09:00', '10:30', 1.5, '["student-1","student-2"]')`, [weekday])

  process.env.DB_NAME = name
  process.env.PORT = '0'
  process.env.JWT_SECRET = randomBytes(32).toString('hex')
  ;({ server } = await import('../src/index.js'))
  pool = (await import('../src/config/database.js')).default
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const health = await (await fetch(`${base}/edusystem/api/health`)).json()
  assert.equal(health.isolatedTestDatabase, true)
  assert.equal(health.database, 'ok')
  const loginResponse = await fetch(`${base}/edusystem/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'isolated-attendance-admin', password })
  })
  assert.equal(loginResponse.status, 200)
  const login = await loginResponse.json()

  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Shanghai' })
  await context.addInitScript(data => {
    localStorage.setItem('access_token', data.accessToken)
    localStorage.setItem('refresh_token', data.refreshToken)
    localStorage.setItem('user', JSON.stringify(data.user))
  }, login)
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
  await page.locator('.select-course .search-select').waitFor({ state: 'visible' })
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: '阅读课' }).click()
  const form = page.locator('.attendance-form')
  await form.getByText('学生甲').waitFor({ state: 'visible' })
  await form.getByRole('button', { name: /确认点名/ }).click()
  const confirm = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '确认点名' }) })
  await confirm.getByText('以下学生课时不足').waitFor({ state: 'visible' })
  const hours = confirm.getByRole('spinbutton', { name: '本次扣除课时' })
  assert.equal(await hours.inputValue(), '1.5')
  await confirm.getByRole('button', { name: '增加 0.5 课时' }).click()
  assert.equal(await hours.inputValue(), '2')
  await hours.fill('2.5')
  await confirm.getByRole('button', { name: '确认点名' }).click()
  await page.locator('.history-item').getByText('出勤: 学生甲、学生乙').waitFor({ state: 'visible' })
  await page.locator('.history-item').getByText('扣除 2.5 课时/人').waitFor()
  const [recordRows] = await pool.execute('SELECT id, student_ids, hours_deducted FROM attendance WHERE course_id = ?', ['course-1'])
  assert.equal(recordRows.length, 1)
  const id = recordRows[0].id
  const ids = value => typeof value === 'string' ? JSON.parse(value) : value
  assert.deepEqual(ids(recordRows[0].student_ids), ['student-1', 'student-2'])
  assert.equal(Number(recordRows[0].hours_deducted), 2.5)
  const [deductions] = await pool.execute("SELECT hours FROM hour_records WHERE related_id = ? AND type = 'deduct' ORDER BY student_id", [id])
  assert.deepEqual(deductions.map(row => Number(row.hours)), [2.5, 2.5])
  const balances = async () => (await pool.execute('SELECT id, used_hours FROM students ORDER BY id'))[0].map(row => Number(row.used_hours))
  assert.deepEqual(await balances(), [3.5, 2.5])
  const staleSelection = await fetch(`${base}/edusystem/api/attendance/${id}/remove-students`, {
    method: 'POST', headers: { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentIds: ['student-1', 'missing-student'] })
  })
  assert.equal(staleSelection.status, 409)
  assert.match((await staleSelection.json()).error, /刷新后重试/)
  assert.deepEqual(await balances(), [3.5, 2.5])
  assert.deepEqual(ids((await pool.execute('SELECT student_ids FROM attendance WHERE id = ?', [id]))[0][0].student_ids), ['student-1', 'student-2'])
  assert.equal((await pool.execute('SELECT COUNT(*) AS total FROM attendance_reversals WHERE attendance_id = ?', [id]))[0][0].total, 0)

  await page.locator('.history-item').getByRole('button', { name: '撤销' }).click()
  const reverse = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '撤销点名记录' }) })
  await reverse.locator('.delete-student-item').filter({ hasText: '学生甲' }).locator('input').check()
  await reverse.getByRole('button', { name: /确认撤销/ }).click()
  await page.locator('.history-item').getByText('出勤: 学生乙').waitFor({ state: 'visible' })
  assert.deepEqual(await balances(), [1, 2.5])
  const [[partial]] = await pool.execute('SELECT student_ids, voided_at FROM attendance WHERE id = ?', [id])
  assert.deepEqual(ids(partial.student_ids), ['student-2'])
  assert.equal(partial.voided_at, null)

  await page.locator('.history-item').getByRole('button', { name: '撤销' }).click()
  await reverse.locator('.delete-student-item').filter({ hasText: '学生乙' }).locator('input').check()
  await reverse.getByRole('button', { name: /确认撤销/ }).click()
  await page.getByText('暂无点名记录').waitFor({ state: 'visible' })
  assert.deepEqual(await balances(), [1, 0])
  const [[voided]] = await pool.execute('SELECT voided_at FROM attendance WHERE id = ?', [id])
  assert.ok(voided.voided_at)
  const [reversals] = await pool.execute('SELECT student_id FROM attendance_reversals WHERE attendance_id = ? ORDER BY student_id', [id])
  assert.deepEqual(reversals.map(row => row.student_id), ['student-1', 'student-2'])
  await page.getByRole('button', { name: '查看已撤销' }).click()
  await page.locator('.history-item').getByText('原出勤: 学生甲、学生乙').waitFor({ state: 'visible' })
  const [[course]] = await pool.execute('SELECT hours_per_class FROM courses WHERE id = ?', ['course-1'])
  assert.equal(Number(course.hours_per_class), 1.5)
  await form.getByRole('button', { name: '全选', exact: true }).click()
  await form.getByRole('button', { name: /确认点名/ }).click()
  assert.equal(await hours.inputValue(), '1.5', 'the next attendance starts from the unchanged course default')
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  const defaultResponse = await fetch(`${base}/edusystem/api/attendance`, {
    method: 'POST', headers: { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ courseId: 'course-1', originalDate: date, date, studentIds: ['student-1', 'student-2'] })
  })
  assert.equal(defaultResponse.status, 201)
  assert.equal((await defaultResponse.json()).hoursDeducted, 1.5)
  assert.deepEqual(await balances(), [2.5, 1.5])

  const post = (resource, payload) => fetch(`${base}/edusystem/api/${resource}`, {
    method: 'POST', headers: { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  const scheduleEndpoint = 'courses/course-1/secondary-schedule'
  const secondStart = '10:30'
  const secondEnd = '12:00'
  const overlapping = await post(scheduleEndpoint, { weekday, startTime: '09:30' })
  assert.equal(overlapping.status, 409)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${base}/courses`, { waitUntil: 'domcontentloaded' })
  const card = page.locator('.course-card').filter({ hasText: '阅读课' })
  await card.getByRole('button', { name: '添加上课时间' }).click()
  const addSchedule = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '添加上课时间' }) })
  await addSchedule.locator('.form-group').filter({ has: page.getByText('上课星期', { exact: true }) }).locator('.search-select').click()
  const weekdayLabel = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'][weekday]
  await page.locator('.n-base-select-option').filter({ hasText: weekdayLabel }).click()
  await addSchedule.locator('.form-group').filter({ has: page.getByText('开始时间', { exact: true }) }).locator('.search-select').click()
  await page.locator('.n-base-select-option').getByText(secondStart, { exact: true }).click()
  assert.equal(await addSchedule.getByLabel('结束时间（自动计算）').inputValue(), secondEnd)
  await addSchedule.getByRole('button', { name: '保存', exact: true }).click()
  await card.getByText(`${weekdayLabel} ${secondStart}-${secondEnd}`, { exact: true }).waitFor()
  assert.deepEqual(await card.locator('.course-time').allTextContents(), [
    `${weekdayLabel} 09:00-10:30`, `${weekdayLabel} ${secondStart}-${secondEnd}`
  ])
  assert.equal(await card.getByRole('button', { name: '添加上课时间' }).count(), 0)
  assert.equal((await post(scheduleEndpoint, { weekday, startTime: secondStart })).status, 200)
  assert.equal((await post(scheduleEndpoint, { weekday, startTime: '16:00' })).status, 409)
  assert.deepEqual(await balances(), [2.5, 1.5])

  await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: `${secondStart}—${secondEnd} · 阅读课` }).click()
  await form.getByText('学生甲').waitFor({ state: 'visible' })
  await form.getByRole('button', { name: /确认点名/ }).click()
  await hours.waitFor({ state: 'visible' })
  assert.equal(await hours.inputValue(), '1.5')
  await confirm.getByRole('button', { name: '确认点名' }).click()
  await page.locator('.history-item').getByText(`${date} ${secondStart}—${secondEnd}`, { exact: true }).waitFor()
  const [both] = await pool.execute(`SELECT schedule_slot, hours_deducted, student_ids FROM attendance
    WHERE course_id = 'course-1' AND date = ? AND voided_at IS NULL ORDER BY schedule_slot`, [date])
  assert.deepEqual(both.map(row => [row.schedule_slot, Number(row.hours_deducted), ids(row.student_ids)]),
    [[1, 1.5, ['student-1', 'student-2']], [2, 1.5, ['student-1', 'student-2']]])
  assert.deepEqual(await balances(), [4, 3])
  const duplicate = await post('attendance', { courseId: 'course-1', date, originalDate: date, scheduleSlot: 2, studentIds: ['student-1'] })
  assert.equal(duplicate.status, 409)
  assert.deepEqual(await balances(), [4, 3])

  // Both slots have the same original date. Moving the first card must use its own schedule identity.
  const [secondaryBefore] = await pool.execute("SELECT * FROM course_schedule_versions WHERE course_id = 'course-1' AND schedule_slot = 2")
  assert.equal(secondaryBefore.length, 1)
  const schedule = await import('../src/services/scheduleService.js')
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [scope, daysAhead, label] of [
    ['once', 7, '仅这一次，之后仍按原星期上课'],
    ['future', 14, '从这次起改为每周目标星期']
  ]) {
    const sourceDate = schedule.addDays(date, daysAhead)
    const targetDate = schedule.addDays(sourceDate, weekday === 7 ? 1 : -1)
    await page.goto(`${base}/weekly-schedule?date=${sourceDate}`, { waitUntil: 'domcontentloaded' })
    const sourceLane = page.locator(`.day-lane[data-date="${sourceDate}"]`)
    const targetLane = page.locator(`.day-lane[data-date="${targetDate}"]`)
    const original = sourceLane.locator(`[data-schedule-id="course-1:${sourceDate}"]`)
    const second = sourceLane.locator(`[data-schedule-id="course-1:${sourceDate}:2"]`)
    await original.scrollIntoViewIfNeeded()
    await second.waitFor({ state: 'visible' })
    await original.hover()
    const from = await original.locator('.drag-handle').boundingBox()
    const to = await targetLane.boundingBox()
    const offset = await original.evaluate(element => Number.parseFloat(element.style.top))
    assert.ok(from && to)
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + offset + 8, { steps: 8 })
    await page.locator('.drop-preview').waitFor({ state: 'visible' })
    await page.mouse.up()
    const move = page.locator('.move-modal')
    await move.getByText(label, { exact: true }).click()
    await move.getByRole('button', { name: '确认调课' }).click()
    await move.waitFor({ state: 'hidden' })
    await targetLane.locator('.course-bar').filter({ hasText: '阅读课' }).waitFor({ state: 'visible' })
    assert.equal(await second.locator('.bar-meta').textContent(), `${secondStart}—${secondEnd}`)

    for (const offset of [0, 7]) {
      const firstDate = schedule.addDays(scope === 'once' && offset ? sourceDate : targetDate, offset)
      const secondDate = schedule.addDays(sourceDate, offset)
      const [start, end] = [firstDate, secondDate].sort()
      const lessons = (await schedule.listOccurrences(start, end)).filter(item => item.courseId === 'course-1')
      assert.equal(lessons.length, 2)
      const first = lessons.find(item => !item.scheduleSlot)
      const extra = lessons.find(item => item.scheduleSlot === 2)
      assert.deepEqual([first.date, first.startTime, first.endTime], [firstDate, '09:00', '10:30'])
      assert.deepEqual([extra.date, extra.startTime, extra.endTime], [secondDate, secondStart, secondEnd])
    }
  }
  const [secondaryAfter] = await pool.execute("SELECT * FROM course_schedule_versions WHERE course_id = 'course-1' AND schedule_slot = 2")
  assert.deepEqual(secondaryAfter, secondaryBefore)
  assert.deepEqual(await balances(), [4, 3])

  // Move a second slot across a pending change from 1.5 to 2 class hours.
  await pool.execute("INSERT INTO teachers (id, name, status) VALUES ('hours-teacher', '课时测试老师', 'active')")
  await pool.execute(`INSERT INTO students (id, name, total_hours, gift_total_hours, status, created_by, enrollment_stage)
    VALUES ('hours-student', '课时测试学生', 10, 0, 'active', 'admin', 'enrolled'),
      ('hours-gift-student', '赠课测试学生', 0, 6, 'active', 'admin', 'enrolled')`)
  const nextWeek = schedule.addDays(schedule.weekStartOf(date), 7)
  const beforeHoursChange = schedule.addDays(nextWeek, 1)
  const hoursChangeDate = schedule.addDays(nextWeek, 3)
  const afterHoursChange = schedule.addDays(nextWeek, 4)
  const createdCourse = await post('courses', { name: '跨课时生效日调课', teacherId: 'hours-teacher', weekday: 3,
    startTime: '16:00', hoursPerClass: 1.5, studentIds: ['hours-student', 'hours-gift-student'], effectiveStartDate: nextWeek })
  assert.equal(createdCourse.status, 201)
  const hoursCourse = await createdCourse.json()
  assert.equal((await post(`courses/${hoursCourse.id}/secondary-schedule`, { weekday: 1, startTime: '08:00' })).status, 200)
  const headers = { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' }
  const update = await fetch(`${base}/edusystem/api/courses/${hoursCourse.id}`, {
    method: 'PUT', headers, body: JSON.stringify({ hoursPerClass: 2 })
  })
  assert.equal(update.status, 200)
  assert.equal((await update.json()).timeChange.effectiveDate, hoursChangeDate)

  for (const [scope, label] of [
    ['once', '仅这一次，之后仍按原星期上课'],
    ['future', '从这次起改为每周目标星期']
  ]) {
    await page.goto(`${base}/weekly-schedule?date=${beforeHoursChange}`, { waitUntil: 'domcontentloaded' })
    const original = page.locator(`[data-schedule-id="${hoursCourse.id}:${beforeHoursChange}:2"]`)
    await original.getByText('08:00—09:30', { exact: true }).waitFor()
    if (scope === 'once') {
      await original.scrollIntoViewIfNeeded()
      await original.hover()
      const from = await original.locator('.drag-handle').boundingBox()
      const to = await page.locator(`.day-lane[data-date="${afterHoursChange}"]`).boundingBox()
      const offset = await original.evaluate(element => Number.parseFloat(element.style.top))
      assert.ok(from && to)
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(to.x + to.width / 2, to.y + offset + 8, { steps: 8 })
      await page.locator('.drop-preview').getByText('08:00—10:00', { exact: true }).waitFor()
      await page.mouse.up()
    } else {
      await original.click()
      await page.getByRole('button', { name: '修改日期与时间' }).click()
    }
    const move = page.locator('.move-modal')
    const target = move.locator('.office-date-picker input')
    await target.fill(hoursChangeDate)
    await target.press('Enter')
    assert.equal(await move.locator('.end-time-preview').textContent(), '09:30')
    await target.fill(afterHoursChange)
    await target.press('Enter')
    assert.equal(await move.locator('.end-time-preview').textContent(), '10:00',
      'the confirmation must show the duration effective on the target date')
    const stale = await post(`courses/${hoursCourse.id}/reschedule`, { originalDate: beforeHoursChange,
      scheduleSlot: 2, targetDate: afterHoursChange, startTime: '08:00', endTime: '09:30', scope })
    assert.equal(stale.status, 409)
    await move.getByText(label, { exact: true }).click()
    await move.getByRole('button', { name: '确认调课' }).click()
    await move.waitFor({ state: 'hidden' })
    await page.locator(`.day-lane[data-date="${afterHoursChange}"] .course-bar`)
      .filter({ hasText: '跨课时生效日调课' }).getByText('08:00—10:00', { exact: true }).waitFor()
    const moved = (await schedule.listOccurrences(afterHoursChange, afterHoursChange))
      .find(row => row.courseId === hoursCourse.id && row.scheduleSlot === 2)
    assert.equal(moved.hoursPerClass, 2)
    if (scope === 'once') {
      const changes = await schedule.getAdjustments(hoursCourse.id, 2)
      assert.equal(changes.once[0].end_time, '10:00')
      await schedule.removeAdjustment(hoursCourse.id, 'once', changes.once[0].id)
    } else {
      await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
      const rollCallDate = page.locator('.select-course .office-date-picker input')
      await rollCallDate.fill(moved.date)
      await Promise.all([
        page.waitForResponse(response => response.ok() &&
          response.url().endsWith(`/courses/occurrences?start=${moved.date}&end=${moved.date}`)),
        rollCallDate.press('Enter')
      ])
      await page.locator('.select-course .search-select').click()
      await page.locator('.n-base-select-option').filter({ hasText: '08:00—10:00 · 跨课时生效日调课' }).click()
      await form.getByText('课时测试学生').waitFor({ state: 'visible' })
      await form.locator('.student-item').filter({ hasText: '赠课测试学生' }).getByRole('button', { name: '正常课时' }).click()
      await form.getByRole('button', { name: /确认点名/ }).click()
      await hours.waitFor({ state: 'visible' })
      assert.equal(await hours.inputValue(), '2')
      await confirm.getByRole('button', { name: '确认点名' }).click()
      const history = page.locator('.history-item').filter({ hasText: '跨课时生效日调课' })
      await history.getByText('扣除 2 课时/人').waitFor()
      const usedHoursByType = async () => {
        const [rows] = await pool.execute(`SELECT id, used_hours, gift_used_hours FROM students
          WHERE id IN ('hours-student', 'hours-gift-student') ORDER BY id`)
        return rows.map(row => [row.id, Number(row.used_hours), Number(row.gift_used_hours)])
      }
      assert.deepEqual(await usedHoursByType(), [['hours-gift-student', 0, 2], ['hours-student', 2, 0]])
      const [[record]] = await pool.execute('SELECT id, schedule_slot, hours_deducted, gift_student_ids FROM attendance WHERE course_id = ?', [hoursCourse.id])
      assert.deepEqual([record.schedule_slot, Number(record.hours_deducted)], [2, 2])
      assert.deepEqual(ids(record.gift_student_ids), ['hours-gift-student'])
      const [charges] = await pool.execute('SELECT hours_type, hours FROM hour_records WHERE related_id = ? ORDER BY student_id', [record.id])
      assert.deepEqual(charges.map(row => [row.hours_type, Number(row.hours)]), [['gift', 2], ['normal', 2]])
      await history.getByRole('button', { name: '撤销' }).click()
      await reverse.locator('.delete-student-item').filter({ hasText: '赠课测试学生' }).locator('input').check()
      await reverse.getByRole('button', { name: /确认撤销/ }).click()
      await history.getByText('出勤: 课时测试学生', { exact: true }).waitFor()
      assert.deepEqual(await usedHoursByType(), [['hours-gift-student', 0, 0], ['hours-student', 2, 0]])
    }
  }
  assert.deepEqual(errors, [])
  process.stdout.write('isolated browser API passed: attendance, reversal, independent moves and effective-hours previews and deductions\n')
} catch (error) {
  process.exitCode = 1
  throw error
} finally {
  if (browser) await browser.close()
  if (server) await new Promise(resolve => server.close(resolve))
  if (pool) await pool.end()
  if (migration) await migration.end()
  if (created) await admin.query(`DROP DATABASE ${name}`)
  await admin.end()
}
