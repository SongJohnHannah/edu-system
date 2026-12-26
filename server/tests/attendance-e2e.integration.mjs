import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import mysql from 'mysql2/promise'
import { chromium, expect } from '@playwright/test'
import { addDays, weekStartOf } from '../src/utils/scheduleDates.js'
import { verifyAttendanceBatches } from './helpers/attendanceBatches.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.TEST_ISOLATED_MYSQL !== '1' || process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '3307') {
  throw new Error('点名浏览器集成测试只允许显式指定本机 3307 隔离 MySQL 实例')
}

const name = `edu_system_test_attendance_${process.pid}_${Date.now()}`
const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const legacyWeek = addDays(weekStartOf(`${date.slice(0, 7)}-01`), -7)
const legacyDate = addDays(legacyWeek, 2)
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
    if (file.startsWith('017_')) {
      await migration.execute("INSERT INTO teachers (id, name, status) VALUES ('legacy-teacher', '迁移测试老师', 'active')")
      await migration.execute(`INSERT INTO students (id, name, total_hours, used_hours, created_by)
        VALUES ('legacy-student', '迁移测试学生', 8, 1, 'admin')`)
      await migration.execute(`INSERT INTO courses (id, name, teacher_id, weekday, start_time, end_time, student_ids, created_at, effective_start_date)
        VALUES ('legacy-course', '旧版新增时段班级', 'legacy-teacher', 1, '11:00', '12:00', '["legacy-student"]', ?, ?)`,
      [`${legacyWeek} 00:00:00`, legacyWeek])
      await migration.execute(`INSERT INTO course_schedule_versions (id, course_id, schedule_slot, effective_week_start, weekday, start_time, end_time, created_at)
        VALUES ('legacy-version', 'legacy-course', 2, ?, 2, '11:00', '12:00', ?)`, [legacyWeek, `${legacyWeek} 00:00:01`])
      await migration.execute(`INSERT INTO attendance (id, course_id, date, original_date, schedule_slot, student_ids, hours_deducted,
        course_name_snapshot, start_time_snapshot, end_time_snapshot, teaching_teacher_id)
        VALUES ('legacy-attendance', 'legacy-course', ?, ?, 2, '["legacy-student"]', 1, '旧版新增时段班级', '11:00', '12:00', 'legacy-teacher')`,
      [legacyDate, legacyDate])
      await migration.execute(`INSERT INTO hour_records (id, student_id, type, hours, related_id) VALUES
        ('legacy-deduction', 'legacy-student', 'deduct', 1, 'legacy-attendance')`)
    }
    await migration.query(sql)
  }

  const password = randomBytes(18).toString('base64url')
  await migration.execute('INSERT INTO users (id, username, password_hash, role, display_name) VALUES (?, ?, ?, ?, ?)',
    ['admin-1', 'isolated-attendance-admin', await bcrypt.hash(password, 10), 'admin', '测试管理员'])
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
  const selectAttendanceDate = async value => {
    const input = page.locator('.select-course .office-date-picker input')
    await input.fill(value)
    await Promise.all([
      page.waitForResponse(response => response.ok() && response.url().endsWith(`/courses/occurrences?start=${value}&end=${value}`)),
      input.press('Enter')
    ])
  }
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
  const balances = async () => (await pool.execute("SELECT used_hours FROM students WHERE id IN ('student-1', 'student-2') ORDER BY id"))[0]
    .map(row => Number(row.used_hours))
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
  await verifyAttendanceBatches({ page, base, post, pool, date, weekday })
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
  await expect(addSchedule.getByLabel('结束时间（自动计算）')).toHaveValue(secondEnd)
  await addSchedule.getByRole('button', { name: '保存', exact: true }).click()
  await card.getByText(`${weekdayLabel} ${secondStart}-${secondEnd}`, { exact: true }).waitFor()
  assert.deepEqual(await card.locator('.course-time').allTextContents(), [
    `${weekdayLabel} 09:00-10:30`, `${weekdayLabel} ${secondStart}-${secondEnd}`
  ])
  await card.getByRole('button', { name: '添加上课时间' }).waitFor()
  assert.equal((await post(scheduleEndpoint, { weekday, startTime: secondStart })).status, 200)
  assert.equal((await post(scheduleEndpoint, { weekday, startTime: '11:30' })).status, 409)
  assert.deepEqual(await balances(), [2.5, 1.5])

  await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: `${secondStart}—${secondEnd} · 阅读课` }).click()
  await form.getByText('学生甲').waitFor({ state: 'visible' })
  await form.getByRole('button', { name: /确认点名/ }).click()
  await hours.waitFor({ state: 'visible' })
  assert.equal(await hours.inputValue(), '1.5')
  await expect(confirm.locator('.repeat-warning')).toContainText('学生合计已扣 3 课时')
  await confirm.getByRole('button', { name: '确认继续点名' }).click()
  await page.locator('.history-item').getByText(`${date} ${secondStart}—${secondEnd}`, { exact: true }).waitFor()
  const [both] = await pool.execute(`SELECT additional_schedule_id, hours_deducted, student_ids FROM attendance
    WHERE course_id = 'course-1' AND date = ? AND voided_at IS NULL ORDER BY additional_schedule_id`, [date])
  assert.deepEqual(both.map(row => [row.additional_schedule_id, Number(row.hours_deducted), ids(row.student_ids)]),
    [[1, 1.5, ['student-1', 'student-2']], [2, 1.5, ['student-1', 'student-2']]])
  assert.deepEqual(await balances(), [4, 3])
  const duplicate = await post('attendance', { courseId: 'course-1', date, originalDate: date, scheduleSlot: 2, studentIds: ['student-1'] })
  assert.equal(duplicate.status, 409)
  assert.deepEqual(await balances(), [4, 3])

  // Both slots have the same original date. Moving the first card must use its own schedule identity.
  const [secondaryBefore] = await pool.execute("SELECT * FROM course_additional_schedules WHERE course_id = 'course-1' AND id = 2")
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
  const [secondaryAfter] = await pool.execute("SELECT * FROM course_additional_schedules WHERE course_id = 'course-1' AND id = 2")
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

  const newTime = { weekday: 2, startTime: '08:00' }
  const newTimePath = `courses/${hoursCourse.id}/additional-schedules`
  const weekOfCreation = schedule.weekStartOf(date)
  const previewResponse = await post(`${newTimePath}/preview`, { additions: [newTime] })
  assert.equal(previewResponse.status, 200)
  const [preview] = await previewResponse.json()
  assert.deepEqual(preview, { endTime: '09:30', effectiveWeekStart: weekOfCreation })
  const saveNewTime = previewFields => fetch(`${base}/edusystem/api/${newTimePath}`, {
    method: 'PUT', headers, body: JSON.stringify({ additions: [{ ...newTime, ...previewFields }] })
  })
  assert.equal((await saveNewTime({ ...preview, endTime: '10:00' })).status, 409)
  const savedNewTime = await saveNewTime(preview)
  assert.equal(savedNewTime.status, 200)
  const newTimeDate = addDays(weekOfCreation, 2)
  const newOccurrence = (await schedule.listOccurrences(newTimeDate, newTimeDate))
    .find(row => row.courseId === hoursCourse.id && row.startTime === newTime.startTime)
  assert.equal(newOccurrence.endTime, preview.endTime)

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
      const staleAttendance = await post('attendance', { courseId: hoursCourse.id, date: moved.date,
        originalDate: moved.originalDate, scheduleSlot: 2, studentIds: ['hours-student'],
        hoursDeducted: 1.5, expectedHoursPerClass: 1.5 })
      assert.equal(staleAttendance.status, 409)
      assert.match((await staleAttendance.json()).error, /课程默认课时已更新/)
      await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
      await selectAttendanceDate(moved.date)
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
      const [[record]] = await pool.execute('SELECT id, additional_schedule_id, hours_deducted, gift_student_ids FROM attendance WHERE course_id = ?', [hoursCourse.id])
      assert.deepEqual([record.additional_schedule_id, Number(record.hours_deducted)], [2, 2])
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
  // Add a full week and another class on Monday in one dialog save.
  const dailyResponse = await post('courses', { name: '每天排课班级', teacherId: 'hours-teacher', weekday: 1,
    startTime: '12:00', hoursPerClass: 1, studentIds: ['hours-student'], effectiveStartDate: nextWeek })
  assert.equal(dailyResponse.status, 201)
  const daily = await dailyResponse.json()
  const dailyCard = page.locator('.course-card').filter({ hasText: daily.name })
  const scheduleModal = page.locator('.schedule-modal')
  await page.goto(`${base}/courses`, { waitUntil: 'domcontentloaded' })
  await dailyCard.getByRole('button', { name: '添加上课时间' }).click()
  await scheduleModal.waitFor({ state: 'visible' })
  const pickScheduleValue = async (select, value) => {
    const menu = page.locator('.n-base-select-menu:visible')
    await menu.first().waitFor({ state: 'hidden' })
    await select.click()
    await menu.getByText(value, { exact: true }).click()
    await menu.first().waitFor({ state: 'hidden' })
  }
  const slots = ['星期二', '星期三', '星期四', '星期五', '星期六', '星期日', '星期一']
  for (const [index, label] of slots.entries()) {
    if (index) await scheduleModal.getByRole('button', { name: '添加一行' }).click()
    const row = scheduleModal.locator('.schedule-entry').nth(index)
    await pickScheduleValue(row.locator('.search-select').first(), label)
    await pickScheduleValue(row.locator('.search-select').nth(1), index === 6 ? '11:00' : '12:00')
  }
  await scheduleModal.getByRole('button', { name: '保存', exact: true }).click()
  await scheduleModal.waitFor({ state: 'hidden' })
  const dailyOccurrences = async () => (await schedule.listOccurrences(nextWeek, addDays(nextWeek, 6)))
    .filter(row => row.courseId === daily.id)
  const allEight = await dailyOccurrences()
  assert.equal(allEight.length, 8)
  assert.equal(new Set(allEight.map(row => row.date)).size, 7)
  assert.equal(new Set(allEight.map(row => row.id)).size, 8)

  // Reopen the list, which excludes the original time. Deleting a row retires only that time.
  await dailyCard.getByRole('button', { name: '添加上课时间' }).click()
  await scheduleModal.waitFor({ state: 'visible' })
  assert.equal(await scheduleModal.locator('.saved-schedule').count(), 7)
  assert.equal(await scheduleModal.getByText('星期一 12:00-13:00', { exact: true }).count(), 0)
  await scheduleModal.getByRole('button', { name: '删除 星期三 12:00-13:00' }).click()
  await scheduleModal.getByRole('button', { name: '保存', exact: true }).click()
  await scheduleModal.waitFor({ state: 'hidden' })
  const remaining = await dailyOccurrences()
  assert.deepEqual(remaining, allEight.filter(row => row.date !== addDays(nextWeek, 3)))

  const monday = addDays(nextWeek, 1)
  const extraMonday = remaining.find(row => row.date === monday && row.startTime === '11:00')
  await page.goto(`${base}/weekly-schedule?date=${monday}`, { waitUntil: 'domcontentloaded' })
  await page.locator(`[data-schedule-id="${extraMonday.id}"]`).click()
  const hoursField = page.getByLabel('每次课时', { exact: true })
  assert.equal(await hoursField.evaluate(input => getComputedStyle(input.closest('.n-input-number')).borderTopWidth), '0px')
  const removedDate = addDays(nextWeek, 3)
  assert.equal(await page.locator(`.day-lane[data-date="${removedDate}"] .course-bar`).filter({ hasText: daily.name }).count(), 0)
  await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
  await selectAttendanceDate(removedDate)
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: '跨课时生效日调课' }).waitFor()
  assert.equal(await page.locator('.n-base-select-option').filter({ hasText: daily.name }).count(), 0)
  await selectAttendanceDate(monday)
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: '11:00—12:00 · 每天排课班级' }).click()
  await form.getByRole('button', { name: /确认点名/ }).click()
  assert.equal(await hours.inputValue(), '1')
  await confirm.getByRole('button', { name: '确认点名' }).click()
  await page.locator('.history-item').filter({ hasText: daily.name }).getByText('扣除 1 课时/人').waitFor()
  const [[dailyRecord]] = await pool.execute('SELECT additional_schedule_id, hours_deducted FROM attendance WHERE course_id = ?', [daily.id])
  assert.deepEqual([dailyRecord.additional_schedule_id, Number(dailyRecord.hours_deducted)], [extraMonday.scheduleSlot, 1])

  await page.goto(`${base}/courses`, { waitUntil: 'domcontentloaded' })
  const legacyCard = page.locator('.course-card').filter({ hasText: '旧版新增时段班级' })
  await legacyCard.getByRole('button', { name: '添加上课时间' }).click()
  await scheduleModal.getByRole('button', { name: '删除 星期二 11:00-12:00' }).click()
  await scheduleModal.getByRole('button', { name: '保存', exact: true }).click()
  await scheduleModal.waitFor({ state: 'hidden' })
  const legacyRows = await schedule.listOccurrences(legacyDate, legacyDate)
  assert.ok(legacyRows.some(row => row.courseId === 'legacy-course' && row.scheduleSlot === 2))
  const futureLegacy = await schedule.listOccurrences(nextWeek, addDays(nextWeek, 6))
  assert.deepEqual(futureLegacy.filter(row => row.courseId === 'legacy-course').map(row => row.date), [monday])
  const legacyHistory = await fetch(`${base}/edusystem/api/attendance?courseId=legacy-course&date=${legacyDate}`, { headers })
  const [historic] = (await legacyHistory.json()).data
  assert.deepEqual([historic.id, historic.scheduleSlot, historic.hoursDeducted], ['legacy-attendance', 2, 1])
  assert.deepEqual((await pool.execute("SELECT used_hours FROM students WHERE id = 'legacy-student'"))[0].map(row => Number(row.used_hours)), [1])

  const primaryWeek = addDays(nextWeek, 14)
  const primaryDate = addDays(primaryWeek, 5)
  const primaryTarget = addDays(primaryWeek, 13)
  mock.timers.enable({ apis: ['Date'], now: new Date(`${primaryWeek}T08:00:00`) })
  try {
    const courses = await import('../src/services/courseService.js')
    const attendance = await import('../src/services/attendanceService.js')
    await pool.execute("INSERT INTO teachers (id, name, status) VALUES ('primary-teacher', '主课调课老师', 'active')")
    await pool.execute("INSERT INTO students (id, name, total_hours, created_by, enrollment_stage) VALUES ('primary-student', '主课调课学生', 10, 'admin', 'enrolled')")
    const primary = await courses.create({ name: '主课跨课时生效日', teacherId: 'primary-teacher', weekday: 5,
      startTime: '13:00', hoursPerClass: 1, studentIds: ['primary-student'], effectiveStartDate: primaryWeek })
    mock.timers.setTime(new Date(`${primaryDate}T14:30:00`).getTime())
    const updated = await courses.update(primary.id, { hoursPerClass: 2 })
    assert.equal(updated.timeChange.effectiveDate, addDays(primaryDate, 7))
    mock.timers.setTime(new Date(`${primaryDate}T12:00:00`).getTime())
    await schedule.reschedule(primary.id, { originalDate: primaryDate, targetDate: primaryTarget,
      startTime: '17:00', endTime: '19:00', scope: 'once' })
    const moved = (await schedule.listOccurrences(primaryTarget, primaryTarget)).find(row => row.courseId === primary.id)
    assert.deepEqual([moved.startTime, moved.endTime, moved.hoursPerClass], ['17:00', '19:00', 2])
    mock.timers.setTime(new Date(`${primaryTarget}T19:30:00`).getTime())
    const record = await attendance.create({ courseId: primary.id, originalDate: primaryDate, date: primaryTarget,
      studentIds: ['primary-student'] }, null, { username: 'attendance-e2e' })
    assert.deepEqual([record.startTime, record.endTime, record.hoursDeducted], ['17:00', '19:00', 2])

    const laterUpdate = await courses.update(primary.id, { hoursPerClass: 3 })
    const historical = (await schedule.listOccurrences(primaryTarget, primaryTarget)).find(row => row.courseId === primary.id)
    const nextPrimary = (await schedule.listOccurrences(laterUpdate.timeChange.effectiveDate, laterUpdate.timeChange.effectiveDate))
      .find(row => row.courseId === primary.id)
    assert.deepEqual([historical.endTime, historical.hoursPerClass, nextPrimary.endTime, nextPrimary.hoursPerClass],
      ['19:00', 2, '16:00', 3])
  } finally { mock.timers.reset() }

  const simulatedWeek = addDays(nextWeek, 7)
  mock.timers.enable({ apis: ['Date'], now: new Date(`${simulatedWeek}T13:00:00+08:00`) })
  try {
    const courses = await import('../src/services/courseService.js')
    const recurring = await courses.create({ name: '恢复已上时段', teacherId: 'legacy-teacher', weekday: 1,
      startTime: '15:00', hoursPerClass: 1, studentIds: ['legacy-student'], effectiveStartDate: simulatedWeek })
    const additions = [{ weekday: 7, startTime: '14:00' }]
    const initial = (await courses.updateAdditionalSchedules(recurring.id, { additions })).additionalSchedules[0]
    mock.timers.setTime(new Date(`${simulatedWeek}T15:00:00+08:00`).getTime())
    const followingWeek = addDays(simulatedWeek, 7)
    const currentLogin = await post('auth/login', { username: 'isolated-attendance-admin', password })
    assert.equal(currentLogin.status, 200)
    const { accessToken } = await currentLogin.json()
    const nextWeekPreview = await fetch(`${base}/edusystem/api/courses/${recurring.id}/additional-schedules/preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ additions, removals: [initial.scheduleSlot] })
    })
    assert.equal(nextWeekPreview.status, 200)
    const [resumedTime] = await nextWeekPreview.json()
    assert.deepEqual(resumedTime, { endTime: '15:00', effectiveWeekStart: followingWeek })
    const resumed = (await courses.updateAdditionalSchedules(recurring.id, {
      additions: [{ ...additions[0], ...resumedTime }], removals: [initial.scheduleSlot]
    })).additionalSchedules[0]
    assert.equal(resumed.effectiveWeekStart, followingWeek)
    assert.notEqual(resumed.scheduleSlot, initial.scheduleSlot)
    const retained = await schedule.listOccurrences(simulatedWeek, followingWeek)
    assert.deepEqual(retained.filter(row => row.courseId === recurring.id && row.scheduleSlot)
      .map(row => [row.date, row.scheduleSlot]), [[simulatedWeek, initial.scheduleSlot], [followingWeek, resumed.scheduleSlot]])

    const retroactive = [{ weekday: 7, startTime: '10:00' }]
    const findRetroactive = result => result.additionalSchedules.find(slot => slot.startTime === '10:00')
    const unused = findRetroactive(await courses.updateAdditionalSchedules(recurring.id, { additions: retroactive }))
    const replacement = findRetroactive(await courses.updateAdditionalSchedules(recurring.id, {
      additions: retroactive, removals: [unused.scheduleSlot]
    }))
    assert.notEqual(replacement.scheduleSlot, unused.scheduleSlot)
    assert.equal(replacement.effectiveWeekStart, undefined)
    const currentLesson = (await schedule.listOccurrences(simulatedWeek, simulatedWeek))
      .filter(row => row.courseId === recurring.id && row.startTime === '10:00')
    assert.deepEqual(currentLesson.map(row => row.scheduleSlot), [replacement.scheduleSlot])
  } finally { mock.timers.reset() }

  assert.deepEqual(errors, [])
  process.stdout.write('isolated browser API passed: multiple weekly schedules, cancellation, legacy attendance, moves and deductions\n')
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
