// node scripts/audio-settings-check.js [--screenshots]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { female, male, quick } from '../public/voice-clips.js'

const server = createServer()
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome', args: ['--no-proxy-server', '--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: {width: 844, height: 390}, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(10000)
  const errors = [], requests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => { if (/\.mp3$/.test(req.url())) requests.push(req.url()) })
  await page.addInitScript(() => {
    window.calls = []
    window.loops = []
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args)
      if (this.loop) window.loops.push(this)
      if (args[2]) window.calls.push({ args, buffer: this.buffer })
    }
  })
  const tap = action => page.tap('[data-do="' + action + '"]')
  const button = name => page.tap('[data-audio="' + name + '"]')
  const track = id => page.tap('[data-track="' + id + '"]')
  const current = () => page.evaluate(async () => (await import('/music.js')).currentTrack())
  const hide = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', {value: hidden, configurable: true})
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  const preview = async (index, pack, key = 0) => {
    await page.selectOption('#sample', String(key))
    await button('preview')
    await page.waitForFunction(i => window.calls.length > i, index)
    assert.deepEqual(await page.evaluate(i => window.calls[i].args.slice(1), index), pack[key])
    const all = Object.assign({}, ...Object.values(female), ...quick)
    assert.deepEqual((await page.locator('#sample option').evaluateAll(list => list.map(el => el.value))).sort(), Object.keys(all).sort())
    assert.equal(Object.keys(all).length, 98)
    assert.ok(await page.evaluate(({ i, pack }) => {
      const b = window.calls[i].buffer, samples = b.getChannelData(0)
      return Object.values(pack).every(([pos, len]) =>
        len > .1 && pos + len < b.duration && samples.subarray(pos*b.sampleRate, (pos+len)*b.sampleRate)
          .some(v => Math.abs(v) > .01))
    }, {i:index, pack}))
  }
  const layout = async (width, height, label) => {
    await page.setViewportSize({width, height})
    await page.evaluate(async () => {
      await Promise.all(document.querySelector('dialog').getAnimations().map(a => a.finished))
      await new Promise(requestAnimationFrame)
    })
    const blocked = await page.locator('#modal button:visible, #modal select, #modal input:visible, #modal a').evaluateAll(controls =>
      controls.filter(el => {
        const r = el.getBoundingClientRect()
        return !el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)) ||
          r.right > innerWidth || r.bottom > innerHeight
      }).map(el => el.outerHTML.slice(0,70)))
    assert.deepEqual(blocked, [], label)
    if (process.argv.includes('--screenshots')) await page.screenshot({ path: '.tmp/audio-settings/' + label + '.png' })
  }

  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.waitForSelector('#net.online')
  await tap('settings')
  for (const [w,h] of [[320,568],[390,844],[1280,800],[568,320],[844,390]]) await layout(w,h, 'panel-'+w)
  assert.deepEqual(requests, [])
  await preview(0, female.calls)
  await page.tap('[data-voice=male]')
  await preview(1, male.calls)
  assert.ok(await page.evaluate(() => window.calls[0].buffer !== window.calls[1].buffer))
  await preview(2, quick[0], 'q02')
  await preview(3, male.calls, 'anGang')
  let index = 4
  assert.equal(quick.length, 7)
  for (const pack of quick.slice(1)) await preview(index++, pack, Object.keys(pack)[0])
  for (const [id, groups] of Object.entries({male, female})) {
    await page.tap('[data-voice=' + id + ']')
    assert.equal(Object.values(groups).flatMap(pack => Object.keys(pack)).length, 56)
    for (const pack of [groups.classic, groups.recorded, groups.extra]) {
      await preview(index++, pack, Object.keys(pack)[0])
    }
  }
  await button('speech')
  await page.tap('[data-voice=female]')
  assert.ok(await page.isDisabled('[data-audio=preview]'))
  await page.tap('[data-voice=male]')
  await button('speech')
  await track('taohua')
  assert.equal(requests.filter(r => r.endsWith('taohua.mp3')).length, 0)
  await page.locator('#music-volume').fill('37')
  await button('bgm')
  await page.waitForFunction(() => window.loops.length === 1)
  await tap('close')
  await tap('variants')
  await page.tap('.variant[data-variant=hongzhong]')
  assert.equal(await current(), 'taohua')
  await tap('settings')
  await track('auto')
  assert.equal(await current(), 'hunan')
  await track('sichuan')
  assert.equal(await current(), 'sichuan')
  for (const [i,id] of ['menu','table','cards','folk','chinatown'].entries()) {
    await track(id)
    await page.waitForFunction(n => window.loops.length === n, i+2)
  }
  await layout(568,320,'hunan')
  await page.reload()
  await page.waitForSelector('#net.online')
  await tap('settings')
  assert.equal(await page.getAttribute('[data-voice=male]', 'aria-pressed'), 'true')
  assert.equal(await page.getAttribute('[data-track][aria-pressed=true]', 'data-track'), 'chinatown')
  assert.equal(await page.inputValue('#music-volume'), '37')
  await preview(0, male.calls)
  console.log('✓ 男女声各 56 段、42 句趣味语录非静音、试听、独立静音、内置八曲、手动和自动选曲、音量与刷新')

  await page.waitForFunction(() => window.loops.length === 1)
  await hide(true)
  await hide(false)
  await page.waitForFunction(() => window.loops.length === 2)
  await page.route('**/audio/menu.mp3', route => route.abort())
  await track('menu')
  await page.waitForFunction(() => localStorage.musicTrack === 'auto')
  assert.equal(await current(), 'hunan')
  await page.unroute('**/audio/menu.mp3')
  await button('bgm')
  await track('auto')
  assert.equal(await current(), 'hunan')
  await tap('close')
  await tap('practice')
  await page.waitForSelector('#hand .tile')
  await tap('settings')
  await layout(568,320,'table')
  assert.equal(await page.locator('input[type=file]').count(), 0)
  await page.evaluate(async () => {
    const {hearTable, sayPhrase} = await import('/voice.js')
    const call = seq => hearTable({ code: 'test', game: {call: {type:'peng',seq}} })
    call(1)
    call(2)
    await sayPhrase('faster')
  })
  await page.waitForFunction(() => window.calls.length === 3)
  assert.deepEqual(await page.evaluate(() => window.calls.slice(1).map(item => item.args.slice(1))),
    [male.calls.peng, male.recorded.faster])
  await page.tap('[data-voice=female]')
  await page.evaluate(async () => {
    const {hearTable} = await import('/voice.js')
    for (const seq of [2, 3]) hearTable({code:'test',game:{call:{type:'zimo',seq}}})
  })
  await page.waitForFunction(() => window.calls.length === 4)
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1).args.slice(1)), female.calls.zimo)
  await page.setViewportSize({width:320,height:568})
  await tap('close')
  await tap('settings')
  await layout(320,568,'small-table')
  assert.deepEqual(errors, [])
  console.log('✓ 隐藏和恢复、曲目加载失败回退、局中换声不重播、手机横竖屏与桌面可点击')
} finally {
  await browser?.close()
  server.close()
}
