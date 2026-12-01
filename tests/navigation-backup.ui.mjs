import { chromium } from '@playwright/test'

const navigationOrder = ['/', '/students', '/weekly-schedule', '/trial-bookings', '/attendance', '/courses', '/calendar', '/teachers', '/teacher-stats', '/library', '/handovers']
const workbenchOrder = ['/attendance', '/students', '/library', '/courses', '/trial-bookings']
const previewUrl = process.env.NAVIGATION_PREVIEW_URL || 'http://127.0.0.1:4174'
const browser = await chromium.launch({ headless: true, channel: process.env.UI_BROWSER_CHANNEL || undefined })
try {
  for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [700, 900], [600, 900], [956, 440], [844, 390], [390, 844], [320, 700]]) for (const role of ['admin', 'teacher']) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1024, acceptDownloads: true })
    await context.addInitScript(currentRole => {
      localStorage.setItem('access_token', 'navigation-test')
      localStorage.setItem('user', JSON.stringify({
        id: currentRole === 'admin' ? 'admin-1' : 'teacher-1', role: currentRole,
        teacherId: currentRole === 'teacher' ? 't1' : null,
        displayName: currentRole === 'admin' ? '测试管理员' : '林老师'
      }))
    }, role)
    let importCalls = 0
    let exportCalls = 0
    await context.route('**/edusystem/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname.endsWith('/auth/profile')) {
        const profile = { id: role === 'admin' ? 'admin-1' : 'teacher-1', role, username: role, displayName: role === 'admin' ? '测试管理员' : '林老师' }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profile) })
      }
      if (pathname.endsWith('/backup/export')) {
        exportCalls++
        return route.fulfill({ status: 200, contentType: 'text/plain', body: '-- 测试备份\nDELETE FROM students;' })
      }
      if (pathname.endsWith('/backup/import-sql')) {
        importCalls++
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: '仅支持系统备份中的数据语句' }) })
      }
      if (pathname.endsWith('/library/books')) {
        return route.fulfill({ json: { items: [], hasMore: false } })
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })
    try {
      const page = await context.newPage()
      page.setDefaultTimeout(15000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`${previewUrl}/profile`, { waitUntil: 'domcontentloaded' })
      await page.getByRole('heading', { name: '个人账户' }).waitFor({ state: 'visible' })
      const expectedOrder = role === 'admin' ? navigationOrder : navigationOrder.filter(route => route !== '/handovers')
      if (width < 600) {
        if (await page.locator('.mobile-header').count()) throw new Error(`${width}px 手机顶部栏仍存在`)
        const mainTop = (await page.locator('main.main').boundingBox())?.y
        if (mainTop == null || mainTop > 1) throw new Error(`${width}px 手机页面仍被顶部栏占去一行：main y=${mainTop}`)
        await page.locator('.mobile-tab-bar').getByRole('button', { name: '更多' }).click()
        await page.locator('.mobile-more-menu').getByText('课程安排').waitFor({ state: 'visible' })
        if (await page.locator('.mobile-more-menu .more-item').count() < 6) throw new Error('手机更多菜单缺少入口')
        const mobileLinks = await page.locator('.mobile-tab-bar a, .mobile-more-menu a').evaluateAll(nodes => nodes.map(node => ({
          route: node.getAttribute('href'), icon: !!node.querySelector('svg')
        })))
        const actualOrder = mobileLinks.map(item => item.route).filter(route => route !== '/profile')
        if (JSON.stringify(actualOrder) !== JSON.stringify(expectedOrder)) throw new Error(`${width}px ${role} 手机导航顺序错误：${actualOrder.join(', ')}`)
        const missingIcons = mobileLinks.filter(item => !item.icon).map(item => item.route)
        if (missingIcons.length) throw new Error(`${width}px ${role} 手机导航缺少图标：${missingIcons.join(', ')}`)
        const missingActionIcons = await page.locator('.mobile-more-menu button:not(:has(svg, [role="img"]))').allTextContents()
        if (missingActionIcons.length) throw new Error(`${width}px ${role} 手机更多操作缺少图标：${missingActionIcons.join(', ')}`)
        const more = page.locator('.mobile-more-menu')
        if (!await more.getByRole('link', { name: '个人资料' }).isVisible() || !await more.getByRole('button', { name: '退出登录' }).isVisible()) {
          throw new Error(`${width}px ${role} 手机更多菜单缺少账户入口`)
        }
      } else {
        if (await page.getByRole('button', { name: '打开导航' }).count()) throw new Error(`${width}px PC/iPad 导航仍需多点一次打开`)
        const nav = page.locator('.desktop-nav .nav')
        for (const label of ['首页', '学生', '周排课', '试听预约', '点名']) {
          if (!await nav.getByRole('link', { name: label, exact: true }).isVisible()) throw new Error(`${width}px ${label} 没有直接显示`)
        }
        const header = page.locator('.header-content')
        const regions = await Promise.all(['.logo', '.nav', '.header-actions'].map(selector => header.locator(selector).boundingBox()))
        if (regions.some(box => !box || box.x < 0 || box.x + box.width > width + 1)) throw new Error(`${width}px 导航超出屏幕`)
        for (let i = 0; i < regions.length; i++) for (let j = i + 1; j < regions.length; j++) {
          const a = regions[i], b = regions[j]
          if (Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 &&
              Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1) throw new Error(`${width}px 导航与品牌或账户重叠`)
        }
        if (width >= 700 && (await header.boundingBox()).height > 65) throw new Error(`${width}px 导航没有保持一行`)
        if (process.env.NAV_SCREENSHOTS === '1' && role === 'admin') await page.screenshot({ path: `.qa/navigation-${width}.png`, animations: 'disabled' })
        await nav.getByRole('button', { name: '更多' }).click()
        await nav.getByRole('link', { name: '教师统计' }).waitFor({ state: 'visible' })
        if (!await nav.getByRole('link', { name: '课程安排' }).isVisible()) throw new Error('桌面更多菜单缺少课程入口')
        const actualOrder = await nav.locator('a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))
        if (JSON.stringify(actualOrder) !== JSON.stringify(expectedOrder)) throw new Error(`${width}px ${role} 桌面导航顺序错误：${actualOrder.join(', ')}`)
        await page.getByRole('button', { name: '账户' }).click()
        const summary = page.locator('.account-summary')
        await summary.waitFor({ state: 'visible' })
        if (role === 'admin' && (await summary.textContent()).trim() !== '测试管理员') throw new Error('管理员角色标签重复')
        const account = page.locator('.account-dropdown')
        if (!await account.getByRole('link', { name: '个人资料' }).isVisible() || !await account.getByRole('button', { name: '退出登录' }).isVisible()) {
          throw new Error(`${width}px ${role} 桌面账户菜单缺少账户入口`)
        }
      }
      const backupButton = width < 600
        ? page.locator('.mobile-more-menu').getByRole('button', { name: '数据备份与恢复' })
        : page.locator('.account-dropdown').getByRole('button', { name: '数据备份与恢复' })
      if (role === 'teacher') {
        if (await backupButton.count()) throw new Error(`${width}px 教师出现管理员备份入口`)
      } else {
        await backupButton.click()
        await page.getByRole('heading', { name: '数据备份与恢复' }).waitFor({ state: 'visible' })
        if (width === 320) {
          const modal = page.locator('.office-modal-shell').filter({ hasText: '数据备份与恢复' })
          const box = await modal.boundingBox()
          if (!box || box.x < 0 || box.x + box.width > width ||
              await modal.evaluate(element => element.scrollWidth > element.clientWidth + 2)) throw new Error('320px 备份弹窗横向裁切')
          if (process.env.MODAL_SCREENSHOTS === '1') await page.screenshot({ path: '.qa/modal-320-backup.png', animations: 'disabled' })
        }
        const download = page.waitForEvent('download')
        await page.getByRole('button', { name: '导出备份' }).click()
        if (!(await download).suggestedFilename().endsWith('.sql') || exportCalls !== 1) throw new Error(`${width}px 备份导出失败`)
        const input = page.locator('input[accept=".sql,.json"]')
        if (width === 1440) {
          await page.evaluate(() => {
            const originalText = File.prototype.text
            File.prototype.text = async function () {
              File.prototype.text = originalText
              throw new Error('read failed')
            }
          })
          await input.setInputFiles({ name: 'unreadable.sql', mimeType: 'text/plain', buffer: Buffer.from('DELETE FROM students;') })
          await page.getByText('备份文件读取失败，请重新选择').waitFor({ state: 'visible' })
          if (await page.getByRole('heading', { name: '确认恢复备份' }).isVisible() || importCalls !== 0) {
            throw new Error('读取失败仍打开恢复确认或提交了请求')
          }
        }
        await input.setInputFiles({ name: 'untrusted.sql', mimeType: 'text/plain', buffer: Buffer.from('DROP TABLE students;') })
        await page.getByRole('heading', { name: '确认恢复备份' }).waitFor({ state: 'visible' })
        if (importCalls !== 0) throw new Error(`${width}px 未确认即提交恢复`)
        await page.getByRole('button', { name: '取消', exact: true }).click()
        if (importCalls !== 0) throw new Error(`${width}px 取消恢复仍发送请求`)
        await input.setInputFiles({ name: 'untrusted.sql', mimeType: 'text/plain', buffer: Buffer.from('DROP TABLE students;') })
        await page.getByRole('button', { name: '确认恢复' }).click()
        await page.getByText('仅支持系统备份中的数据语句').first().waitFor({ state: 'visible' })
        if (importCalls !== 1) throw new Error(`${width}px 恢复请求次数错误`)
      }
      if (width === 390 && role === 'admin') {
        await page.goto(`${previewUrl}/trial-bookings`)
        await page.locator('.mobile-tab-bar a[href="/trial-bookings"].tab-active').waitFor({ state: 'visible' })
        if (await page.locator('.mobile-tab-bar button.tab-active').count()) throw new Error('试听预约错误地高亮了更多')
        await page.goto(`${previewUrl}/courses`)
        await page.locator('.mobile-tab-bar button.tab-active').waitFor({ state: 'visible' })
        if (await page.locator('.mobile-tab-bar a[href="/trial-bookings"].tab-active').count()) throw new Error('课程页错误地高亮了试听预约')
      }
      if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)) throw new Error(`${width}px ${role} 整页横向溢出`)

      await page.goto(previewUrl)
      await page.getByRole('heading', { name: '教师工作台' }).waitFor({ state: 'visible' })
      const quickActions = page.locator('.actions-grid')
      const actualActions = await quickActions.locator('a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))
      const expectedActions = role === 'admin' ? workbenchOrder : workbenchOrder.filter(route => route !== '/library')
      if (JSON.stringify(actualActions) !== JSON.stringify(expectedActions)) {
        throw new Error(`${width}px ${role} 工作台快捷入口顺序错误：${actualActions.join(', ')}`)
      }
      if (role === 'admin') {
        await quickActions.getByRole('link', { name: '图书馆', exact: true }).click()
      } else {
        const header = page.locator(width < 600 ? '.mobile-tab-bar' : '.desktop-nav')
        await header.getByRole('button', { name: '更多' }).click()
        const menu = page.locator(width < 600 ? '.mobile-more-menu' : '.nav-more-dropdown')
        await menu.getByRole('link', { name: '图书馆', exact: true }).click()
      }
      const libraryNav = page.getByRole('navigation', { name: '图书馆导航' })
      await libraryNav.waitFor({ state: 'visible' })
      if (JSON.stringify(await libraryNav.getByRole('link').allTextContents()) !== JSON.stringify(['借书', '还书', '记录', '书库'])) {
        throw new Error(`${width}px ${role} 缺少图书馆管理入口`)
      }
      await libraryNav.getByRole('link', { name: '书库' }).click()
      await page.getByRole('button', { name: '录入图书' }).click()
      await page.getByRole('heading', { name: '录入图书' }).waitFor({ state: 'visible' })
      if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)) {
        throw new Error(`${width}px ${role} 图书馆页面横向溢出`)
      }
      await page.getByRole('link', { name: '返回教务系统' }).click()
      await page.getByRole('heading', { name: '教师工作台' }).waitFor({ state: 'visible' })
      if (errors.length) throw new Error(`${width}px ${role} 脚本错误：${errors.join('; ')}`)
    } finally {
      await context.close()
    }
  }
  console.log('PC/iPad/H5 两种角色的工作台、导航尺寸、账户菜单和备份回归通过')
} finally {
  await browser.close()
}
