// node scripts/skin-check.js [--screenshots]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const server = createServer({ timings: { exchange: 90000, lack: 90000 } })
const errors = []
let browser
const tap = (page, action) => page.tap('[data-do=' + action + ']')
const choice = skin => '[data-skin-choice=' + skin + ']'
const current = page => page.evaluate(() => document.body.dataset.skin || 'classic')
const hand = page => page.locator('#hand button').evaluateAll(tiles =>
  tiles.map(t => [t.dataset.tile, t.getAttribute('aria-pressed')]))

async function open({canvas = false, mobile = true} = {}) {
  const page = await browser.newPage({ isMobile: mobile, hasTouch: true, viewport: {width: 844, height: 390} })
  page.setDefaultTimeout(12000)
  const files = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/spring/')) files.push(path.slice('/spring/'.length))
  })
  page.on('pageerror', e => errors.push(e.message))
  if (canvas) await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type.includes('webgl') ? null : get.call(this, type, ...args)
    }
  })
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.waitForSelector('#net.online', {state:'attached'})
  return {page, files}
}

async function settings(page) {
  await tap(page, 'settings')
  await page.tap('[data-settings-tab=skin]')
  assert.equal(await page.getAttribute(choice(await current(page)), 'aria-pressed'), 'true')
}

async function select(page, skin) {
  await page.tap(choice(skin))
  await page.waitForFunction(id => (document.body.dataset.skin || 'classic') === id && localStorage.skin === id, skin)
  await page.waitForSelector(choice(skin) + '[aria-pressed=true]')
}

// Region and table navigation can precede decoding, even after being on spring.
async function changeScene(page, selector) {
  await page.evaluate(() => {
    window.sceneReady = false
    document.addEventListener('skinchange', () => { window.sceneReady = true }, {once:true})
  })
  await page.tap(selector)
  await page.waitForFunction(() => window.sceneReady)
  assert.equal(await current(page), 'spring')
}

async function layout(page, selector, name) {
  await page.waitForSelector('#notice.show', {state:'hidden'})
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(document.getElementById('modal').getAnimations().map(a => a.finished))
    await new Promise(requestAnimationFrame)
  })
  const blocked = await page.locator(selector).evaluateAll(controls => controls.filter(el => {
    const r = el.getBoundingClientRect()
    return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight ||
      !el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
  }).map(el => el.dataset.do || el.outerHTML.slice(0, 60)))
  assert.deepEqual(blocked, [], '控件超出屏幕或被遮挡 ' + name)
  if (process.argv.includes('--screenshots')) {
    await page.screenshot({ path: '.tmp/skin/' + name + '.png', animations: 'disabled' })
  }
}

function onlyLobby(files, region) {
  assert.ok(files.includes(region + '.webp'), '未请求当前地区 ' + files.join(', '))
  const other = region === 'sichuan' ? 'hunan' : 'sichuan'
  assert.deepEqual(files.filter(f => f.startsWith(other) || /^(table|tiles|detail)\./.test(f)), [])
}

async function lobby() {
  const {page, files} = await open()
  await tap(page, 'settings')
  await page.tap('[data-voice=male]')
  await page.tap('[data-track=folk]')
  await page.tap('[data-settings-tab=skin]')
  await page.setViewportSize({width:568,height:320})
  await layout(page, '#modal button:visible', 'settings')
  assert.equal(await page.getAttribute(choice('classic'), 'aria-pressed'), 'true')
  assert.deepEqual(files, [], '经典大厅与设置不应加载新春资源')
  await select(page, 'spring')
  await tap(page, 'close')
  const controls = '#lobby button, [data-do=settings], [data-do=name]'
  for (const [width,height] of [[568,320],[844,390],[1844,853]]) {
    await page.setViewportSize({width,height})
    await layout(page, controls, 'sichuan-' + width)
  }
  onlyLobby(files, 'sichuan')
  for (const [id,label] of [['changsha','长沙麻将'],['hongzhong','红中麻将']]) {
    await tap(page, 'variants')
    const button = '.variant[data-variant=' + id + ']'
    if (id === 'changsha') await changeScene(page, button)
    else await page.tap(button)
    await page.locator('.subtitle span', {hasText:label}).waitFor()
    await layout(page, controls, id)
  }
  assert.ok(files.includes('hunan.webp'))
  files.length = 0
  await page.reload()
  await page.waitForSelector('body[data-skin=spring][data-variant=hongzhong] #net.online', {state:'attached'})
  await settings(page)
  onlyLobby(files, 'hunan')
  assert.equal(await page.getAttribute('[data-voice=male]', 'aria-pressed'), 'true')
  assert.equal(await page.getAttribute('[data-track=folk]', 'aria-pressed'), 'true')
  await page.tap('[data-skin-detail]')
  await page.waitForSelector('img[src*="detail.webp"]')
  await page.locator('img[src*="detail.webp"]').evaluate(img => img.decode())
  assert.ok(files.includes('detail.webp'))
  await page.tap('#skin-detail button')
  await page.waitForSelector('#skin-detail', {state:'hidden'})
  await page.close()
  console.log('✓ 经典设置零新春资源，两地三玩法、刷新与声音偏好、按需查看细节、横屏和桌面可点击')
}

