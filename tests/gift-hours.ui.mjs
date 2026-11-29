import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const base = process.env.UI_BASE_URL || 'http://127.0.0.1:4174'
const date = '2026-10-01'
const browser = await chromium.launch({ headless: true })

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Shanghai' })
  await context.addInitScript(() => {
    localStorage.setItem('access_token', 'gift-hours-test')
    localStorage.setItem('user', JSON.stringify({ id: 'admin-1', role: 'admin', displayName: '测试管理员' }))
  })

  const students = [
    { id: 's1', name: '学生甲', status: 'active', enrollmentStage: 'enrolled', totalHours: 2, usedHours: 1, giftTotalHours: 8, giftUsedHours: 2 },
    { id: 's2', name: '学生乙', status: 'active', enrollmentStage: 'enrolled', totalHours: 10, usedHours: 0, giftTotalHours: 0, giftUsedHours: 2 }
  ]
  const courses = [{ id: 'c1', name: '阅读课', teacherId: 't1', studentIds: ['s1', 's2'], hoursPerClass: 1, archivedAt: null }]
  const occurrences = [{ id: `c1:${date}`, courseId: 'c1', originalDate: date, date, name: '阅读课', teacherId: 't1',
    startTime: '09:00', endTime: '10:00', studentIds: ['s1', 's2'], hoursPerClass: 1 }]
  const historyRecords = [
    { id: 'h1', type: 'add', hoursType: 'gift', hours: 8, remark: '赠送流水', operator: '管理员', createdAt: '2026-09-30 10:00:00' },
    { id: 'h2', type: 'deduct', hoursType: 'gift', hours: 2, remark: '赠送扣课', operator: '林老师', createdAt: '2026-09-30 11:00:00' },
    { id: 'h3', type: 'add', hoursType: 'normal', hours: 2, remark: '正常流水', operator: '管理员', createdAt: '2026-09-29 10:00:00' },
    { id: 'h4', type: 'deduct', hoursType: 'normal', hours: 1, remark: '正常扣课', operator: '林老师', createdAt: '2026-09-29 11:00:00' }
  ]
  const attendanceWrites = []
  const hourWrites = []

  await context.route('**/edusystem/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    let result = []
    if (path.endsWith('/add-hours') || path.endsWith('/subtract-hours')) {
      const body = request.postDataJSON()
      hourWrites.push(body)
      const student = students.find(item => path.includes(`/${item.id}/`))
      if (student && body.hoursType === 'gift') {
        student.giftTotalHours = Number(student.giftTotalHours || 0) + (path.endsWith('/add-hours') ? Number(body.hours) : -Number(body.hours))
      }
      result = student || students[0]
    } else if (path.endsWith('/students')) result = students
    else if (path.endsWith('/teachers')) result = [{ id: 't1', name: '林老师' }]
    else if (path.endsWith('/courses/occurrences')) result = occurrences
    else if (path.endsWith('/courses')) result = courses
    else if (path.endsWith('/hour-records')) result = { data: historyRecords, hasMore: false }
    else if (path.endsWith('/attendance') && request.method() === 'GET') result = { data: [], hasMore: false }
    else if (path.endsWith('/attendance') && request.method() === 'POST') {
      const body = request.postDataJSON()
      attendanceWrites.push(body)
      result = { id: 'a1', ...body, originalStudentIds: body.studentIds, courseName: '阅读课', createdAt: `${date} 12:00:00` }
    }
    await route.fulfill({ status: 200, json: result })
  })

  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install({ time: new Date('2026-10-01T12:00:00+08:00') })

  // 点名页：单切、全局切换、提交参数
  await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: '阅读课' }).click()
  const form = page.locator('.attendance-form')
  await form.locator('.student-item').first().waitFor({ state: 'visible' })
  const rowOf = name => form.locator('.student-item').filter({ hasText: name })
  assert.match(await rowOf('学生甲').innerText(), /正常 1/)
  assert.match(await rowOf('学生甲').innerText(), /赠 6/)
  assert.match(await rowOf('学生乙').innerText(), /正常 10/)
  assert.match(await rowOf('学生乙').innerText(), /赠 欠2/)

  await rowOf('学生甲').getByRole('button', { name: '正常课时', exact: true }).click()
  assert.match(await rowOf('学生甲').locator('.pool-active').innerText(), /赠 6/)
  await rowOf('学生乙').getByRole('button', { name: '正常课时', exact: true }).click()
  assert.match(await rowOf('学生乙').locator('.pool-active').innerText(), /赠 欠2/)

  const deductText = (await form.locator('.deduct-info').innerText()).replace(/\s+/g, ' ')
  assert.match(deductText, /正常课时 0 人/)
  assert.match(deductText, /集训课时（赠）2 人/)

  const global = page.getByRole('checkbox', { name: '全部使用集训课时（赠）' })
  assert.equal(await global.isChecked(), true)
  await global.uncheck()
  assert.match(await rowOf('学生甲').locator('.pool-active').innerText(), /正常 1/)
  assert.match(await rowOf('学生乙').locator('.pool-active').innerText(), /正常 10/)
  await global.check()
  assert.match(await rowOf('学生甲').locator('.pool-active').innerText(), /赠 6/)
  await page.screenshot({ path: '.qa/gift-attendance.png', animations: 'disabled' })

  await form.getByRole('button', { name: /确认点名/ }).click()
  const modal = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '确认点名' }) })
  await modal.waitFor({ state: 'visible' })
  assert.match((await modal.locator('.confirm-info').innerText()).replace(/\s+/g, ' '), /正常课时：0 人/)
  assert.match((await modal.locator('.confirm-info').innerText()).replace(/\s+/g, ' '), /集训课时（赠）：2 人/)
  assert.match(await modal.locator('.insufficient-list').innerText(), /学生乙（集训赠课）/)
  const pending = page.waitForRequest(request => request.url().endsWith('/attendance') && request.method() === 'POST')
  await modal.getByRole('button', { name: '确认点名', exact: true }).click()
  await pending
  await modal.waitFor({ state: 'hidden' })
  assert.equal(attendanceWrites.length, 1)
  assert.deepEqual(attendanceWrites[0].studentIds, ['s1', 's2'])
  assert.deepEqual(attendanceWrites[0].giftStudentIds, ['s1', 's2'])

  // 学生列表：赠课列显示剩余
  await page.goto(`${base}/students`, { waitUntil: 'domcontentloaded' })
  await page.locator('.table-container .table tbody tr').first().waitFor({ state: 'visible' })
  const studentRow = name => page.locator('.table-container .table tbody tr').filter({ hasText: name })
  assert.equal(await studentRow('学生甲').locator('td').nth(5).innerText(), '6')
  assert.equal(await studentRow('学生乙').locator('td').nth(5).innerText(), '-2')
  await page.screenshot({ path: '.qa/gift-students.png', animations: 'disabled' })

  // 课时详情：两套统计、课时类型、手动调整赠课
  await page.goto(`${base}/hours-history?studentId=s1`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '学生甲 - 课时记录' }).waitFor({ state: 'visible' })
  const statTexts = (await page.locator('.stat-item').allTextContents()).map(text => text.replace(/\s/g, ''))
  for (const expected of ['集训课时（赠）8', '赠课已用2', '赠课剩余6']) assert.ok(statTexts.includes(expected), `缺少 ${expected}`)
  assert.ok((await page.locator('.history-table thead').innerText()).includes('课时类型'))
  const giftRow = page.locator('.history-table tbody tr').filter({ hasText: '赠送流水' })
  const normalRow = page.locator('.history-table tbody tr').filter({ hasText: '正常流水' })
  assert.match(await giftRow.innerText(), /赠送/)
  assert.match(await normalRow.innerText(), /正常/)
  await page.screenshot({ path: '.qa/gift-history.png', animations: 'disabled' })

  await page.getByRole('button', { name: '调整集训课时（赠）' }).click()
  const giftModal = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '调整集训课时（赠）' }) })
  await giftModal.waitFor({ state: 'visible' })
  await giftModal.getByPlaceholder('请输入课时数').fill('2')
  await giftModal.getByRole('button', { name: '确认', exact: true }).click()
  await giftModal.waitFor({ state: 'hidden' })
  assert.equal(hourWrites.length, 1)
  assert.equal(hourWrites[0].hours, 2)
  assert.equal(hourWrites[0].hoursType, 'gift')
  const updatedStats = (await page.locator('.stat-item').allTextContents()).map(text => text.replace(/\s/g, ''))
  assert.ok(updatedStats.includes('赠课剩余8'), '调整后赠课剩余应刷新')

  // 手机端：真实触摸点击切换
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${base}/attendance`, { waitUntil: 'domcontentloaded' })
  await page.locator('.select-course .search-select').click()
  await page.locator('.n-base-select-option').filter({ hasText: '阅读课' }).click()
  const mobileToggle = rowOf('学生甲').locator('.gift-toggle')
  await mobileToggle.waitFor({ state: 'visible' })
  assert.match(await rowOf('学生甲').locator('.pool-active').innerText(), /正常 1/)
  await mobileToggle.scrollIntoViewIfNeeded()
  const toggleBox = await mobileToggle.boundingBox()
  assert.ok(toggleBox.width >= 90 && toggleBox.height >= 42, `手机端切换按钮太小：${JSON.stringify(toggleBox)}`)
  const cdp = await context.newCDPSession(page)
  const tapX = toggleBox.x + toggleBox.width / 2
  const tapY = toggleBox.y + toggleBox.height / 2
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tapX, y: tapY, id: 1 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(150)
  assert.match(await rowOf('学生甲').locator('.pool-active').innerText(), /赠 8/)
  await page.screenshot({ path: '.qa/gift-attendance-mobile.png', animations: 'disabled' })

  // 学生页「加减课时」弹窗支持赠送课时
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${base}/students`, { waitUntil: 'domcontentloaded' })
  await page.locator('.table-container .table tbody tr').first().waitFor({ state: 'visible' })
  await studentRow('学生甲').getByRole('button', { name: '加减课', exact: true }).click()
  const hoursModal = page.locator('.modal').filter({ has: page.getByRole('heading', { name: '加减课时' }) })
  await hoursModal.waitFor({ state: 'visible' })
  const infoText = (await hoursModal.locator('.hours-info').innerText()).replace(/\s+/g, ' ')
  assert.match(infoText, /正常剩余 1 课时/)
  assert.match(infoText, /赠送剩余 8 课时/)
  await hoursModal.getByRole('button', { name: '集训课时（赠）', exact: true }).click()
  await page.screenshot({ path: '.qa/gift-hours-modal.png', animations: 'disabled' })
  await hoursModal.locator('.hours-amount input').fill('1')
  const addPending = page.waitForRequest(request => request.url().endsWith('/add-hours') && request.method() === 'POST')
  await hoursModal.getByRole('button', { name: '确认', exact: true }).click()
  await addPending
  await hoursModal.waitFor({ state: 'hidden' })
  assert.equal(hourWrites.at(-1).hours, 1)
  assert.equal(hourWrites.at(-1).hoursType, 'gift')
  assert.equal(await studentRow('学生甲').locator('td').nth(5).innerText(), '9')

  assert.deepEqual(errors, [])
  console.log('赠课时：点名单切/全局切换、提交参数、学生列表剩余列、详情统计与手动调整通过')
} finally {
  await browser.close()
}
