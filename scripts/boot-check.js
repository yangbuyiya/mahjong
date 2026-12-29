// node scripts/boot-check.js · 冷启动品牌等待画面与邀请流程：
// 快速连接无固定延时、慢连接可重试、维护优先、前台切换不重播、
// 前导零与一次预填、缺失重复非法参数、满桌反馈、刷新断线不重放、
// 连接受限时的复制链接与房号、手动选取与外部浏览器指引。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const errors = []
const portrait = { width: 360, height: 780 }
const mode = (phase = 'open', expectedAt = Date.now() + 3600000) => ({ phase, version: 1,
  message: phase === 'open' ? '' : '正在升级牌桌服务，感谢耐心等待。', expectedAt: phase === 'open' ? null : expectedAt })
const snapshot = (seq, state = mode()) => ({ seq, now: Date.now(), mode: state, announcements: [] })
const update = (seq, state) => ({ type: 'siteUpdate', site: snapshot(seq, state) })

async function mock(browser, { room = '', refuse = false, holdHello = false, clipboard = 'absent', ua } = {}) {
  const page = await browser.newPage({ viewport: portrait, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(12000)
  page.on('pageerror', e => errors.push(e.message))
  const init = [`
    localStorage.voice = localStorage.sound = 'off'
    localStorage.name = '启动游客'
    window.WebSocket=class extends WebSocket {
      constructor(...args) { super(...args); window.firstSocket??=this }
    }
  `]
  if (clipboard === 'absent') init.push(`Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })`)
  if (clipboard === 'recording') init.push(`Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: text => { window.copied = text; return Promise.resolve() } }, configurable: true
  })`)
  if (ua) init.push(`Object.defineProperty(navigator, 'userAgent', { get: () => ${JSON.stringify(ua)}, configurable: true })`)
  const f = { page, connections: 0, sent: [], seq: 0, release: null, joins: [] }
  await page.routeWebSocket(/\/ws$/, ws => {
    f.ws = ws
    f.connections++
    f.send = msg => ws.send(JSON.stringify(msg))
    const answer = () => {
      f.send({ type: 'welcome', site: snapshot(++f.seq), token: 'boot-session', user: null, accounts: false })
      f.send({ type: 'state', screen: 'lobby', name: '启动游客', now: Date.now() })
    }
    ws.onMessage(payload => {
      const msg = JSON.parse(payload)
      f.sent.push(msg)
      if (msg.type === 'hello') {
        if (refuse) return ws.close({ code: 1013 })
        if (holdHello && f.connections === 1) return   // 一直不回：模拟慢连接
        answer()
      }
      if (msg.type === 'ping' && !f.silent) f.send({type:'pong'})
      if (msg.type === 'siteSync') f.send(update(++f.seq))
      if (msg.type === 'join') {
        f.joins.push(msg.code)
        // 已满的房间：服务器拒绝并给出可理解的反馈
        f.send({ type: 'error', message: '房间 ' + msg.code + ' 已满，请核对房号或稍后再试' })
      }
    })
  })
  await page.addInitScript(init.join('\n'))
  await page.goto(url + room)
  return f
}

const lobby = f => f.page.locator('body[data-screen="lobby"]').waitFor()
const bootGone = f => f.page.locator('#boot').waitFor({ state: 'detached' })

let browser, url
try {
  const server = createServer({ timings: { bot: 90000, turn: 180000 } }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome' })
  const started = Date.now()

  // —— 快速连接：无固定延时，欢迎即移除，前导零保留，地址已清理 ——
  const quick = await mock(browser, { room: '?room=001234', clipboard: 'recording' })
  await lobby(quick)
  await bootGone(quick)
  assert.ok(Date.now() - started < 5000, '快速连接应立即放行，无固定展示延时')
  assert.equal(new URL(quick.page.url()).search, '', '房号已从地址清除')
  assert.equal(await quick.page.inputValue('#code'), '001234', '前导零保留并预填')
  // 确认一次后消费：满桌反馈可理解，不重复申请
  await quick.page.tap('form[data-action="join"] button')
  await quick.page.locator('#modal .warning').filter({ hasText: '已满' }).waitFor()
  assert.deepEqual(quick.joins, ['001234'], '只发送一次入座申请')
  await quick.page.locator('#modal .close').tap()

  // 刷新后地址无参数：不重放邀请
  await quick.page.reload()
  await lobby(quick)
  await bootGone(quick)
  assert.equal(await quick.page.locator('#modal form[data-action="join"]').count(), 0, '刷新不重放邀请')
  // 断线重连后不重放
  await quick.ws.close({ code: 1006 })
  await lobby(quick)
  assert.equal(await quick.page.locator('#modal form[data-action="join"]').count(), 0, '断线重连不重放邀请')
  await quick.page.close()

  // TCP 假在线。前台信号合并为一次同步，心跳失败后手动重试与联网合并。
  const half = await mock(browser)
  await lobby(half)
  await half.page.waitForFunction(()=>document.querySelector('#net').textContent.includes('ms'))
  half.silent=true
  await half.page.evaluate(()=>{
    for (let i=0;i<4;i++) {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
  await half.page.waitForSelector('#lost:not([hidden])')
  assert.equal(half.sent.filter(m=>m.type==='ping' && m.sync).length,1)
  half.silent=false
  await half.page.evaluate(()=>{
    for (let i=0;i<4;i++) {
      document.querySelector('#retry-now').click()
      window.dispatchEvent(new Event('online'))
    }
  })
  await half.page.waitForSelector('#net.online')
  await half.page.waitForTimeout(650)
  assert.equal(half.connections,2)
  assert.equal(await half.page.isVisible('#lost'),false)
  await half.page.close()

  // —— 重复参数取第一个；缺失或非法参数按普通启动 ——
  const dup = await mock(browser, { room: '?room=123456&room=654321' })
  await lobby(dup)
  assert.equal(await dup.page.inputValue('#code'), '123456', '重复参数取第一个合法房号')
  await dup.page.close()
  for (const room of ['', '?room=12ab', '?room=12345']) {
    const none = await mock(browser, { room })
    await lobby(none)
    assert.equal(await none.page.locator('#modal form[data-action="join"]').count(), 0, '无合法房号不弹确认：' + room)
    await none.page.close()
  }

  // —— 慢连接：等待画面可重试，重试建立新连接后放行 ——
  const slow = await mock(browser, { room: '?room=654321', holdHello: true })
  await slow.page.locator('#boot:not([hidden])').waitFor()
  assert.match(await slow.page.innerText('#boot-status'), /正在连接/)
  await slow.page.locator('#boot-retry:not([hidden])').waitFor()
  const before = slow.connections
  await slow.page.tap('#boot-retry')
  await lobby(slow)
  await bootGone(slow)
  await slow.page.evaluate(()=>window.firstSocket.onmessage({data:JSON.stringify({
    type:'welcome',token:'expired',site:{mode:{phase:'maintenance'}}
  })}))
  assert.equal(await slow.page.evaluate(()=>sessionStorage.session),'boot-session')
  assert.ok(slow.connections > before, '重试建立了新连接')
  assert.equal(await slow.page.inputValue('#code'), '654321', '重连后邀请仍有效且只预填一次')
  // 前台切换不重播启动画面
  await slow.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await slow.page.waitForTimeout(300)
  assert.equal(await slow.page.locator('#boot').count(), 0, '前台切换不重播启动画面')
  await slow.page.close()

  // —— 连接受限（微信内置浏览器）：复制链接与房号、手动选取、外部浏览器指引 ——
  const weChatUA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 MicroMessenger/8.0.42'
  const denied = await mock(browser, { room: '?room=234567', refuse: true, clipboard: 'absent', ua: weChatUA })
  await denied.page.locator('#boot-retry:not([hidden])').waitFor()
  assert.match(await denied.page.innerText('#boot-status'), /连接失败/)
  await denied.page.locator('#boot-invite:not([hidden])').waitFor()
  assert.equal(await denied.page.inputValue('#boot-link'), url + '/?room=234567', '可选取的邀请链接')
  assert.ok(await denied.page.isVisible('#boot-guide'), '外部浏览器指引可见')
  await denied.page.tap('#boot-copy-link')
  await denied.page.waitForFunction(() => document.getElementById('boot-status').textContent.includes('手动选取'))
  await denied.page.close()

  const copied = await mock(browser, { room: '?room=345678', refuse: true, clipboard: 'recording' })
  await copied.page.locator('#boot-invite:not([hidden])').waitFor()
  await copied.page.tap('#boot-copy-link')
  await copied.page.waitForFunction(() => window.copied)
  assert.equal(await copied.page.evaluate(() => window.copied), url + '/?room=345678')
  await copied.page.tap('#boot-copy-code')
  await copied.page.waitForFunction(() => window.copied === '345678')
  await copied.page.close()

  // 无房号时失败画面不含邀请复制
  const plain = await mock(browser, { refuse: true })
  await plain.page.locator('#boot-retry:not([hidden])').waitFor()
  assert.ok(await plain.page.locator('#boot-invite').isHidden(), '无邀请时隐藏复制区')
  assert.equal(await plain.page.isVisible('#boot-guide'), false, '非微信环境不显示浏览器指引')
  await plain.page.close()

  // —— 维护优先：正式维护显示维护屏，等待画面让位 ——
  const maint = await mock(browser, {})
  await lobby(maint)
  maint.send(update(++maint.seq, mode('maintenance')))
  await maint.page.locator('body[data-screen="maintenance"]').waitFor()
  assert.equal(await maint.page.locator('#boot').count(), 0, '维护时启动画面已移除')
  await maint.page.close()

  assert.deepEqual(errors, [], '无页面错误：' + errors.join(' | '))
  server.close()
  console.log('✓ 启动画面：快速连接即放行、慢连接可重试、维护优先、前台不重播；')
  console.log('  邀请：前导零预填、重复参数取首个、非法忽略、满桌反馈、刷新与断线不重放、受限环境复制与指引')
} finally {
  await browser?.close()
}
