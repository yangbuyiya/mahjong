// node scripts/interaction-check.js [--screenshots] · 临时端口，四个隔离的 Chrome 会话
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { female, male, quick } from '../public/voice-clips.js'

const capture = process.argv.includes('--screenshots')
const portrait = { width: 390, height: 844 }
const landscape = { width: 844, height: 390 }
const pages = [], frames = [], errors = []
const all = fn => Promise.all(pages.map(fn))
const button = name => '[data-do="' + name + '"]'
const own = 'button.seat.pos0'
const close = '#modal ' + button('close')
const modal = '#modal[open]'
const press = (page, selector) => page === pages[0] ? page.tap(selector) : page.click(selector)
const shot = (page, name) => capture && page.screenshot({ path: '.tmp/interaction/' + name + '.png' })

// Record short-lived animations and the exact samples scheduled for playback.
// Keep browser audio, rendering, WebSocket traffic and timers intact.
function observe(name) {
  localStorage.name = name
  window.trace = { spoken: [], bubbles: [], hits: [] }
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    start.call(this, when, offset, duration)
    if (duration !== undefined) window.trace.spoken.push([offset, duration, this.context.state])
  }
  const center = el => {
    const rect = el.getBoundingClientRect()
    return [rect.x + rect.width / 2, rect.y + rect.height / 2]
  }
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      if (node.matches('.talk-bubble')) window.trace.bubbles.push(node.textContent)
      if (!node.matches('.prop-effect')) continue
      // The effect container is anchored at the target. Its child flies along the arc.
      const [x, y] = center(node)
      const seat = [...document.querySelectorAll('.seat')].find(el => {
        const [tx, ty] = center(el.querySelector('.wind'))
        return Math.hypot(x - tx, y - ty) < 2
      })
      window.trace.hits.push(seat?.dataset.seat)
    }
  }).observe(document, { childList: true, subtree: true })
}

async function layout(page, selector) {
  // Check center-point hits after the opening animation and a viewport change.
  await page.evaluate(async () => {
    const dialog = document.querySelector('dialog[open]')
    if (dialog) await Promise.all(dialog.getAnimations().map(a => a.finished))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  const blocked = await page.locator(selector).evaluateAll(elements => elements.filter(el => {
    const r = el.getBoundingClientRect()
    return !r.width || !r.height || r.left < 0 || r.right > innerWidth || r.top < 0 ||
      r.bottom > innerHeight || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }).map(el => el.getAttribute('aria-label') || el.textContent.trim()))
  assert.deepEqual(blocked, [], '按钮被遮挡或超出屏幕 ' + JSON.stringify(page.viewportSize()))
}

async function join(url) {
  await all(async page => {
    await page.goto(url)
    await page.waitForSelector('#net.online')
  })
  const phone = pages[0]
  await press(phone, button('create'))
  await phone.waitForSelector('#digits')
  const code = await phone.locator('#digits').innerText()
  for (const [i, page] of pages.entries()) {
    if (!i) continue
    await press(page, button('join'))
    await page.fill('#code', code)
    await press(page, '#modal form button')
    await page.waitForSelector(i === 3 ? own : '#digits')
  }
  await all(async (page, i) => {
    await page.waitForSelector(own)
    assert.equal(await page.locator(own).getAttribute('data-seat'), String(i))
    assert.equal(await page.locator('.seat').count(), 4)
    await layout(page, 'button.seat')
  })
  return code
}

async function panels(phone) {
  for (const size of [portrait, { width: 568, height: 320 }, landscape]) {
    await phone.setViewportSize(size)
    await layout(phone, 'button.seat')
    for (const [trigger, kind, count] of [[own, 'phrase', 8], ['.seat.pos1', 'prop', 3]]) {
      await press(phone, trigger)
      await phone.waitForSelector(modal + ' ' + button(kind))
      assert.equal(await phone.locator(modal + ' ' + button(kind)).count(), count)
      await layout(phone, '#modal button:visible')
      await shot(phone, kind + '-' + size.width)
      if (kind === 'phrase') {
        await press(phone, '.talk-tabs ' + button('funTab'))
        await shot(phone, 'fun-' + size.width)
        const keys = []
        for (let i = 0; i < 7; i++) {
          await layout(phone, '#modal button:visible')
          keys.push(...await phone.locator('#modal [data-do=phrase]').evaluateAll(nodes => nodes.map(el => el.dataset.key)))
          await press(phone, '.phrase-pages button:last-child')
        }
        assert.deepEqual(keys, Array.from({length:42}, (_,i) => 'q' + String(i+1).padStart(2,'0')))
        await press(phone, button('classicTab'))
        assert.equal(await phone.locator(modal + ' ' + button(kind)).count(), 6)
        await layout(phone, '#modal button:visible')
      }
      await press(phone, close)
    }
  }
  console.log('✓ 竖屏、窄横屏、横屏的座位、快捷语录、道具和开关点击区域')
}

async function preferences(page, enabled, toggle) {
  await press(page, own)
  for (const name of ['chatVoice', 'effects']) {
    const selector = modal + ' ' + button(name)
    if (toggle) await press(page, selector)
    assert.equal(await page.locator(selector).getAttribute('aria-pressed'), String(enabled))
  }
  if (capture && toggle) {
    await page.locator(modal).evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)))
    await shot(page, enabled ? 'switches-on' : 'switches-off')
  }
  await press(page, close)
}

