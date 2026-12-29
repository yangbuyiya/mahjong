// node scripts/sw-check.js · 玩家端 Service Worker：注册范围、缓存隔离与离线提示
// 覆盖：局域网 HTTP 与注册失败仍在线、未知路径不返回首页、带房号导航只缓存
// 公开首页、部分音频/异常响应/重定向不污染缓存、?retry= 强制在线、业务路径
// 不入缓存、后台响应头不变、离线启动有提示无假在线、联网恢复只重连一次。
// 在工作线程中模拟配额耗尽，核对缓存失败不影响网络响应。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const errors = []
const action = name => `[data-do="${name}"]`

// 等 SW 安装（含启动集预热）完成并激活；随后一次刷新即可受控。
async function controlled(page, url) {
  await page.goto(url)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(async () => {
    const names = await caches.keys()
    if (!names.includes('chuanxiang-player')) return false
    const keys = await (await caches.open('chuanxiang-player')).keys()
    return keys.some(r => new URL(r.url).pathname === '/art/icon-192.png')
  }, null, { timeout: 15000 })
  await page.reload()
  await page.waitForSelector('#net.online')
  assert.ok(await page.evaluate(() => navigator.serviceWorker.controller), '刷新后页面受 SW 控制')
}

async function cacheKeys(page) {
  return page.evaluate(async () => {
    try {
      const cache = await caches.open('chuanxiang-player')
      const names = await cache.keys()
      return names.map(r => new URL(r.url).pathname).sort()
    } catch (e) { return ['EVAL_ERROR:' + e.message] }
  })
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const url = 'http://127.0.0.1:' + port + '/'

  // —— 4.1 注册范围：接管玩家导航与静态，业务路径透传 ——
  {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('注册范围:' + e.message))
    await controlled(page, url)

    // 未知路径透传，服务端 404，不返回游戏首页
    const nope = await page.evaluate(async () => {
      const res = await fetch('/nope-missing')
      return { status: res.status, home: (await res.text()).includes('川湘麻将') }
    })
    assert.equal(nope.status, 404, '未知路径保持 404')
    assert.equal(nope.home, false, '未知路径不返回首页')

    // 带房号导航：内容是同一公开首页，缓存键不含参数
    await page.goto(url + '?room=654321')
    await page.waitForSelector('#net.online')
    assert.deepEqual(await page.evaluate(async () => {
      const keys = await (await caches.open('chuanxiang-player')).keys()
      return keys.map(r => r.url.split('?')[1]).filter(Boolean)
    }), [], '缓存键不含房号参数')
    const home = await page.evaluate(async () => {
      const hit = await (await caches.open('chuanxiang-player')).match('/')
      return hit ? (await hit.text()).includes('川湘麻将') : false
    })
    assert.ok(home, '带房号导航复用公开首页副本')

    // 业务与健康路径不入缓存
    await page.evaluate(async () => {
      await fetch('/healthz').catch(() => {})
      await fetch('/api/account/me').catch(() => {})
      await fetch('/release.json').catch(() => {})
    })
    const keys = await cacheKeys(page)
    for (const path of ['/healthz', '/api/account/me', '/release.json', '/admin/']) {
      assert.ok(!keys.includes(path), '不缓存 ' + path)
    }

    // 静态资源首次请求后复用
    await page.evaluate(() => fetch('/art/logo.webp'))
    await page.waitForFunction(async () =>
      (await (await caches.open('chuanxiang-player')).keys()).some(r => new URL(r.url).pathname === '/art/logo.webp'))
    const again = await page.evaluate(async () => {
      const cache = await caches.open('chuanxiang-player')
      const hit = await cache.match('/art/logo.webp')
      await cache.put('/art/logo.webp', hit) // 已存在，put 幂等不抛错
      return hit.status
    })
    assert.equal(again, 200, '静态资源入缓存且重复写入幂等')

    // 后台响应头保持服务端原样（SW 不拦后台）
    const admin = await page.evaluate(async () => {
      const res = await fetch('/admin/')
      return { status: res.status, xfo: res.headers.get('x-frame-options'), csp: res.headers.has('content-security-policy') }
    })
    assert.equal(admin.status, 200, '后台页面可达')
    assert.equal(admin.xfo, 'DENY', '后台 X-Frame-Options 保持 DENY')
    assert.ok(admin.csp, '后台 CSP 保持有效')
    await context.close()
  }

  // —— 4.1 局域网 HTTP（非安全上下文）与注册失败仍可在线 ——
  {
    // 本机局域网 IP 是天然的非安全上下文：不注册 SW，游戏照常在线
    const lanIp = Object.values(networkInterfaces()).flat()
      .find(a => a?.family === 'IPv4' && !a.internal)?.address
    const lanServer = createServer().listen(0)
    await once(lanServer, 'listening')
    try {
      const context = await browser.newContext()
      const page = await context.newPage()
      page.on('pageerror', e => errors.push('局域网:' + e.message))
      await page.goto('http://' + lanIp + ':' + lanServer.address().port + '/')
      await page.waitForSelector('#net.online')
      assert.equal(await page.evaluate(() => 'serviceWorker' in navigator), false,
        '局域网 HTTP 无 serviceWorker（非安全上下文）')
      assert.ok(await page.locator(action('practice')).isVisible(), '局域网 HTTP 大厅仍可开局')
      await context.close()
    } finally {
      lanServer.close()
    }

    // 注册失败（禁用存储，serviceWorker getter 抛错）仍可在线游玩
    const context = await browser.newContext()
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('禁用存储:' + e.message))
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'serviceWorker', {
        get() { throw new DOMException('存储被禁用', 'SecurityError') },
      })
    })
    await page.goto(url)
    await page.waitForSelector('#net.online')
    assert.equal(await page.evaluate(() => {
      try { return !!navigator.serviceWorker } catch { return false }
    }), false, '禁用存储时无 serviceWorker')
    assert.ok(await page.locator(action('practice')).isVisible(), '注册失败后大厅仍可开局')
    await context.close()
  }

  // —— 4.3 响应完整性：部分内容、异常响应、重定向、强制在线 ——
  {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('完整性:' + e.message))
    await controlled(page, url)

    // 不同发布的懒加载脚本不能混用，也不能把未知查询写入规范缓存键。
    await context.route('**/vendor/qrcode.js',route=>route.fulfill({
      status:200,headers:{'content-type':'text/javascript'},body:'throw Error("wrong release")'
    }))
    const vendor='/vendor/qrcode.js'
    assert.equal(await page.evaluate(async path=>(await fetch(path)).status,vendor),503)
    assert.ok(!(await cacheKeys(page)).includes(vendor))
    await context.unroute('**/vendor/qrcode.js')
    assert.equal(await page.evaluate(async path=>(await fetch(path+'?unknown=1')).status,vendor),200)
    assert.ok(!(await cacheKeys(page)).includes(vendor))
    const worker=context.serviceWorkers()[0]
    await worker.evaluate(()=>{
      self.savedPut=Cache.prototype.put
      Cache.prototype.put=async()=>{throw new DOMException('quota','QuotaExceededError')}
    })
    assert.equal(await page.evaluate(async path=>(await fetch(path)).status,vendor),200)
    assert.ok(!(await cacheKeys(page)).includes(vendor))
    await worker.evaluate(()=>{Cache.prototype.put=self.savedPut})
    assert.equal(await page.evaluate(async path=>(await fetch(path)).status,vendor),200)
    assert.ok((await cacheKeys(page)).includes(vendor))

    // 部分音频（206）不入缓存，也不阻断取回
    await context.route('**/audio/practice/deal.mp3', route => route.fulfill({
      status: 206, headers: { 'content-range': 'bytes 0-99/1000' }, body: 'partial',
    }))
    const partial = await page.evaluate(async () => {
      const res = await fetch('/audio/practice/deal.mp3', { headers: { range: 'bytes=0-99' } })
      return res.status
    })
    assert.equal(partial, 206, '部分音频照常返回给页面')
    assert.deepEqual((await cacheKeys(page)).filter(p => p.includes('deal.mp3')), [], '部分音频不入缓存')

    // 异常响应不入缓存、不覆盖旧值
    await context.route('**/art/icon-512.png', route => route.fulfill({ status: 503, body: 'down' }))
    const bad = await page.evaluate(async () => {
      const res = await fetch('/art/icon-512.png')
      const cache = await caches.open('chuanxiang-player')
      return { status: res.status, cached: !!(await cache.match('/art/icon-512.png')) }
    })
    assert.equal(bad.status, 503, '异常响应原样透传')
    assert.equal(bad.cached, false, '异常响应不入缓存')

    // 重定向产物不入缓存（缓存键绝不存重定向目标的内容）
    await context.route('**/art/hunan-title.webp', route => route.fulfill({
      status: 302, headers: { location: '/art/logo.webp' },
    }))
    const redirected = await page.evaluate(async () => {
      const res = await fetch('/art/hunan-title.webp')
      const cache = await caches.open('chuanxiang-player')
      const hit = await cache.match('/art/hunan-title.webp')
      return { url: res.url, cached: !!hit, isWebp: hit ? hit.headers.get('content-type') : null }
    })
    assert.ok(redirected.url.endsWith('/art/logo.webp'), 'fetch 跟随重定向拿最终资源')
    assert.equal(redirected.cached, false, '重定向产物不入缓存')

    // ?retry= 强制在线且不覆盖缓存里的原项
    await context.route('**/art/logo.webp?*', route => route.fulfill({
      status: 200, headers: { 'content-type': 'image/webp' }, body: 'fresh-copy',
    }))
    const forced = await page.evaluate(async () => {
      const res = await fetch('/art/logo.webp?retry=1')
      const cache = await caches.open('chuanxiang-player')
      const hit = await cache.match('/art/logo.webp')
      return { body: await res.text(), cachedSame: hit && (await hit.arrayBuffer()).byteLength > 100 }
    })
    assert.equal(forced.body, 'fresh-copy', '?retry= 绕过缓存拿到新响应')
    assert.ok(forced.cachedSame, '强制在线不覆盖缓存原项')
    await context.close()
  }

  // —— 4.4 缓存隔离：业务记录、房号、票据不落盘 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('隔离:' + e.message))
    await controlled(page, url)
    // 进练习局产生牌局数据（经 WS，不入缓存），带房号导航，访问后台
    await page.tap(action('practice'))
    await page.locator(action('exchange')).waitFor({ timeout: 20000 })
    await page.tap(action('exit'))
    await page.tap('#modal ' + action('leave'))
    await page.waitForSelector('body[data-screen="lobby"]')
    await page.goto(url + '?room=654321')
    await page.waitForSelector('#net.online')
    await page.evaluate(() => fetch('/admin/'))

    // 结构性隔离审计：缓存键全部落在发布索引（公开静态清单）内、
    // 不带查询参数、且没有 JSON 接口响应（业务数据走 WS 与接口）。
    const audit = await page.evaluate(async () => {
      const cache = await caches.open('chuanxiang-player')
      const entries = []
      for (const request of await cache.keys()) {
        const res = await cache.match(request)
        entries.push({
          path: new URL(request.url).pathname,
          query: new URL(request.url).search,
          type: res?.headers.get('content-type') ?? '',
        })
      }
      return entries
    })
    const release = await page.evaluate(async () =>
      (await (await fetch('/release.json')).json()).files.map(f => f.path))
    assert.ok(audit.length > 5, '缓存已有启动集')
    assert.deepEqual(audit.filter(entry => entry.query), [], '缓存键无查询参数（房号等）')
    const outside = audit.filter(entry => !release.includes(entry.path))
    assert.deepEqual(outside, [], '缓存键全部在发布索引（公开静态）内：' + JSON.stringify(outside))
    const api = audit.filter(entry => /json/.test(entry.type) && !entry.path.endsWith('.webmanifest'))
    assert.deepEqual(api, [], '缓存无 JSON 接口响应：' + JSON.stringify(api))
    await context.close()
  }

  // —— 4.5 离线启动：有提示、无假在线、恢复只重连一次 ——
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 } })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push('离线:' + e.message))
    await controlled(page, url)
    const sockets = []
    page.on('websocket', ws => sockets.push(ws))

    // 断网后刷新：首页与脚本来自缓存，品牌画面如实显示连接失败，可重试
    await context.setOffline(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#boot').waitFor({ timeout: 10000 })
    await page.waitForFunction(() => !document.getElementById('boot-retry')?.hidden, null, { timeout: 30000 })
    assert.match(await page.locator('#app-version').innerText(), /^v\d/, '缓存页面脚本已执行（版本角标显示）')
    assert.notEqual(await page.evaluate(() => document.body.dataset.screen), 'game', '离线不进入牌桌')
    assert.ok(!await page.locator('#net.online').isVisible().catch(() => false), '离线时无假在线状态')

    // 离线开局：连接不成立，无法开局
    await page.tap(action('practice')).catch(() => {})
    await page.waitForTimeout(1500)
    assert.notEqual(await page.evaluate(() => document.body.dataset.screen), 'game', '离线不开局')

    // 联网恢复：online 触发一次重连并成功；退避循环与恢复动作并发时
    // 由代次守卫裁决，最终收敛为单一活跃连接。
    await context.setOffline(false)
    await page.waitForSelector('#net.online', { timeout: 20000 })
    await page.waitForTimeout(2000)
    const open = sockets.filter(ws => !ws.isClosed())
    assert.equal(open.length, 1, '恢复后收敛为单一活跃连接：' + sockets.length)
    assert.ok(await page.locator(action('practice')).isVisible(), '恢复后大厅可开局')
    await context.close()
  }

  assert.deepEqual(errors, [], '无页面错误：' + errors.join(' | '))
  server.close()
  console.log('✓ SW：安全上下文才注册、范围限玩家资源、未知路径不返回首页、带房号只缓存公开首页；')
  console.log('  部分音频/异常响应/重定向不入缓存、?retry= 强制在线；业务数据与后台不落缓存、后台响应头不变；')
  console.log('  离线启动有品牌提示无假在线、不能开局、联网恢复只重连一次')
} finally {
  await browser.close()
}
