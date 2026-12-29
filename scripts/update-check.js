// node scripts/update-check.js · 静默更新与版本回退
// 覆盖：发布探测与后台准备（sha256 校验、复用相同文件）、空闲大厅静默切换
// 且同一发布不循环刷新、忙碌（对局/弹窗/后台窗口）延后、失败退避、损坏与
// 中断不切换可恢复、低版本发布照常跟随、旧服务连续确认后回退注销清理。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const errors = []
const sha256hex = data => createHash('sha256').update(data).digest('hex')

// 等 SW 安装预热完成并刷新受控；设置加速时序。
async function controlled(page, url) {
  await page.goto(url)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(async () => {
    const keys = await (await caches.open('chuanxiang-player')).keys()
    return keys.some(r => new URL(r.url).pathname === '/art/icon-192.png')
  }, null, { timeout: 15000 })
  await page.reload()
  await page.waitForSelector('#net.online')
  assert.ok(await page.evaluate(() => navigator.serviceWorker.controller), '页面受 SW 控制')
}

// 页面自己的发布 revision（首页 meta）
const pageRevision = page => page.evaluate(() =>
  document.querySelector('meta[name="app-revision"]')?.content ?? '')

// 等待页面静默重载（同一 URL 再加载）；用 meta revision 变化观测
async function waitReload(page, fromRevision, timeout = 30000) {
  await page.waitForFunction(prev => {
    const now = document.querySelector('meta[name="app-revision"]')?.content
    return now && now !== prev && document.readyState === 'complete'
      && !!document.querySelector('#net.online')
  }, fromRevision, { timeout }).catch(async () => {
    console.log('[诊断] 轨迹:', await page.evaluate(() =>
      (window.__updatesTrace ?? []).join(' | ')).catch(() => '(页面不可评估)'),
      '屏幕:', await page.getAttribute('body', 'data-screen').catch(() => '?'),
      'notice:', await page.evaluate(() => document.querySelector('#notice')?.className).catch(() => '?'))
    throw new Error('未发生静默切换重载')
  })
}

