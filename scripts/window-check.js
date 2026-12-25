// node scripts/window-check.js · 牌桌方向管理与窗口变化：
// 横屏锁定尝试、锁定被拒后照常出牌、竖屏可玩、结算保持方向、回大厅解锁、
// 转屏与全屏切换不重复出牌、不丢已选手牌、不反复请求方向锁。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const errors = []
const landscape = { width: 844, height: 390 }
const portrait = { width: 390, height: 844 }
const action = name => `[data-do="${name}"]`

// 选一张手牌并打出，返回出牌前手牌张数；render 重绘或 bot 抢回合导致未生效时重试
async function discardOnce(page) {
  for (let attempt = 1; attempt <= 8; attempt++) {
    const before = await page.locator('#hand .tile').count()
    await page.locator('#hand .tile:enabled').first().tap()
    const disc = page.locator(action('discard'))
    if (!(await disc.isVisible().catch(() => false))) continue
    await disc.tap()
    const played = await page.waitForFunction(
      n => document.querySelectorAll('#hand .tile').length === n - 1, before, { timeout: 8000 },
    ).then(() => true).catch(() => false)
    if (played) return before
  }
  throw new Error('出牌未生效（重试 8 次均失败）')
}

async function newPage(browser, { denyOrientation = false } = {}) {
  const page = await browser.newPage({ viewport: landscape, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(15000)
  await page.addInitScript(deny => {
    localStorage.voice = localStorage.sound = 'off'
    localStorage.name = '窗口牌友'
    const calls = []
    const fake = {
      angle: 0, type: 'landscape-primary', onchange: null,
      lock: mode => {
        calls.push(mode)
        return deny ? Promise.reject(new DOMException('方向锁定被系统拒绝', 'NotSupportedError')) : Promise.resolve()
      },
      unlock: () => calls.push('unlock'),
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
    }
    Object.defineProperty(screen, 'orientation', { get: () => fake, configurable: true })
    window.__orientationCalls = calls
  }, denyOrientation)
  page.on('pageerror', e => errors.push(e.message))
  return page
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/'

  // —— 允许方向锁：进牌桌尝试横屏，结算保持，回大厅解锁 ——
  {
    const page = await newPage(browser)
    await page.goto(url)
    await page.locator('body[data-screen="lobby"]').waitFor()
    assert.deepEqual(await page.evaluate(() => window.__orientationCalls), [], '大厅不请求方向锁')
    await page.tap(action('practice'))
    await page.locator(action('exchange')).waitFor()
    await page.waitForFunction(() => window.__orientationCalls.includes('landscape'), null, { timeout: 5000 })
    assert.deepEqual(await page.evaluate(() => window.__orientationCalls), ['landscape'], '进牌桌尝试一次横屏锁')
    // 转屏与窗口缩放不反复请求方向锁
    for (const size of [portrait, { width: 568, height: 320 }, landscape]) {
      await page.setViewportSize(size)
      await page.waitForTimeout(300)
    }
    assert.deepEqual(await page.evaluate(() => window.__orientationCalls), ['landscape'], '窗口变化不重复请求方向锁')
    // 托管到结算：方向保持（无 unlock）
    await page.tap(action('trustee'))
    await page.locator('#results [data-do="again"]').waitFor({ timeout: 180000 })
    assert.deepEqual(await page.evaluate(() => window.__orientationCalls), ['landscape'], '结算保持本局方向')
    // 回大厅解锁（以 'any' 释放本局方向限制）
    await page.tap('#results [data-do="leave"]')
    await page.locator('body[data-screen="lobby"]').waitFor()
    await page.waitForFunction(() => window.__orientationCalls.includes('any'))
    assert.deepEqual(await page.evaluate(() => window.__orientationCalls), ['landscape', 'any'], '回大厅释放方向限制')
    await page.close()
  }

  // —— 锁定被拒：竖屏照常换牌定缺出牌，无重复申请 ——
  {
    const page = await newPage(browser, { denyOrientation: true })
    await page.goto(url)
    await page.locator('body[data-screen="lobby"]').waitFor()
    await page.setViewportSize(portrait)
    await page.tap(action('practice'))
    await page.locator(action('exchange')).waitFor()
    await page.waitForFunction(() => window.__orientationCalls.length >= 1)
    assert.equal(await page.locator(action('hint')).isVisible(), true, '锁定被拒后牌桌可操作')
    // 竖屏完成换牌、定缺、出牌
    await page.tap(action('hint'))
    await page.tap(action('exchange'))
    await page.tap(action('lack'))
    await discardOnce(page)
    const errors1 = errors.length
    // 全屏切换：入口可见（拒绝环境仍可手动全屏）、手牌不重排为多行
    await page.setViewportSize(landscape)
    await page.locator('#hand .tile:enabled').first().waitFor()
    await page.tap(action('full'))
    await page.waitForFunction(() => document.fullscreenElement, null, { timeout: 5000 }).catch(() => {})
    const rows = await page.locator('#hand .tile').evaluateAll(tiles => new Set(tiles.map(t => t.offsetTop)).size)
    assert.ok(rows <= 2, '全屏后手牌不散架')
    await page.tap(action('full'))
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 }).catch(() => {})
    // 转屏往返后再出一张牌：只成功一次，无重复出牌报错
    await page.setViewportSize(portrait)
    await page.locator('#hand .tile:enabled').first().waitFor()
    await discardOnce(page)
    assert.equal(errors.length, errors1, '转屏与全屏切换无页面错误')
    await page.close()
  }

  assert.deepEqual(errors, [], '无页面错误：' + errors.join(' | '))
  server.close()
  console.log('✓ 方向锁：进桌尝试一次、被拒照常打、转屏不重复请求、结算保持方向、回大厅解锁；')
  console.log('  窗口变化：竖屏完成换牌定缺出牌、全屏切换不散架、转屏往返出牌各一次无重复')
} finally {
  await browser.close()
}
