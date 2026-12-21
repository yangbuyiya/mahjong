// node scripts/round-check.js [--screenshots] · 四个独立的触屏会话，真实好友房与两局结算。
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const names = ['青竹', '松风', '远山', '白云']
const sizes = [[844,390], [390,844], [568,320], [1280,720]]
const pages = [], states = [], errors = []
const received = new EventEmitter()
const all = fn => Promise.all(pages.map(fn))
const button = name => '[data-do="' + name + '"]'
const trustee = button('trustee')
const again = '#results ' + button('again')
const shot = (page, name) => process.argv.includes('--screenshots') &&
  page.screenshot({path:'.tmp/round/' + name + '.png', animations:'disabled'})

// 同步等待四端的真实快照，不注入动作，也不靠延时猜测何时托管完成。
async function synced(predicate) {
  const signal = AbortSignal.timeout(12000)
  while (!states.every(predicate)) await once(received, 'state', {signal})
}

async function reachable(page, selector) {
  const target = page.locator(selector)
  await target.waitFor()
  await target.tap({trial:true})
  const hit = await target.evaluate(el => {
    const r = el.getBoundingClientRect()
    return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  })
  assert.ok(hit, selector + ' 被遮挡或超出屏幕 ' + JSON.stringify(page.viewportSize()))
}

async function openRoom(url) {
  await all(async page => {
    await page.goto(url)
    await page.waitForSelector('#net.online')
  })
  await pages[0].tap(button('create'))
  const code = await pages[0].locator('#digits').innerText()
  for (const page of pages.slice(1)) {
    await page.tap(button('join'))
    await page.fill('#code', code)
    await page.tap('#modal form button')
    await page.waitForSelector(page === pages[3] ? trustee : '#digits')
  }
  return code
}

async function freshRound(code, round) {
  await pages[0].waitForSelector('#board[data-renderer="webgl"] canvas')
  await all(async (page, i) => {
    await page.waitForSelector(button('exchange'))
    await reachable(page, trustee)
    const s = states[i]
    assert.deepEqual([s.code,s.round,s.mode,s.variant,s.seat], [code,round,'private','sichuan',i])
    assert.deepEqual(s.players.map(p => p.name), names)
    assert.ok(s.players.every(p => p.online && !p.bot && p.trustee === false && p.nextReady === false))
    assert.ok(s.game.players.every(p => !p.won && !p.melds.length && !p.discards.length && p.score === 0))
    assert.equal(s.game.phase, 'exchange')
    assert.equal(await page.locator('#hand .tile:enabled').count(), i === 0 ? 14 : 13)
    assert.equal(await page.locator('#results .rank').count(), 0)
    assert.equal(await page.locator(trustee).getAttribute('aria-pressed'), 'false')
    assert.match(await page.locator(trustee).innerText(), /托管/)
  })
}

async function toggle(page, enabled) {
  await page.tap(trustee)
  await page.waitForSelector(trustee + '[aria-pressed="' + enabled + '"]')
}

async function takeover() {
  const host = pages[0], {id, deadline} = states[0]
  await toggle(host, true)
  await synced(s => s.players[0].trustee && s.game.players[0].ready)
  for (const s of states) assert.deepEqual([s.id,s.deadline], [id,deadline], '托管改变了时限')
  await host.reload()
  await host.waitForSelector(trustee + '[aria-pressed="true"]')
  assert.match(await host.locator(trustee).innerText(), /取消托管/)
  await reachable(host, button('takeover'))
  await shot(host, 'trustee-landscape')
  await toggle(host, false)
  await synced(s => s.players.every(p => p.trustee === false))
  for (const s of states) assert.deepEqual([s.id,s.deadline], [id,deadline], '开关或重连改变了时限')

  for (const page of pages.slice(1)) await toggle(page, true)
  await synced(s => s.game.phase === 'lack' && s.players.slice(1).every(p => p.trustee))
  await Promise.all(pages.slice(1).map(page => reachable(page, button('takeover'))))
  await shot(pages[1], 'trustee-portrait')
  await shot(pages[2], 'trustee-compact')
  await host.locator(button('lack')).first().tap()
  await host.waitForSelector('#hand .tile:enabled')
  assert.equal(states[0].players[0].trustee, false)
  assert.ok(states[0].game.players.every(p => p.lack !== null), '手动定缺未生效')
  await toggle(host, true)
  console.log('✓ 主动托管、刷新保留、取消接管、手动定缺、其他座位继续托管，操作时限保持不变')
}

