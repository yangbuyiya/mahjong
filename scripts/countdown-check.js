// node scripts/countdown-check.js [--screenshots] · use the real table and a controllable local clock.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const server = createServer({timings:{exchange:90000,bot:90000}})
const errors = []
let browser

async function open(url, supported) {
  const page = await browser.newPage({viewport:{width:568,height:320},isMobile:true,hasTouch:true})
  const firstGame = Promise.withResolvers()
  page.on('websocket', socket => socket.on('framereceived', ({payload}) => {
    const state = JSON.parse(payload)
    if (state.type === 'state' && state.game) firstGame.resolve(state)
  }))
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(supported => {
    localStorage.voice = 'off'
    window.tones = []
    window.pulses = []
    Object.defineProperty(navigator, 'vibrate', {
      value:supported ? ms => pulses.push(ms) : undefined, configurable:true
    })
    const set = AudioParam.prototype.setValueAtTime
    AudioParam.prototype.setValueAtTime = function(value, at) {
      if (value === 880 || value === 1175) tones.push(value)
      return set.call(this,value,at)
    }
  }, supported)
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.tap('[data-do=settings]')
  const button = page.locator('[data-audio=vibration]')
  assert.ok(await button.evaluate(el => {
    const row = el.parentElement
    return row.scrollWidth <= row.clientWidth && row.clientHeight === el.offsetHeight
  }), '小横屏震动选项换行或溢出')
  assert.equal(await button.getAttribute('aria-checked'),'false')
  assert.equal(await button.isEnabled(),supported)
  if (supported) {
    await button.tap()
    await page.reload()
    await page.waitForSelector('#net.online')
    await page.tap('[data-do=settings]')
    assert.equal(await button.getAttribute('aria-checked'),'true')
    assert.equal(await page.evaluate(() => localStorage.voice),'off')
  }
  await page.tap('[data-do=close]')
  await page.tap('[data-do=practice]')
  await page.waitForSelector('#timer')
  return {page,snapshot:await firstGame.promise}
}

async function exercise(url, supported) {
  const {page,snapshot} = await open(url,supported)
  const time = Date.now()
  await page.clock.install({time})
  await page.clock.pauseAt(time+1000)
  await page.evaluate(async snapshot => {
    const {tick,updateTable} = await import('/table.js')
    const {audioButton} = await import('/ui.js')
    const {remind,toggleVibration} = await import('/guidance/countdown.js')
    window.toggleSound = () => audioButton(true)
    window.togglePulse = toggleVibration
    window.hide = hidden => {
      Object.defineProperty(document,'hidden',{value:hidden,configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
    }
    window.update = (left,mode='manual',id='A') => {
      const s = structuredClone(snapshot)
      s.id = id
      s.deadline = s.now + left*1000
      if (mode === 'auto') s.players[s.seat].trustee = true
      if (mode === 'done') s.game.options = null
      if (mode === 'win' || mode === 'over') {
        s.game.phase = mode
        remind(s,left,document.querySelector('#timer'))
      } else {
        updateTable(s)
        tick()
      }
      return document.querySelector('#timer').classList.contains('urgent')
    }
  },snapshot)
  const events = () => page.evaluate(() => [tones,pulses])
  const expect = async (tones,count) => assert.deepEqual(await events(),[tones,Array(supported?count:0).fill(30)])
  assert.equal(await page.evaluate(() => update(6)),false)
  await expect([],0)
  assert.equal(await page.evaluate(() => update(5)),true)
  if (process.argv.includes('--screenshots') && supported)
    await page.screenshot({path:'.tmp/countdown.png'})
  await page.evaluate(() => update(5))
  await expect([880],1)
  assert.equal(await page.evaluate(() => update(5,'auto')),false)
  assert.equal(await page.evaluate(() => update(4,'auto')),false)
  assert.equal(await page.evaluate(() => update(4,'done')),false)
  await expect([880],1)
  await page.evaluate(() => {update(4);update(5);update(4)})
  await expect([880,880],2)
  assert.equal(await page.evaluate(() => {hide(true);return update(3)}),false)
  assert.equal(await page.evaluate(() => {update(2);hide(false);return update(2)}),true)
  await expect([880,880],2)
  await page.clock.fastForward(1000)
  await expect([880,880,1175],3)
  assert.equal(await page.evaluate(() => update(0)),false)
  for (const mode of ['win','over']) {
    assert.equal(await page.evaluate(mode => update(5,mode,'B'),mode),false)
  }
  await page.evaluate(() => {toggleSound();update(5,'manual','B')})
  await expect([880,880,1175],4)
  await page.evaluate(() => {togglePulse();update(4,'manual','B');toggleSound();update(3,'manual','B')})
  await expect([880,880,1175,880],4)
  await page.close()
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const url = 'http://127.0.0.1:'+server.address().port
  for (const supported of [true,false]) await exercise(url,supported)
  assert.deepEqual(errors,[])
  console.log('✓ 末五秒声光与独立震动、设置记忆、不支持震动的设备、托管、已响应、静音、重复状态、后台和胡牌暂停')
} finally {
  await browser?.close()
  server.close()
}
