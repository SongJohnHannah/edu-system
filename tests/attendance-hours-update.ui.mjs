import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'

const date = '2030-01-07'
const student = { id: 's1', name: '测试学生', status: 'active', enrollmentStage: 'enrolled', totalHours: 20, usedHours: 0 }
const course = { id: 'class-audit', name: '课时变更测试班', teacherId: 't1', studentIds: [student.id] }
const occurrence = { ...course, id: `${course.id}:${date}:3`, courseId: course.id, scheduleSlot: 3,
  date, originalDate: date, startTime: '09:00' }

const browser = await chromium.launch({ headless: true })
try {
  for (const manualHours of [null, 1]) {
    const context = await browser.newContext({ timezoneId: 'Asia/Shanghai' })
    try {
      await context.addInitScript(() => {
        localStorage.setItem('access_token', 'attendance-hours-test')
        localStorage.setItem('user', JSON.stringify({ id: 'test-admin', role: 'admin' }))
      })
      let currentHours = 1.5
      const writes = []
      await context.route('**/edusystem/api/**', async route => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        let json = []
        if (path.endsWith('/students')) json = [student]
        if (path.endsWith('/teachers')) json = [{ id: 't1', name: '测试老师' }]
        if (path.endsWith('/courses')) json = [{ ...course, hoursPerClass: currentHours }]
        if (path.endsWith('/courses/occurrences')) {
          json = [{ ...occurrence, hoursPerClass: currentHours, endTime: currentHours === 2 ? '11:00' : '10:30' }]
        }
        if (path.endsWith('/attendance')) {
          if (request.method() === 'POST') {
            const data = request.postDataJSON()
            writes.push(data)
            json = { id: 'test-attendance', ...data }
          } else json = { data: [], hasMore: false }
        }
        await route.fulfill({ json })
      })
      const page = await context.newPage()
      await page.clock.install({ time: new Date(`${date}T12:00:00+08:00`) })
      await page.goto('http://127.0.0.1:4174/attendance')
      await page.locator('.select-course .search-select').click()
      await page.getByText(course.name, { exact: false }).last().click()
      await page.locator('.attendance-form').getByRole('button', { name: /确认点名/ }).click()

      const confirmation = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '确认点名' }) })
      const hours = confirmation.getByRole('spinbutton', { name: '本次扣除课时' })
      const submit = confirmation.getByRole('button', { name: '确认点名' })
      await expect(hours).toHaveValue('1.5')
      if (manualHours !== null) await hours.fill(String(manualHours))
      currentHours = 2
      await submit.click()

      const confirmedHours = manualHours ?? 2
      await expect(confirmation.getByText('课程默认 2 课时', { exact: false })).toBeVisible()
      await expect(hours).toHaveValue(String(confirmedHours))
      assert.equal(writes.length, 0, '默认课时已更新时，必须等用户再次确认')
      await submit.click()
      await expect(confirmation).toBeHidden()
      assert.deepEqual(writes.map(({ scheduleSlot, hoursDeducted, expectedHoursPerClass }) =>
        [scheduleSlot, hoursDeducted, expectedHoursPerClass]), [[3, confirmedHours, 2]])
    } finally {
      await context.close()
    }
  }
  console.log('点名确认刷新最新课时，保留手动扣课输入并等待再次确认')
} finally {
  await browser.close()
}