async function friends() {
  const {page, files} = await open()
  const guest = await open({canvas:true,mobile:false})
  await settings(page)
  await select(page, 'spring')
  await tap(page, 'close')
  await tap(page, 'create')
  await tap(guest.page, 'join')
  await guest.page.fill('#code', await page.innerText('#digits'))
  await guest.page.tap('form[data-action=join] button')
  await tap(page, 'fillBots')
  onlyLobby(files, 'sichuan')
  await changeScene(page, 'form[data-action=fillBots] .jade')
  await page.waitForSelector('#board[data-renderer=webgl] canvas')
  await guest.page.waitForSelector('#board[data-renderer=canvas] canvas')
  await page.waitForSelector('body[data-skin=spring] #hand .tile')
  assert.ok(files.includes('table.webp'))
  assert.equal(await current(guest.page), 'classic')
  assert.deepEqual(guest.files, [], '同桌经典玩家不应加载房主的新春资源')
  const controls = '#controls button, #hand button, #seats button, [data-do=settings], [data-do=trustee]'
  for (const [player,renderer] of [[page,'webgl'],[guest.page,'canvas']]) {
    await tap(player, 'hint')
    const picked = await hand(player)
    assert.equal(picked.filter(([, up]) => up === 'true').length, 3)
    assert.match(await player.innerText('[data-do=exchange]'), /3\/3/)
    const timer = await player.locator('#timer').elementHandle()
    const face = () => player.locator('#hand img').first().getAttribute('src')
    await settings(player)
    if (player === page) await select(player, 'classic')
    else {
      // The browser caches a rejected dynamic import for the rest of this page.
      await player.route('**/spring/tiles.js', route => route.abort(), {times:1})
      await player.tap(choice('spring'))
      await player.waitForSelector('#notice.show')
      assert.equal(await current(player), 'classic')
      assert.deepEqual(await hand(player), picked, '加载失败不得丢失选牌')
    }
    const classic = await face()
    await select(player, 'spring')
    assert.ok(await face() !== classic, '局中切换后仍在使用经典牌面')
    await tap(player, 'close')
    await player.waitForSelector('#board[data-renderer=' + renderer + '] canvas')
    assert.equal(await player.locator('#board canvas').count(), 1)
    assert.deepEqual(await hand(player), picked, '局中切换不得丢失选牌')
    assert.ok(await player.evaluate(() =>
      document.querySelector('.tile.up').getBoundingClientRect().top <
      document.querySelector('.tile:not(.up)').getBoundingClientRect().top), '选中的手牌未抬起')
    assert.ok(await timer.evaluate(el => el.isConnected), '局中切换不得重置倒计时')
    for (const [width,height] of [[568,320],[844,390],[1832,859]]) {
      await player.setViewportSize({width,height})
      await layout(player, controls, renderer + '-' + width)
    }
    await tap(player, 'exchange')
  }
  await page.waitForSelector('[data-do=lack]')
  assert.ok(guest.files.includes('table.webp'))
  assert.deepEqual(guest.files.filter(f => /^(sichuan|hunan)/.test(f)), [], '首次在局中启用时不应预取大厅原画')
  assert.ok(![...files,...guest.files].includes('detail.webp'))
  const exchanged = await hand(page)
  files.length = 0
  await page.reload()
  await page.waitForSelector('body[data-skin=spring] #board[data-renderer=webgl] canvas')
  assert.deepEqual(await hand(page), exchanged, '重连后牌局改变')
  assert.deepEqual(files.filter(f => /^(sichuan|hunan|lobby|detail)/.test(f)), [], '局中刷新不应加载大厅或特写')
  await Promise.all([page.close(), guest.page.close()])
  console.log('✓ 同桌独立外观、候场与入局按需加载、WebGL 和 Canvas 局中换肤、选牌及计时保留、提交换三张')
}

async function recovery() {
  const {page} = await open()
  const file = '**/spring/sichuan.webp'
  await settings(page)
  const gate = Promise.withResolvers()
  await page.route(file, async route => {
    await gate.promise
    await route.continue()
  }, {times:1})
  try {
    const [request] = await Promise.all([page.waitForRequest(file), page.tap(choice('spring'))])
    await page.tap(choice('classic'))
    gate.resolve()
    const response = await request.response()
    await response?.finished()
    await page.waitForLoadState('networkidle')
    assert.equal(await current(page), 'classic', '迟到的加载覆盖了最新选择')
  } finally {
    gate.resolve()
  }
  await page.close()

  const retry = await open()
  await retry.page.route(file, route => route.abort(), {times:1})
  await settings(retry.page)
  await retry.page.tap(choice('spring'))
  await retry.page.waitForSelector('#notice.show')
  assert.equal(await current(retry.page), 'classic')
  await select(retry.page, 'spring')
  await select(retry.page, 'classic')
  retry.files.length = 0
  await retry.page.reload()
  await retry.page.waitForSelector('#net.online')
  assert.equal(await current(retry.page), 'classic')
  assert.deepEqual(retry.files, [], '恢复经典后刷新不得加载新春资源')
  await retry.page.close()
  console.log('✓ 加载途中切回经典，图片失败后可重试，恢复经典后刷新生效')
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({channel:'chrome', args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  await lobby()
  await friends()
  await recovery()
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  server.close()
}
