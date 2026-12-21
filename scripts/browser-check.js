// npm run test:browser [-- --screenshots]
// Each tab has its own storage, and all game actions go through the public UI.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const capture = process.argv.includes('--screenshots')
const errors = []
const portrait = { width: 390, height: 844 }
const landscape = { width: 844, height: 390 }
const names = ['青竹', '松风', '远山', '白云']
const action = name => `button[data-do="${name}"]`
const visible = (page, selector) => page.locator(selector).first().waitFor()
const hand = page => page.locator('#hand .tile').evaluateAll(elements => elements.map(el => el.dataset.tile))
const screen = (page, name) => visible(page, `body[data-screen="${name}"]`)
const all = fn => Promise.all(pages.map(fn))

async function snapshot(page, name) {
  if (capture) await page.screenshot({ path: `.tmp/browser/${name}.png`, animations: 'disabled' })
}

async function press(page, selector) {
  const button = page.locator(selector).first()
  if (page === phone) await button.tap()
  else await button.click()
}

async function leave(page) {
  await press(page, action('exit'))
  await press(page, '#modal ' + action('leave'))
  await screen(page, 'lobby')
}

async function open(page, url) {
  await page.goto(url)
  await screen(page, 'lobby')
  await page.locator('#net.online').waitFor({ state: 'attached' })
}

async function checkLayout(page, selector) {
  // Check actual hit targets rather than relying on the CSS display value.
  const blocked = await page.locator(selector).evaluateAll(elements => elements.filter(el => {
    const r = el.getBoundingClientRect()
    const atCenter = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)
    return !r.width || !r.height || r.left < 0 || r.top < 0 ||
      r.right > innerWidth || r.bottom > innerHeight || !el.contains(atCenter)
  }).map(el => el.getAttribute('aria-label') || el.textContent))
  assert.deepEqual(blocked, [], '操作被遮挡或超出屏幕')
}

async function friends(url) {
  await open(phone, url)
  await snapshot(phone, 'sichuan-portrait')
  await phone.setViewportSize(landscape)
  await checkLayout(phone, '#lobby .choices button')
  await snapshot(phone, 'sichuan-landscape')
  await press(phone, action('create'))
  await screen(phone, 'room')
  const code = await phone.locator('#digits').innerText()
  assert.match(code, /^\d{6}$/)
  const invite = new URL(await phone.locator('.invite').inputValue())
  assert.equal(invite.searchParams.get('room'), code)
  assert.ok(!invite.searchParams.has('token'))
  await checkLayout(phone, '#waiting button')
  await snapshot(phone, 'private-room')
  const guest = pages[1]
  await open(guest, invite.href)
  assert.equal(await guest.locator('#code').inputValue(), code)
  await press(guest, 'form[data-action="join"] button')
  await screen(guest, 'room')
  for (const page of pages.slice(2)) {
    await open(page, url)
    await press(page, action('join'))
    await page.fill('#code', code)
    await press(page, 'form[data-action="join"] button')
    await screen(page, page === pages[2] ? 'room' : 'game')
  }
  await all(async (page, i) => {
    await visible(page, action('exchange'))
    assert.equal((await hand(page)).length, i === 0 ? 14 : 13)
    assert.match(await page.locator('#match-info').innerText(), new RegExp(code))
    assert.equal(await page.locator('#seats .seat').count(), 4)
  })
  await visible(phone, '#board[data-renderer="webgl"] canvas')
  await snapshot(guest, 'private-table')
  await phone.setViewportSize(portrait)
  await checkLayout(phone, '#hand button, #controls button')
  await snapshot(phone, 'table-portrait')
  const before = await hand(phone)
  await phone.reload()
  await visible(phone, action('exchange'))
  assert.deepEqual(await hand(phone), before, '刷新后手牌改变')
  assert.match(await phone.locator('.pos0 .wind').innerText(), /东/)
  await press(phone, action('hint'))
  const picked = await phone.locator('.tile.up').evaluateAll(tiles => tiles.map(tile => tile.dataset.index))
  assert.equal(picked.length, 3)
  for (const size of [{width: 568, height: 320}, {width: 667, height: 375}, landscape]) {
    await phone.setViewportSize(size)
    await checkLayout(phone, '#hand button, #controls button')
    const rows = await phone.locator('#hand button').evaluateAll(tiles => new Set(tiles.map(t => t.offsetTop)).size)
    assert.equal(rows, 1, '手机横屏未展示单行手牌')
    const selected = await phone.locator('.tile.up').evaluateAll(tiles => tiles.map(tile => tile.dataset.index))
    assert.deepEqual(selected, picked, '旋转时丢失已选手牌')
  }
  await snapshot(phone, 'table-landscape')
  await all(async page => {
    if (page !== phone) await press(page, action('hint'))
    await press(page, action('exchange'))
  })
  await all(page => press(page, action('lack')))
  await all(page => visible(page, '#seats .pos0 .person i'))
  await discard(phone)
  await all(async page => {
    await press(page, action('log'))
    await visible(page, '#modal article p:has-text("东家打出")')
    await press(page, action('close'))
  })
  await all(leave)
  console.log('✓ 四端好友房、链接与房号、WebGL、刷新、横竖屏切换、换牌、定缺、出牌与离桌', invite.origin)
}

