// node scripts/bot-check.js [--screenshots] · 三人补齐、原桌再战、腾位邀请第四人。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const names = ['青竹', '松风', '远山', '白云']
const pages = [], states = [], errors = []
const trio = fn => Promise.all(pages.slice(0, 3).map(fn))
const fill = '#waiting [data-do="fillBots"]'
const confirm = '#modal button[type="submit"]'
const again = '#results [data-do="again"]'
const wait = '#results [data-do="waitFriends"]'
const shot = name => process.argv.includes('--screenshots') &&
  pages[0].screenshot({path:'.tmp/bots/' + name + '.png', animations:'disabled'})

async function open(url, width, height) {
  const i = pages.length
  const page = await browser.newPage({viewport:{width,height}, isMobile:width < 1000, hasTouch:true})
  pages.push(page)
  page.setDefaultTimeout(12000)
  if (i) await page.route('**/vendor/three.module.js', route => route.abort())
  await page.addInitScript(name => {
    localStorage.name = name
    localStorage.voice = localStorage.sound = 'off'
  }, names[i])
  page.on('pageerror', e => errors.push(e.message))
  page.on('websocket', ws => ws.on('framereceived', ({payload}) => {
    const msg = JSON.parse(payload)
    if (msg.type === 'error') errors.push(msg.message)
    if (msg.type === 'state') states[i] = msg
  }))
  await page.goto(url)
  await page.waitForSelector('#net.online')
  if (new URL(url).searchParams.has('room')) {
    assert.equal(await page.locator('#code').inputValue(), states[0].code)
    await page.tap('form[data-action="join"] button')
  }
  return page
}

// 在 Playwright 可能自动滚动前检查按钮位置和命中区域。
async function reachable(page, selector) {
  const target = page.locator(selector)
  await target.waitFor()
  const hit = await target.evaluate(el => {
    const r = el.getBoundingClientRect()
    return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
  })
  assert.ok(hit, selector + ' 被遮挡或超出屏幕 ' + JSON.stringify(page.viewportSize()))
  await target.tap({trial:true})
}

async function ready(n) {
  await trio(page => page.locator('#results .next-status').filter({
    hasText:new RegExp(n + '\\s*/\\s*3'),
  }).waitFor({timeout:30000}))
}

async function play(code, round) {
  await trio(async (page, i) => {
    await page.waitForSelector('[data-do="exchange"]')
    const s = states[i]
    assert.deepEqual([s.code,s.round,s.seat,s.hostSeat,s.variant], [code,round,i,0,'sichuan'])
    assert.deepEqual(s.players.slice(0,3).map(p => p.name), names.slice(0,3))
    assert.ok(s.players[3].bot && s.players[3].filler)
    assert.ok(s.players.every(p => !p.trustee && !p.nextReady))
    assert.match(await page.locator('#seats [data-seat="3"]').innerText(), /电脑|机器人/)
  })
  const bot = states[0].players[3].name
  await trio(page => page.tap('[data-do="trustee"]'))
  await ready(0)
  await trio(async (page, i) => {
    await reachable(page, again)
    const botRow = page.locator('#results .rank').filter({hasText:bot})
    assert.match(await botRow.innerText(), /电脑|机器人/)
    assert.doesNotMatch(await botRow.innerText(), /已离桌/)
    if (i === 0) await reachable(page, wait)
    else assert.equal(await page.locator(wait).isVisible(), false)
  })
  return bot
}

const server = createServer({timings:{bot:45, exchange:90000, lack:90000, turn:90000, claim:90000}})
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({channel:'chrome', args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const host = await open('http://127.0.0.1:' + server.address().port, 568, 320)
  await host.tap('[data-do="create"]')
  const code = await host.locator('#digits').innerText()
  const invite = await host.locator('.invite').inputValue()
  assert.equal(new URL(invite).searchParams.get('room'), code)
  const guest = await open(invite, 1280, 720)
  await guest.waitForSelector('#digits')
  assert.equal(await guest.locator(fill).isVisible(), false)
  assert.match(await guest.locator('#waiting').innerText(), /房主/)
  await reachable(host, fill)
  await reachable(host, '#waiting [data-do="copy"]')
  await reachable(host, '#waiting [data-do="leave"]')
  await shot('room-compact')
  await host.tap(fill)
  await reachable(host, confirm)
  await host.locator('#modal [data-do="close"]').last().tap()
  await host.waitForSelector('#modal', {state:'hidden'})
  assert.equal(states[0].players.length, 2)
  await host.setViewportSize({width:320, height:568})
  for (const selector of [fill, '#waiting [data-do="copy"]', '#waiting [data-do="leave"]']) {
    await reachable(host, selector)
  }
  await shot('room-portrait')
  await host.setViewportSize({width:1280, height:720})
  await reachable(host, fill)
  await shot('room-desktop')
  await host.tap(fill)
  const count = n => host.locator('#modal[open]').filter({
    hasText:new RegExp(n + '\\s*[名个位]?\\s*(电脑|机器人)'),
  }).waitFor()
  await count(2)
  await host.setViewportSize({width:844, height:390})
  await open(invite, 390, 844)
  await count(1)
  await reachable(host, confirm)
  await shot('confirm-landscape')
  await host.tap(confirm)
  console.log('✓ 房主专属、横屏取消、桌面补齐，第三位好友加入后按实时空位确认')

  const bot = await play(code, 1)
  await host.tap(wait)
  await ready(1)
  assert.ok(states.slice(0,3).every(s => s.waitFriends))
  await host.tap(again)
  await ready(0)
  assert.ok(states.slice(0,3).every(s => !s.waitFriends))
  await guest.tap(again)
  await ready(1)
  await pages[2].tap(again)
  await ready(2)
  await shot('ready-landscape')
  await host.tap(again)
  await host.setViewportSize({width:568, height:320})
  assert.equal(await play(code, 2), bot)
  await shot('result-compact')
  console.log('✓ 两局结算按三名真人统计，取消等朋友并保留原座位和电脑续局')

  await host.tap(wait)
  await ready(1)
  await shot('wait-compact')
  await guest.tap(again)
  await ready(2)
  await pages[2].tap(again)
  await trio(async page => {
    await page.waitForSelector('#digits')
    assert.equal(await page.locator('#digits').innerText(), code)
    assert.equal(await page.locator('.invite').inputValue(), invite)
  })
  await open(invite, 844, 390)
  await Promise.all(pages.map(async (page, i) => {
    await page.waitForSelector('[data-do="exchange"]')
    const s = states[i]
    assert.deepEqual([s.code,s.round,s.seat], [code,3,i])
    assert.deepEqual(s.players.map(p => p.name), names)
    assert.ok(s.players.every(p => !p.bot))
  }))
  assert.deepEqual(errors, [])
  console.log('✓ 全员准备后回原房号，第四位朋友用原链接加入，四人自动开第三局')
} finally {
  await browser?.close()
  server.close()
}
