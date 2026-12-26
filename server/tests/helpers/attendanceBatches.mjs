import assert from 'node:assert/strict'
import { expect } from '@playwright/test'

export async function verifyAttendanceBatches({ page, base, post, pool, date, weekday }) {
  const stats = await import('../../src/services/statsService.js')
  const names = ['A', 'B', 'C', 'D', 'E']
  const ids = names.map(name => 'batch-' + name)
  await pool.execute("INSERT INTO teachers (id, name, status) VALUES ('batch-teacher', '分批老师', 'active')")
  for (const [index, name] of names.entries()) {
    await pool.execute(`INSERT INTO students (id, name, total_hours, status, created_by, enrollment_stage)
      VALUES (?, ?, 10, 'active', 'admin', 'enrolled')`, [ids[index], name])
  }
  await pool.execute(`INSERT INTO courses (id, name, teacher_id, weekday, start_time, end_time, hours_per_class, student_ids)
    VALUES ('batch-course', '分批班', 'batch-teacher', ?, '14:00', '16:00', 2, ?)`, [weekday, JSON.stringify(ids)])
  const check = async (balances, hours) => {
    const [rows] = await pool.execute("SELECT used_hours FROM students WHERE id LIKE 'batch-%' ORDER BY id")
    assert.deepEqual(rows.map(row => Number(row.used_hours)), balances)
    const [teacher] = await stats.getTeacherStats(date, date, 'batch-teacher')
    assert.deepEqual([teacher.attendanceCount, teacher.consumedHours], [1, hours])
    const overall = await stats.getOverallStats(date, date, 'batch-teacher')
    assert.deepEqual([overall.totalAttendance, overall.totalConsumedHours], [1, hours])
  }
  const submit = studentIds => post('attendance', { courseId: 'batch-course', date, originalDate: date, studentIds })
  const select = async () => {
    await page.goto(base + '/attendance', { waitUntil: 'domcontentloaded' })
    await page.locator('.select-course .search-select').click()
    await page.locator('.n-base-select-option').filter({ hasText: '分批班' }).click()
  }
  const form = page.locator('.attendance-form')
  const student = name => form.locator('.student-item').filter({ has: page.getByText(name, { exact: true }) }).locator('input')
  const confirm = form.getByRole('button', { name: /确认点名/ })
  const modal = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '确认点名' }) })
  const save = async hours => {
    await confirm.click()
    const input = modal.getByRole('spinbutton')
    await expect(input).toHaveValue('2')
    if (hours !== 2) await input.fill(String(hours))
    await modal.getByRole('button', { name: '确认点名' }).click()
    await expect(form.getByText('已点 ' + (hours === 2 ? '3' : '5') + '/5 人')).toBeVisible()
  }
  await select()
  for (const name of ['D', 'E']) await student(name).uncheck()
  await save(2)
  await check([2, 2, 2, 0, 0], 2)
  assert.equal((await submit([ids[0], ids[3]])).status, 409, '混合名单必须整批拒绝')
  await check([2, 2, 2, 0, 0], 2)
  await select()
  await form.getByRole('button', { name: '取消全选' }).click()
  await form.getByRole('button', { name: '全选', exact: true }).click()
  for (const name of ['A', 'B', 'C']) await expect(student(name)).toBeDisabled()
  for (const name of ['D', 'E']) await expect(student(name)).toBeChecked()
  await save(4)
  await expect(confirm).toBeDisabled()
  await expect(form.getByText('本课次已全部点名')).toBeVisible()
  for (const id of [ids[0], ids[4]]) assert.equal((await submit([id])).status, 409)
  await check([2, 2, 2, 4, 4], 2)

  const firstBatch = page.locator('.history-item').filter({ hasText: '分批班' }).filter({ hasText: '扣除 2 课时/人' })
  const reverse = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '撤销点名记录' }) })
  const undo = async names => {
    await firstBatch.getByRole('button', { name: '撤销' }).click()
    for (const name of names) await reverse.locator('.delete-student-item').filter({ hasText: name }).locator('input').check()
    await reverse.getByRole('button', { name: /确认撤销/ }).click()
    await expect(student(names[0])).toBeChecked()
  }
  await undo(['A'])
  await expect(student('B')).toBeDisabled()
  await check([0, 2, 2, 4, 4], 2)
  await undo(['B', 'C'])
  await check([0, 0, 0, 4, 4], 4)
  const retries = await Promise.all([submit(ids.slice(0, 3)), submit(ids.slice(0, 3))])
  assert.deepEqual(retries.map(response => response.status).sort(), [201, 409])
  await check([2, 2, 2, 4, 4], 2)
  console.log('分批 3×2 + 2×4、重复拦截、撤销重算、并发重点及教师最短课时通过')
}