async function interact(code) {
  const [phone, south, west, quiet] = pages
  await press(west, button('settings'))
  await press(west, '[data-voice=male]')
  await press(west, close)
  await preferences(quiet, false, true)
  await quiet.reload()
  await quiet.waitForSelector(own)
  await preferences(quiet, false, false)
  await press(phone, button('hint'))
  const picked = () => phone.locator('.tile.up').evaluateAll(tiles => tiles.map(el => el.dataset.index))
  const selected = await picked()
  assert.equal(selected.length, 3)
  await press(phone, own)
  await press(phone, button('classicTab'))
  await press(phone, button('phrase') + '[data-key="wait"]')
  await phone.waitForSelector('.talk-bubble[data-seat="0"]')
  const canSendAgain = await phone.evaluate(() => Date.now() + 3000)
  if (capture) await phone.waitForFunction(() => getComputedStyle(document.querySelector('.talk-bubble')).opacity === '1')
  await shot(phone, 'speech')
  await all(async (page, i) => {
    await page.waitForFunction(muted => window.trace.bubbles.length && (muted || window.trace.spoken.length), page === quiet)
    const { spoken, bubbles } = await page.evaluate(() => window.trace)
    const pack = page === west ? male.classic : female.classic
    assert.deepEqual(spoken, page === quiet ? [] : [[...pack.wait, 'running']])
    assert.equal(bubbles.length, 1)
    assert.match(bubbles[0], /花.*谢/)
    assert.deepEqual(frames[i], [{ type: 'interact', code, kind: 'phrase', key: 'wait', from: 0 }])
  })
  console.log('✓ 四家均收到语录，男女声独立，静音端只显示文字，刷新保留设置')

  await press(south, '.seat.pos3')
  await press(south, button('prop') + '[data-key="tomato"]')
  await phone.waitForSelector('.prop-effect')
  if (capture) await phone.waitForFunction(() =>
    document.querySelector('.prop-effect .prop-art')?.getAnimations()[0]?.effect.getComputedTiming().progress >= .3)
  await shot(phone, 'flight')
  await phone.waitForSelector('.prop-effect', { state: 'detached' })
  await press(phone, '.seat.pos1')
  const active = button('target') + '[aria-pressed="true"]'
  assert.equal(await phone.locator(active).getAttribute('data-seat'), '1')
  await press(phone, button('target') + '[data-seat="2"]')
  assert.equal(await phone.locator(active).getAttribute('data-seat'), '2')
  await phone.waitForFunction(at => Date.now() >= at, canSendAgain)
  await press(phone, button('prop') + '[data-key="egg"]')
  await phone.waitForSelector('.prop-effect .shell')
  await shot(phone, 'impact')
  await all(async (page, i) => {
    if (page !== quiet) await page.waitForFunction(() => window.trace.hits.length === 2)
    const { spoken, hits } = await page.evaluate(() => window.trace)
    assert.deepEqual(hits, page === quiet ? [] : ['0', '2'])
    if (page === quiet) assert.deepEqual(spoken, [])
    assert.deepEqual(frames[i].slice(1), [
      { type: 'interact', code, kind: 'prop', key: 'tomato', from: 1, target: 0 },
      { type: 'interact', code, kind: 'prop', key: 'egg', from: 0, target: 2 },
    ])
  })
  assert.deepEqual(await picked(), selected)
  console.log('✓ 道具广播、切换目标、各视角落点和关闭动画，互动保留选牌')

  await preferences(quiet, true, true)
  await press(phone, button('voice'))
  assert.equal(await phone.locator(button('voice')).getAttribute('aria-pressed'), 'false')
  await press(quiet, '.seat.pos1')
  await press(quiet, button('prop') + '[data-key="flower"]')
  await quiet.waitForSelector('.prop-effect .petal')
  await shot(quiet, 'flower')
  assert.deepEqual(await quiet.evaluate(() => window.trace.hits), ['0'])
  if (capture) await phone.locator('#notice.show').waitFor({ state: 'detached' })
  await press(west, own)
  await press(west, button('classicTab'))
  await press(west, button('phrase') + '[data-key="thanks"]')
  await phone.waitForSelector('.talk-bubble[data-seat="2"]')
  await quiet.waitForFunction(() => window.trace.spoken.length)
  assert.deepEqual(await quiet.evaluate(() => window.trace.spoken), [[...female.classic.thanks, 'running']])
  assert.deepEqual(await phone.evaluate(() => window.trace.spoken), [[...female.classic.wait, 'running']])
  if (capture) await phone.waitForFunction(() =>
    getComputedStyle(document.querySelector('.talk-bubble[data-seat="2"]')).opacity === '1')
  await shot(phone, 'voice-off')
  await press(phone, button('voice'))
  assert.equal(await phone.locator(button('voice')).getAttribute('aria-pressed'), 'true')
  await press(south, own)
  await press(south, button('phrase') + '[data-key="great"]')
  await phone.waitForSelector('.talk-bubble[data-seat="1"]')
  await phone.waitForFunction(() => window.trace.spoken.length === 2)
  assert.deepEqual(await phone.evaluate(() => window.trace.spoken[1]), [...female.recorded.great, 'running'])
  console.log('✓ 恢复语录和动画后再次播放，语音总开关单独静音及恢复，鲜花送达')

  await press(phone, button('exit'))
  await press(phone, '#modal ' + button('leave'))
  await phone.waitForSelector('body[data-screen="lobby"]')
  assert.equal(await phone.locator('.talk-bubble,.prop-effect').count(), 0)
  await press(phone, button('practice'))
  await phone.waitForSelector(own)
  assert.equal(await phone.locator('.talk-bubble,.prop-effect').count(), 0)
  console.log('✓ 离桌和下一局清理旧互动')
  await press(phone, own)
  await press(phone, '.talk-tabs ' + button('funTab'))
  await press(phone, button('phrase') + '[data-key="q02"]')
  await phone.waitForSelector('.talk-bubble[data-seat="0"]')
  await phone.waitForFunction(() => window.trace.spoken.length === 3)
  assert.deepEqual(await phone.evaluate(() => window.trace.spoken[2]), [...quick[0].q02, 'running'])
  console.log('✓ 趣味语录「等到花都谢了」经裁判确认后播放原声')
}

const server = createServer({ timings: { exchange: 120000 } })
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--no-proxy-server'] })
  for (const [i, name] of ['青竹', '松风', '远山', '白云'].entries()) {
    const page = await browser.newPage(i === 0 ? { viewport: portrait, isMobile: true, hasTouch: true } :
      { viewport: { width: 1280, height: 720 } })
    pages.push(page)
    frames.push([])
    page.setDefaultTimeout(10000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('response', r => { if (r.status() >= 400) errors.push(r.url()) })
    page.on('websocket', ws => ws.on('framereceived', frame => {
      const msg = JSON.parse(frame.payload)
      if (msg.type === 'interact') frames[i].push(msg)
      if (msg.type === 'error') errors.push(msg.message)
    }))
    await page.addInitScript(observe, name)
  }
  const code = await join('http://127.0.0.1:' + server.address().port)
  await panels(pages[0])
  await interact(code)
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  server.close()
}