const browser = await chromium.launch({ channel: 'chrome', args: ['--no-proxy-server'] })
try {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const url = 'http://127.0.0.1:' + port + '/'
  const real = await (await fetch(url + 'release.json')).json()

  // 构造一个可识别的新发布：icon-512 内容带标记、其余文件不变
  const marker = Buffer.from('updated-icon-512-' + Date.now())
  const filesB = real.files.map(f => f.path === '/art/icon-512.png'
    ? { ...f, size: marker.length, sha256: sha256hex(marker) } : f)
  const releaseB = { version: '2.0.6-test', files: filesB, revision: 'rel-b-' + sha256hex(filesB.map(f => f.path).join()).slice(0, 12) }
  const releaseRoute = route => route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(releaseB) })

  const homeHtml = await (await fetch(url)).text()
  // 首页 meta 与 mock 发布保持一致：切换重载后页面即运行目标发布
  const homeWith = target =>
    homeHtml.replace(/(<meta name="app-revision" content=")[^"]*(")/, '$1' + target + '$2')
  const mockHome = (context, target = releaseB.revision) => context.route(
    new RegExp('127\\.0\\.0\\.1:' + port + '/(?:$|\\?)'), route => route.fulfill({
      status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      body: homeWith(target),
    }))

  // —— 5.1 + 5.2 空闲大厅静默切换，同一发布不循环刷新 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('切换:' + e.message))
    await page.addInitScript(() => {
      localStorage['update-tuning'] = JSON.stringify({ poll: 3000, backoff: [500, 800, 1200, 1600] })
      localStorage.nickname = '更新牌友'
    })
    await controlled(page, url)
    const r1 = await pageRevision(page)
    assert.ok(r1, '页面带发布标识')

    // 页面先取用 icon-512 使其进入「在用」集合
    await page.evaluate(() => fetch('/art/icon-512.png'))
    await context.route('**/art/icon-512.png*', route =>
      route.fulfill({ status: 200, headers: { 'content-type': 'image/png' }, body: marker }))
    await context.route('**/release.json', route => route.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(releaseB) }))
    await mockHome(context)

    await waitReload(page, r1).catch(async () => {
      console.log('[诊断] 轨迹:', await page.evaluate(() => (window.__updatesTrace ?? []).join(' | ')))
      throw new Error('空闲大厅未静默切换')
    })
    const r2 = await pageRevision(page)
    assert.equal(r2, releaseB.revision, '空闲大厅静默切换到新发布')

    // 同一发布不再循环刷新；本地偏好保持
    await page.waitForTimeout(4000)
    assert.equal(await pageRevision(page), releaseB.revision, '同一发布不循环刷新')
    assert.equal(await page.evaluate(() => localStorage.nickname), '更新牌友', '本地偏好保持')

    // 切换后主缓存是标记内容（撤掉 route 后仍命中缓存）
    await context.unroute('**/art/icon-512.png')
    const served = await page.evaluate(async () => (await fetch('/art/icon-512.png')).text())
    assert.ok(served.startsWith('updated-icon-512-'), '切换后主缓存提供新版本内容：' + served.slice(0, 40))
    await context.close()
  }

  // —— 5.2 忙碌延后：对局、弹窗期间不刷页，空闲后生效 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('忙碌:' + e.message))
    await page.addInitScript(() => {
      localStorage['update-tuning'] = JSON.stringify({ poll: 2000, backoff: [500, 800, 1200, 1600] })
      localStorage.sound = localStorage.voice = 'off'
    })
    await controlled(page, url)
    const r1 = await pageRevision(page)
    await context.route("**/release.json", releaseRoute)
    await mockHome(context)

    // 进练习局（game 屏 = 忙碌）
    await page.tap('[data-do="practice"]')
    await page.locator('[data-do="exchange"]').waitFor({ timeout: 20000 })
    await page.waitForTimeout(4000)
    assert.equal(await pageRevision(page), r1, '对局期间不刷页')

    // 弹窗也算忙碌
    await page.tap('[data-do="exit"]')
    await page.locator('#modal[open]').waitFor({ timeout: 5000 })
    await page.waitForTimeout(2000)
    assert.equal(await pageRevision(page), r1, '弹窗期间不刷页')

    // 离桌回大厅空闲 → 切换
    await page.tap('#modal [data-do="leave"]')
    await page.waitForSelector('body[data-screen="lobby"]')
    await waitReload(page, r1)
    assert.equal(await pageRevision(page), releaseB.revision, '空闲后静默生效')
    await context.close()
  }

  // —— 5.3 窗口协调：同一浏览器中有窗口在局，两个页面都延后切换 ——
  {
    // 同一 context 才真正共享 SW 和 CacheStorage
    const gameContext = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true })
    const inGame = await gameContext.newPage()
    const lobbyPage = await gameContext.newPage()
    for (const page of [inGame, lobbyPage]) {
      page.on('pageerror', e => errors.push('协调:' + e.message))
      await page.addInitScript(() => {
        localStorage['update-tuning'] = JSON.stringify({ poll: 2000, backoff: [500, 800, 1200, 1600] })
        localStorage.sound = localStorage.voice = 'off'
      })
    }
    await controlled(inGame, url)
    const r1 = await pageRevision(inGame)
    // 第二个窗口同发布起点（预热已就绪，跳过等待直接受控）
    await controlled(lobbyPage, url)

    await inGame.tap('[data-do="practice"]')
    await inGame.locator('[data-do="exchange"]').waitFor({ timeout: 20000 })
    await gameContext.route('**/art/icon-512.png*',route=>route.fulfill({
      status:200,headers:{'content-type':'image/png'},body:marker
    }))
    await gameContext.route('**/release.json',releaseRoute)
    await mockHome(gameContext)
    await lobbyPage.waitForFunction(()=>window.__updatesTrace?.includes('busy-hold')).catch(async error=>{
      console.log('共享窗口更新轨迹',await lobbyPage.evaluate(()=>window.__updatesTrace?.slice(-10)))
      throw error
    })
    assert.equal(await pageRevision(inGame), r1, '另一窗口在局不受影响')
    assert.equal(await pageRevision(lobbyPage), r1, '共享缓存时大厅也延后切换')

    // 在局窗口回到自己空闲点后同样切换
    await inGame.tap('[data-do="exit"]')
    await inGame.tap('#modal [data-do="leave"]')
    await inGame.waitForSelector('body[data-screen="lobby"]')
    await Promise.all([waitReload(inGame,r1),waitReload(lobbyPage,r1)])
    assert.equal(await pageRevision(inGame), releaseB.revision, '在局窗口空闲后切换')
    await gameContext.close()
  }

  // —— 5.4 失败退避、文件损坏不切换、恢复后补齐、低版本发布照常跟随 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('损坏:' + e.message))
    await page.addInitScript(() => {
      localStorage['update-tuning'] = JSON.stringify({ poll: 2000, backoff: [500, 800, 1200, 1600] })
    })
    await controlled(page, url)
    const r1 = await pageRevision(page)

    // 发布入口暂时 503：退避重试，页面照常运行
    let releaseMode = 'fail'
    await context.route('**/art/icon-512.png*', route =>
      route.fulfill({ status: 200, headers: { 'content-type': 'image/png' }, body: marker }))
    await context.route('**/release.json', route => {
      if (releaseMode === 'fail') return route.fulfill({ status: 503, body: 'unavailable' })
      if (releaseMode === 'corrupt') return route.fulfill({ status: 200, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...releaseB, files: releaseB.files.map(f => f.path === '/art/icon-512.png' ? { ...f, sha256: '0'.repeat(64) } : f) }) })
      if (releaseMode === 'ok') return route.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(releaseB) })
      if (releaseMode === 'low') return route.fulfill({ status: 200, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...releaseB, version: '2.0.5-backrev', revision: 'rel-low-' + r1 }) })
      return route.continue()
    })
    await mockHome(context, 'rel-low-' + r1)
    await page.waitForTimeout(3000)
    assert.equal(await pageRevision(page), r1, '发布探测失败时页面照常运行')

    // 内容损坏（sha256 对不上）：校验拦截，不切换
    await page.evaluate(() => fetch('/art/icon-512.png')) // 进入「在用」集合
    releaseMode = 'corrupt'
    await page.waitForTimeout(4000)
    assert.equal(await pageRevision(page), r1, '损坏的发布不切换')

    // 恢复为正确内容：补齐后切换（revision 与版本字符串无关地跟随服务器）
    releaseMode = 'low'
    await waitReload(page, r1)
    assert.equal(await pageRevision(page), 'rel-low-' + r1, '低版本号发布照常切换（跟随服务器实际发布）')
    await context.close()
  }

  // —— 5.5 回退：旧站连续确认后注销清理；临时错误与断网不误判 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('回退:' + e.message))
    await page.addInitScript(() => {
      localStorage['update-tuning'] = JSON.stringify({ poll: 1500, backoff: [400, 600, 800, 1000], retireConfirm: 3 })
      localStorage.nickname = '回退牌友'
    })
    await controlled(page, url)

    // 旧站演练：发布探测 404，健康正常；首页内容区分新站与旧站
    const legacyHome = '<!doctype html><main id="lobby"></main><script type="module" src="/app.js"></script>'
    let legacyScript=false
    await context.route('**/app.js?retry=legacy-check',route=>route.fulfill({
      status:200,headers:{'content-type':legacyScript?'text/javascript':'text/html'},
      body:legacyScript ? "import {createSite} from './site.js'; new WebSocket('/ws'); const hello={type:'hello'}" : '<html>gateway</html>'
    }))
    let legacyMode = 'off' // off/on=404，legacyPage 控制首页特征
    let legacyPage = false // true=无发布标识的旧页面
    await context.route('**/release.json*', route => {
      if (legacyMode === 'on') return route.fulfill({ status: 404, body: 'no release' })
      return route.continue()
    })
    await context.route('**/healthz*', route => route.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' }))
    await context.route('**/?retry=legacy-check', route => route.fulfill({
      status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      body: legacyPage ? legacyHome : homeWith(real.revision),
    }))

    // 发布入口缺失但站点是新版（首页仍带发布标识）：只退避，不回退
    legacyMode = 'on'
    await page.waitForTimeout(6000)
    assert.ok(await page.evaluate(() => navigator.serviceWorker.controller),
      '新版站点的发布缺失不触发回退')

    // 连续确认旧站（无发布标识的旧首页）后：注销注册、清专属缓存、保留其他数据
    legacyPage = true
    await page.waitForTimeout(4500)
    assert.ok(await page.evaluate(()=>navigator.serviceWorker.controller),'代理错误页不视为可用的旧版脚本')
    // 回退后的实际导航也要提供没有 PWA 注册入口的旧页面。否则新页面会再次安装工作线程。
    // 仅模拟旧版不再注册 SW，导航与 WebSocket 仍由同一本地 HTTP 服务处理。
    await page.addInitScript(()=>{
      navigator.serviceWorker.register=()=>Promise.reject(new Error('旧服务无工作线程'))
    })
    legacyScript=true
    await page.waitForFunction(() => !navigator.serviceWorker.controller, null, { timeout: 20000 })
      .catch(async () => {
        console.log('[诊断] 轨迹:', await page.evaluate(() =>
          (window.__updatesTrace ?? []).join(' | ')).catch(() => '(不可评估)'))
        throw new Error('回退未发生')
      })
    const leftovers = await page.evaluate(async () =>
      (await caches.keys()).filter(name => name.startsWith('chuanxiang-')))
    assert.deepEqual(leftovers, [], '回退后专属缓存清空')
    assert.equal(await page.evaluate(() => localStorage.nickname), '回退牌友', '回退保留登录与偏好')

    // 回退后的页面在旧站上正常在线
    await page.waitForSelector('#net.online', { timeout: 15000 })
    await context.close()
  }

  // —— 5.5 断网不误判回退 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('断网:' + e.message))
    await page.addInitScript(() => {
      localStorage['update-tuning'] = JSON.stringify({ poll: 1500, backoff: [400, 600, 800, 1000], retireConfirm: 3 })
    })
    await controlled(page, url)
    // 两次旧站确认 + 一次断网 + 再两次：断网打断连续计数，不注销
    let probeMode = 'legacy'
    await context.route('**/release.json*', route => {
      if (probeMode === 'offline') return route.abort('connectionrefused')
      return route.fulfill({ status: 404, body: 'no release' })
    })
    await context.route('**/healthz*', route => route.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' }))
    await context.route('**/?retry=legacy-check', route => route.fulfill({
      status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<!doctype html><title>川湘麻将</title>' }))
    await page.waitForTimeout(1200) // 累计两次
    probeMode = 'offline'
    await page.waitForTimeout(1500) // 断网期间退避
    probeMode = 'legacy'
    await page.waitForTimeout(1200) // 只再累计一次
    assert.ok(await page.evaluate(() => navigator.serviceWorker.controller),
      '断网打断回退计数，不误判降版')
    await context.close()
  }

  assert.deepEqual(errors, [], '无页面错误：' + errors.join(' | '))
  server.close()
  console.log('✓ 更新：探测后台准备校验完整、空闲大厅静默切换且同一发布只刷一次、忙碌（对局/弹窗/另一窗口在局）延后；')
  console.log('  探测失败退避、损坏发布不切换可恢复、低版本号发布照常跟随；旧站连续确认才注销清理，临时错误与断网不误判')
} finally {
  await browser.close()
}
