// node scripts/voice-check.js — 本机 Chrome，独立端口，不改变正在运行的牌桌。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { createGame, act } from '../server/game.js'
import { female, male } from '../public/voice-clips.js'
const clips = female.calls

// 仅在本测试进程固定练习桌牌序。首张一万可碰但先过，下一家再摸打同一张。
const enter = Rooms.prototype.enter
let table, rooms
Rooms.prototype.enter = function (room, players) {
  Rooms.prototype.enter = enter
  table = room
  rooms = this
  const g = room.game = createGame('hongzhong')
  const hands = [
    [0,1,2,3,4,5,6,7,8,9,10,11,12,13],
    [14,15,16,17,18,19,20,21,22,23,24,25,26],
    [0,0,1,2,3,4,5,6,7,8,9,10,11],
    [12,12,13,13,14,14,15,15,16,16,17,17,18]
  ]
  hands.forEach((hand, i) => { g.players[i].hand = hand })
  g.wall = Array.from({length:112}, (_,i) => i % 28)
  for (const t of [...hands.flat(), 18, 0]) g.wall.splice(g.wall.indexOf(t), 1)
  g.wall.push(18, 0)
  enter.call(this, room, players)
}
function bot(seat, type, tile) {
  act(table.game, seat, {type, tile})
  rooms.refresh(table)
}

// Check reuse of sequence numbers independently of app.js resetting on a new deal.
async function winCalls(page) {
  await page.evaluate(async () => {
    const {hearTable} = await import('/voice.js')
    window.spoken = []
    window.finished = 0
    window.emitWin = (round, seq, type='hu', remaining=2000) => {
      const call = seq ? {seq,type} : null
      const win = call && {...call, tile:2, from:0, winners:[1,2], deltas:[-2,1,1,0]}
      hearTable({code:'765432', round, now:5000, winEndsAt:5000+remaining,
        game:{phase:win?'win':'turn', call, win}})
    }
    emitWin(1,0)
    emitWin(1,1)
    emitWin(1,1)
  })
  await page.waitForFunction(() => finished === 1)
  await page.evaluate(async () => {
    const {selectVoice} = await import('/voice.js')
    selectVoice('male')
    emitWin(1,1)
    emitWin(2,0)
    emitWin(2,1,'qiangganghu')
    emitWin(2,1,'qiangganghu')
  })
  await page.waitForFunction(() => finished === 2)
  await page.evaluate(async () => {
    const {toggleVoice} = await import('/voice.js')
    toggleVoice()
    emitWin(2,2)
    toggleVoice()
    emitWin(2,2)
    for (const hidden of [true,false]) {
      Object.defineProperty(document, 'hidden', {value:hidden, configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
      emitWin(2,3)
    }
    emitWin(2,4,'hu',0)
    emitWin(2,4)
    emitWin(2,5)
  })
  await page.waitForFunction(() => finished === 3)
  assert.deepEqual(await page.evaluate(() => spoken),
    [clips.hu, male.calls.qiangganghu, male.calls.hu].map(clip => [...clip,'running']))
}

const server = createServer({ timings: {bot:90000, turn:90000, claim:90000} })
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel:'chrome', args:['--enable-unsafe-swiftshader','--no-proxy-server'] })
  const page = await browser.newPage({viewport:{width:568,height:320},isMobile:true,hasTouch:true})
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => {
    window.spoken = []
    window.finished = 0
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
      start.call(this, when, offset, duration)
      if (duration === undefined) return
      window.callBuffer = this.buffer
      window.spoken.push([offset, duration, this.context.state])
      this.addEventListener('ended', () => window.finished++)
    }
  })
  const voice = page.locator('[data-do="voice"]')
  const press = name => page.tap('[data-do="' + name + '"]')
  const check = async (...keys) => {
    if (keys.length) await page.waitForFunction(n => window.finished >= n, keys.length)
    assert.deepEqual(await page.evaluate(() => window.spoken), keys.map(key => [...clips[key], 'running']))
  }
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.locator('#net.online').waitFor()
  assert.equal(await voice.getAttribute('aria-pressed'), 'true')
  await press('variants')
  await page.tap('[data-variant="hongzhong"].variant')
  await press('music')
  await press('sound')
  await press('practice')
  await page.waitForSelector('#hand .tile')
  const clear = await voice.evaluate(el => {
    const b = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)) &&
      [...document.querySelectorAll('.tools button:not([hidden])')].every(sibling => {
        const r = sibling.getBoundingClientRect()
        return sibling === el || r.right <= b.left || r.left >= b.right
      })
  })
  assert.ok(clear, '横屏语音按钮被遮挡')
  await page.tap('#hand [data-tile="0"]')
  await check()
  await press('discard')
  await check(0)
  for (const key of [...Array(28).keys(), 'chi','peng','gang','hu','zimo','qiangganghu','anGang']) {
    assert.ok(clips[key], '缺少语音片段 ' + key)
  }
  const sounds = Object.values(clips)
  assert.equal(new Set(sounds.map(([offset]) => offset)).size, sounds.length)
  assert.ok(await page.evaluate(sounds => {
    const pcm = window.callBuffer.getChannelData(0), hz = window.callBuffer.sampleRate
    return sounds.every(([start, length]) => start >= 0 && length > .1 &&
      start + length <= window.callBuffer.duration + .03 &&
      pcm.subarray(start*hz, (start+length)*hz).some(value => Math.abs(value) > .01))
  }, sounds), '报牌片段越界或无声')
  rooms.refresh(table)
  bot(2,'pass')
  bot(1,'discard',0)
  await check(0,0)
  bot(2,'peng')
  await check(0,0,'peng')

  // 实际关闭 WS，再用原会话恢复。等到下一次操作后一起核对是否多播。
  table.players[0].ws.close()
  await page.locator('#lost').waitFor()
  await page.locator('#net.online').waitFor({state:'attached'})
  await check(0,0,'peng')
  await voice.tap()
  assert.deepEqual(await page.evaluate(() => [localStorage.voice,localStorage.music,localStorage.sound]), ['off','on','off'])
  bot(2,'discard',1)
  await page.waitForSelector('#recent img[alt="二万"]')
  await check(0,0,'peng')

  await page.reload()
  await page.waitForSelector('#recent img[alt="二万"]')
  assert.equal(await voice.getAttribute('aria-pressed'), 'false')
  await page.tap('#seats [data-seat="0"]')
  await page.locator('[data-do=phrase]').first().tap()
  await page.waitForSelector('.talk-bubble')
  await voice.tap()
  await press('settings')
  await page.tap('[data-settings-tab=skin]')
  await page.waitForSelector('#modal[open] .win-preference')
  rooms.refresh(table)
  bot(3,'hu')
  rooms.refresh(table)
  await page.waitForSelector('#win-panel')
  assert.equal(await page.locator('#modal[open], #skin-detail[open], .talk-bubble').count(), 0, '外观面板或气泡遮挡胡牌提示')
  await check('zimo')
  table.players[0].ws.close()
  await page.locator('#lost').waitFor()
  await page.locator('#net.online').waitFor({state:'attached'})
  await page.waitForSelector('#results .rank')
  await check('zimo')
  await winCalls(page)
  assert.deepEqual(errors, [])
  console.log('✓ 真出牌、同牌连续、碰、自摸、音频波形、重连去重、刷新与横屏触控')
  console.log('✓ 一炮多响单次播报、原桌续局抢杠胡、男女声切换、静音、后台和过期不补播')
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