async function discard(page) {
  await press(page, '#hand .tile:enabled')
  await press(page, action('discard'))
  await page.waitForFunction(() => document.querySelectorAll('#hand .tile').length === 13)
}

async function match() {
  await all(async (page, i) => {
    await press(page, action('name'))
    await page.fill('#nickname', names[i])
    await press(page, 'form[data-action="name"] button')
    await page.locator('#name').filter({hasText: names[i]}).waitFor()
  })
  await press(phone, action('match'))
  await screen(phone, 'queue')
  await press(phone, action('cancel'))
  await screen(phone, 'lobby')
  for (const page of pages.slice(0,3)) {
    await press(page, action('match'))
    await screen(page, 'queue')
  }
  await visible(phone, '#waiting p:has-text("3 / 4")')
  await snapshot(phone, 'match-queue')
  await press(pages[3], action('match'))
  await all(async page => {
    await visible(page, action('exchange'))
    assert.deepEqual((await page.locator('.person strong').allTextContents()).sort(), [...names].sort())
    assert.doesNotMatch(await page.locator('#seats').innerText(), /电脑/)
  })
  await all(leave)
  console.log('✓ 修改昵称、取消匹配、四个真人会话自动成桌')
}

async function practice() {
  await press(phone, action('practice'))
  await visible(phone, action('exchange'))
  assert.equal(await phone.locator('.person').filter({hasText:'电脑'}).count(),3)
  await press(phone, action('hint'))
  await press(phone, action('exchange'))
  await press(phone, action('lack'))
  await discard(phone)
  await leave(phone)
  console.log('✓ 横屏触控人机练习')
}

async function selectVariant(page, variant) {
  await press(page, action('variants'))
  await press(page, `dialog button[data-variant="${variant}"]`)
  await visible(page, `body[data-screen="lobby"][data-variant="${variant}"]`)
  await page.locator('h1 img').evaluate(img => img.decode())
}

async function hunan() {
  const original = await phone.locator('.landscape').evaluate(el => getComputedStyle(el).backgroundImage)
  await press(phone, action('music'))
  await visible(phone, action('music') + '[aria-pressed="true"]')
  for (const [variant, left] of [['changsha', 55], ['hongzhong', 59]]) {
    await selectVariant(phone, variant)
    if (variant === 'changsha') {
      await phone.reload()
      await visible(phone, 'body[data-screen="lobby"][data-variant="changsha"]')
      await visible(phone, action('music') + '[aria-pressed="true"]')
    }
    assert.equal(await phone.locator('h1 img').getAttribute('alt'), '湖南麻将')
    const background = await phone.locator('.landscape').evaluate(el => getComputedStyle(el).backgroundImage)
    assert.notEqual(background, original, '湖南大厅没有切换背景')
    await press(phone, action('rules'))
    await visible(phone, `#modal article h3:has-text("${left === 55 ? 108 : 112} 张")`)
    await press(phone, '#modal ' + action('close'))
    await checkLayout(phone, '#lobby .choices button')
    await snapshot(phone, variant + '-lobby')
    await press(phone, action('practice'))
    await visible(phone, '#hand .tile:enabled')
    await visible(phone, '#board[data-renderer="webgl"] canvas')
    assert.equal((await hand(phone)).length, 14)
    assert.equal(await phone.locator(action('exchange')).count(), 0)
    assert.match(await phone.locator('#center').innerText(), new RegExp(left + '\\s*张'))
    await checkLayout(phone, '#hand button, #controls button')
    await snapshot(phone, variant + '-table')
    await discard(phone)
    await leave(phone)
  }
  await press(phone, action('music'))
  await visible(phone, action('music') + '[aria-pressed="false"]')
  // The guest still has the Sichuan lobby selected. The room owns the ruleset.
  const guest = pages[1]
  await selectVariant(phone, 'changsha')
  await press(phone, action('create'))
  await screen(phone, 'room')
  const invite = await phone.locator('.invite').inputValue()
  await open(guest, invite)
  await press(guest, 'form[data-action="join"] button')
  await visible(guest, 'body[data-screen="room"][data-variant="changsha"]')
  assert.equal(await guest.locator('#waiting ' + action('roomVariants')).count(), 0)
  await press(phone, '#waiting ' + action('roomVariants'))
  await press(phone, '#modal button[data-variant="hongzhong"]')
  await visible(guest, 'body[data-screen="room"][data-variant="hongzhong"]')
  await visible(phone, 'body[data-screen="room"][data-variant="hongzhong"]')
  await visible(phone, '#waiting h2:has-text("红中麻将")')
  for (const player of [guest, phone]) {
    await press(player, '#waiting ' + action('leave'))
    await screen(player, 'lobby')
  }
  await selectVariant(phone, 'sichuan')
  console.log('✓ 湖南主题、长沙与红中两种开局、触摸出牌、跨地区邀请跟随房主、等待页房主切换玩法')
}

