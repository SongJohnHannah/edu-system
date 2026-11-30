import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'

const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext()
  await context.addInitScript(() => {
    localStorage.setItem('access_token', 'course-schedule-test')
    localStorage.setItem('user', JSON.stringify({ id: 'admin-1', role: 'admin' }))
  })
  const course = { id: 'c1', name: '时段测试班', teacherId: 't1', weekday: 1,
    startTime: '09:00', endTime: '10:00', hoursPerClass: 2, studentIds: ['s1'],
    additionalSchedules: [{ scheduleSlot: 3, weekday: 2, startTime: '13:00', endTime: '14:00' }] }
  const addition = { weekday: 1, startTime: '08:00' }
  const preview = { endTime: '09:30', effectiveWeekStart: '2030-01-06' }
  const { promise: waitForTeachers, resolve: releaseTeachers } = Promise.withResolvers()
  const { promise: teachersRequested, resolve: markTeachersRequested } = Promise.withResolvers()
  let delayTeacherRefresh = false
  await context.route('**/edusystem/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    let json = []
    if (path.endsWith('/courses')) json = [structuredClone(course)]
    if (path.endsWith('/students')) json = [{ id: 's1', name: '测试学生', status: 'active', enrollmentStage: 'enrolled' }]
    if (path.endsWith('/teachers')) {
      if (delayTeacherRefresh) {
        markTeachersRequested()
        await waitForTeachers
      }
      json = [{ id: 't1', name: '测试老师', status: 'active' }]
    }
    if (path.endsWith('/additional-schedules') && request.method() === 'PUT') {
      const { additions, removals } = request.postDataJSON()
      if (removals.length) {
        assert.deepEqual(removals, [3])
        course.additionalSchedules = []
      } else {
        assert.deepEqual(additions, [{ ...addition, ...preview }])
        course.additionalSchedules = [{ scheduleSlot: 4, ...addition, ...preview }]
      }
      json = course
    }
    if (path.endsWith('/additional-schedules/preview') && request.method() === 'POST') {
      assert.deepEqual(request.postDataJSON(), { additions: [addition], removals: [] })
      json = [preview]
    }
    await route.fulfill({ json })
  })

  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  await page.goto('http://127.0.0.1:4174/courses')
  const card = page.locator('.course-card').filter({ hasText: course.name })
  await card.getByRole('button', { name: '添加上课时间' }).click()
  const modal = page.locator('.schedule-modal')
  delayTeacherRefresh = true
  const courseResponse = page.waitForResponse(response => response.url().endsWith('/api/courses'))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const [oldResponse] = await Promise.all([courseResponse, teachersRequested])
  assert.equal((await oldResponse.json())[0].additionalSchedules.length, 1)
  await modal.getByRole('button', { name: '删除 星期二 13:00-14:00' }).click()
  await modal.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('上课时间已保存', { exact: true }).waitFor()
  releaseTeachers()
  await card.waitFor()
  assert.equal(await card.getByText('星期二 13:00-14:00', { exact: true }).count(), 0, '旧刷新响应不应恢复已删除的时段')

  await card.getByRole('button', { name: '添加上课时间' }).click()
  await modal.locator('.search-select').nth(0).click()
  await page.locator('.n-base-select-option').getByText('星期一', { exact: true }).click()
  await modal.locator('.search-select').nth(1).click()
  await page.locator('.n-base-select-option').getByText('08:00', { exact: true }).click()
  await expect(modal.getByLabel('结束时间（自动计算）', { exact: true })).toHaveValue(preview.endTime)
  await modal.getByRole('button', { name: '保存', exact: true }).click()
  await card.getByText('星期一 08:00-09:30', { exact: true }).waitFor()
  console.log('删除时段后旧刷新响应不会恢复它，新增时段按生效课时预览并保存')
} finally {
  await browser.close()
}