async function ready(seats) {
  await all(async (page, i) => {
    const status = page.locator('#results .next-status')
    await status.filter({hasText:new RegExp(seats.length + '\\s*/\\s*4')}).waitFor()
    assert.equal(await page.locator(again).getAttribute('aria-pressed'), String(seats.includes(i)))
    assert.deepEqual(states[i].players.map(p => p.nextReady), names.map((_,j) => seats.includes(j)))
  })
}

async function settlement(round) {
  await all(async (page, i) => {
    await page.waitForSelector('#results .rank', {timeout:30000})
    await reachable(page, again)
    assert.equal(states[i].round, round)
    assert.equal(states[i].game.phase, 'over')
    const scores = (await page.locator('#results .rank b').allInnerTexts()).map(Number)
    assert.equal(scores.length, 4)
    assert.equal(scores.reduce((a,b) => a + b, 0), 0)
    assert.match(await page.locator(again).innerText(), /下一局/)
  })
  await ready([])
}

const server = createServer({timings:{bot:50, exchange:90000, lack:90000, turn:90000, claim:90000}})
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({channel:'chrome', args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  for (const [i, [width,height]] of sizes.entries()) {
    const page = await browser.newPage({viewport:{width,height}, isMobile:i < 3, hasTouch:true})
    pages.push(page)
    page.setDefaultTimeout(12000)
    // 房主走 3D 渲染，另外三台使用兼容画布，屏蔽加速对局的密集音效。
    if (i !== 0) await page.route('**/vendor/three.module.js', route => route.abort())
    await page.addInitScript(name => {
      localStorage.name = name
      localStorage.voice = localStorage.sound = 'off'
    }, names[i])
    page.on('pageerror', e => errors.push(e.message))
    page.on('websocket', ws => ws.on('framereceived', ({payload}) => {
      const msg = JSON.parse(payload)
      if (msg.type === 'error') errors.push(msg.message)
      if (msg.type === 'state') {
        states[i] = msg
        received.emit('state')
      }
    }))
  }
  const code = await openRoom('http://127.0.0.1:' + server.address().port)
  await freshRound(code, 1)
  const initialId = states[0].id
  await takeover()
  await settlement(1)
  await pages[0].tap(again)
  await ready([0])
  await pages[0].tap(again)
  await ready([])
  for (const i of [1,2,3]) {
    await pages[i].tap(again)
    await ready([1,2,3].slice(0,i))
  }
  await shot(pages[0], 'ready-landscape')
  await shot(pages[1], 'ready-portrait')
  await shot(pages[2], 'ready-compact')
  await pages[0].tap(again)
  await freshRound(code, 2)
  assert.notEqual(states[0].id, initialId)
  await shot(pages[0], 'round-two')
  console.log('✓ 四端准备计数、取消准备、原桌第二局，房号玩法和座位保持不变，手动操作与积分重置')
  await toggle(pages[1], true)
  await pages[1].tap(button('takeover'))
  await synced(s => s.players[1].trustee === false)
  for (const page of pages) await toggle(page, true)
  await settlement(2)
  assert.deepEqual(errors, [])
  console.log('✓ 好友房两局完整结算，横屏、竖屏和桌面触控通过')
} finally {
  await browser?.close()
  server.close()
}