async function privateSettle() {
  // The fast timings auto-play every seat, so an all-human private table still settles.
  const fast = createServer({ timings: { exchange:1200, lack:500, bot:80, turn:80, claim:80 } })
  try {
    fast.listen(0, '127.0.0.1')
    await once(fast, 'listening')
    await open(phone, 'http://127.0.0.1:' + fast.address().port)
    await press(phone, action('create'))
    await screen(phone, 'room')
    const invite = await phone.locator('.invite').inputValue()
    for (const page of pages.slice(1)) {
      await open(page, invite)
      await press(page, 'form[data-action="join"] button')
      await screen(page, page === pages[3] ? 'game' : 'room')
    }
    await all(page => page.locator('#results h2:has-text("第 1 局结算")').waitFor({ timeout: 30000 }))
    assert.equal(await pages[1].locator('#results ' + action('roomVariants')).count(), 0)
    await checkLayout(phone, '#results button')
    await press(phone, '#results ' + action('roomVariants'))
    await press(phone, '#modal button[data-variant="changsha"]')
    await all(page => visible(page, 'body[data-screen="game"][data-variant="changsha"]'))
    await all(page => visible(page, '#results p:has-text("长沙麻将")'))
    await all(page => press(page, '#results ' + action('again')))
    await all(page => page.locator('#results h2:has-text("第 2 局结算")').waitFor({ timeout: 30000 }))
    await all(page => visible(page, '#results p:has-text("长沙麻将")'))
    // 结算面板显示时顶栏隐藏，离桌走面板内的返回大厅。
    await all(page => press(page, '#results ' + action('leave')))
    await all(page => screen(page, 'lobby'))
    console.log('✓ 结算页房主切换玩法、全桌主题与文案同步、下一局保留新玩法')
  } finally {
    fast.close()
  }
}

async function settlement() {
  // Short time limits exercise the real unattended path without waiting minutes.
  const fast = createServer({ timings: { exchange:1200, lack:500, bot:80, turn:80, claim:80 } })
  try {
    fast.listen(0, '127.0.0.1')
    await once(fast, 'listening')
    await open(phone, 'http://127.0.0.1:' + fast.address().port)
    await press(phone, action('practice'))
    await visible(phone, action('exchange'))
    await phone.locator('#results .rank').first().waitFor({ timeout: 30000 })
    const points = (await phone.locator('#results .rank b').allTextContents()).map(Number)
    assert.equal(points.length, 4)
    assert.equal(points.reduce((total, n) => total + n, 0), 0)
    await checkLayout(phone, '#results button')
    await snapshot(phone, 'settlement')
    await press(phone, action('again'))
    await visible(phone, action('exchange'))
    assert.equal(await phone.locator('#results .rank').count(), 0)
    await leave(phone)
    console.log('✓ 整局超时代打、四家零和结算、横屏再练一局')
  } finally {
    fast.close()
  }
}

const server = createServer({ timings: { bot: 500 } })
const pages = []
let browser, phone
try {
  server.listen(0, '0.0.0.0')
  await once(server, 'listening')
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-swiftshader', '--no-proxy-server'],
  })
  for (let i=0; i<4; i++) {
    const page = await browser.newPage(i === 0
      ? { viewport: portrait, isMobile: true, hasTouch: true }
      : { viewport: {width: 1366, height: 768} })
    page.setDefaultTimeout(12000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('response', res => { if (res.status() >= 400) errors.push(res.status() + ' ' + res.url()) })
    pages.push(page)
  }
  phone = pages[0]
  await friends('http://127.0.0.1:' + server.address().port)
  await match()
  await practice()
  await hunan()
  await settlement()
  await privateSettle()
  assert.deepEqual(errors, [], '出现脚本或 HTTP 错误')
} finally {
  await browser?.close()
  server.close()
}
