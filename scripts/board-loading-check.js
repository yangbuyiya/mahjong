// node scripts/board-loading-check.js
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { createGame } from '../server/game.js'

const server = createServer({ timings: { bot: 60000, exchange: 60000 } })
const errors = []
let browser

async function play(page) {
  await page.click('[data-do=practice]')
  await page.waitForSelector('#hand .tile:enabled')
}

async function leave(page) {
  await page.click('[data-do=exit]')
  await page.click('#modal [data-do=leave]')
  await page.waitForSelector('body[data-screen=lobby]')
}

async function checkTable(page, renderer) {
  const canvas = page.locator(`#board[data-renderer=${renderer}] canvas`)
  await canvas.waitFor()
  const width = await canvas.evaluate(el => el.width)
  assert.ok(width > 300)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(w => document.querySelector('#board canvas').width !== w, width)
  const clears = await page.evaluate(() => window.clears)
  if (renderer === 'webgl') assert.ok(clears >= 2)
  else assert.ok(await canvas.evaluate(el => !!el.getContext('2d')))

  // Same step, different controls. The timer and the rendered tiles should survive.
  await page.evaluate(() => {
    window.clock = document.querySelector('#timer')
    window.seconds = [clock.textContent]
    new MutationObserver(() => seconds.push(clock.textContent)).observe(clock, { childList: true })
  })
  await page.click('[data-do=trustee]')
  await page.waitForSelector('[data-do=takeover]')
  assert.equal(await page.locator('#hand .tile:enabled').count(), 0)
  await page.click('[data-do=takeover]')
  await page.waitForSelector('#hand .tile:enabled')
  assert.equal(await page.evaluate(() => clock.isConnected), true)
  await page.waitForFunction(() => seconds.length >= 3)
  const seconds = await page.evaluate(() => window.seconds.map(Number))
  assert.ok(seconds.every((t, i) => !i || t < seconds[i-1]), '重复写入倒计时')
  assert.equal(await page.evaluate(() => window.clears), clears, '托管切换不应重绘 3D 牌桌')
  await leave(page)
}

async function check(url, fail, reenter) {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  const gate = Promise.withResolvers()
  await page.route('**/vendor/three.module.js', async route => {
    await gate.promise
    if (fail) await route.abort()
    else await route.continue()
  })
  await page.addInitScript(() => localStorage.setItem('voice', 'off'))
  try {
    await page.goto(url)
    await page.waitForSelector('#net.online')
    assert.equal(await page.evaluate(() =>
      performance.getEntriesByType('resource').some(r => r.name.includes('/vendor/'))), false)
    await Promise.all([
      page.waitForRequest('**/vendor/three.module.js'),
      page.waitForRequest('**/vendor/RoundedBoxGeometry.js'),
      play(page),
    ])
    await leave(page)
    if (reenter) await play(page)

    await page.evaluate(() => {
      window.mounts = 0
      window.clears = 0
      const clear = WebGL2RenderingContext.prototype.clear
      WebGL2RenderingContext.prototype.clear = function(mask) {
        window.clears++
        return clear.call(this, mask)
      }
      new MutationObserver(changes => {
        for (const change of changes) window.mounts += change.addedNodes.length
      }).observe(document.querySelector('#board'), { childList: true })
    })
    gate.resolve()
    // Wait on the same module promises instead of guessing when the network will settle.
    await page.evaluate(async () => {
      await Promise.allSettled([import('/vendor/three.module.js'), import('/vendor/RoundedBoxGeometry.js')])
      await new Promise(requestAnimationFrame)
    })
    assert.equal(await page.evaluate(() => window.mounts), reenter ? 1 : 0, '旧牌桌不应挂载画布')
    if (reenter) await checkTable(page, fail ? 'canvas' : 'webgl')
    assert.equal(await page.locator('#board[data-renderer], #board canvas').count(), 0)
    console.log('✓ 延迟加载' + (fail ? '失败' : '成功') + '，' + (reenter ? '换桌仅挂载一次且可操作' : '离桌后无残留'))
  } finally {
    gate.resolve()
    await page.close()
  }
}

