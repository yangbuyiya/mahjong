// node scripts/board-loading-check.js
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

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

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--no-proxy-server'] })
  for (const fail of [true, false]) {
    for (const reenter of [false, true]) await check('http://127.0.0.1:' + server.address().port, fail, reenter)
  }
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  server.close()
}