// Give the dealer a real opening win so the server controls the display window.
function openingWin() {
  const g = createGame('hongzhong')
  g.players[0].hand = [0,1,2,3,4,5,6,7,8,9,10,11,12,12]
  g.wall = Array.from({length:112}, (_,i) => i % 28)
  for (const t of g.players[0].hand) g.wall.splice(g.wall.indexOf(t), 1)
  for (const p of g.players.slice(1)) p.hand = g.wall.splice(0,13)
  return g
}

async function checkWin(url, mode) {
  const page = await browser.newPage({ viewport:{width:568,height:320}, isMobile:true, hasTouch:true,
    reducedMotion:mode==='reduced'?'reduce':'no-preference' })
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  const gate = Promise.withResolvers()
  const files = []
  const delayed = mode === 'late' || mode === 'swap'
  page.on('request', req => {
    const file = new URL(req.url()).pathname
    if (file.startsWith('/win/effects/')) files.push(file)
  })
  if (mode === 'canvas') await page.route('**/vendor/three.module.js', route => route.abort())
  await page.route('**/win/effects/index.js', async route => {
    if (delayed) await gate.promise
    if (mode === 'failed') await route.abort()
    else await route.continue()
  })
  await page.addInitScript(mode => {
    localStorage.variant = 'hongzhong'
    localStorage.voice = 'off'
    if (mode === 'simple') localStorage.winDisplay = 'simple'
  }, mode)
  try {
    await page.goto(url)
    await page.waitForSelector('#net.online')
    if (delayed) await Promise.all([page.waitForRequest('**/win/effects/index.js'), play(page)])
    else await play(page)
    const renderer = mode === 'canvas' ? 'canvas' : 'webgl'
    await page.waitForSelector('#board[data-renderer=' + renderer + '] canvas')
    if (!delayed) await page.waitForLoadState('networkidle')
    await page.click('[data-do=hu]')
    const panel = page.locator('#table[data-win=zimo] #win-panel')
    await panel.waitFor()
    assert.equal(await panel.locator('.win-title').innerText(), '起手自摸')
    assert.equal(await panel.locator('.win-scores b').count(), 4)
    assert.equal(await page.locator('.win-seat').count(), 1)
    assert.equal(await page.locator('#win-panel.animated, #results .rank, #timer').count(), 0)
    assert.deepEqual(files, delayed || mode === 'failed' ? ['/win/effects/index.js'] : [])
    if (mode === 'swap') {
      await leave(page)
      await play(page)
      await page.waitForSelector('#board[data-renderer=webgl] canvas')
    }
    if (delayed) {
      gate.resolve()
      await page.evaluate(() => import('/win/effects/index.js').then(() => {}))
      assert.equal(await page.locator('#win-panel.animated').count(), 0, '迟到的模块不应补播')
    }
    if (mode !== 'swap') await page.waitForSelector('#results .rank')
    else assert.ok(await page.isVisible('[data-do=hu]'))
    assert.equal(await page.locator('#win-panel:visible, #win-panel *, .win-seat, #table[data-win]').count(), 0)
    assert.equal(await page.locator('#board canvas').count(), 1)
    console.log('✓ 胡牌特效 ' + mode + '，静态信息和高亮可见，结束后无残留')
  } finally {
    gate.resolve()
    await page.close()
  }
}

const enter = Rooms.prototype.enter
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--no-proxy-server'] })
  const url = 'http://127.0.0.1:' + server.address().port
  for (const fail of [true, false]) {
    for (const reenter of [false, true]) await check(url, fail, reenter)
  }
  Rooms.prototype.enter = function(room,players) {
    room.game = openingWin()
    enter.call(this,room,players)
  }
  for (const mode of ['canvas','simple','reduced','failed','late','swap']) await checkWin(url, mode)
  assert.deepEqual(errors, [])
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
