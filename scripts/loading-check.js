// node scripts/loading-check.js [--screenshots] · 冷启动、预热与取消测试
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { female, quick } from '../public/voice-clips.js'

const server = createServer({timings:{bot:90000, exchange:90000}})
const errors = []
let browser

async function open(variant = 'sichuan') {
  const page = await browser.newPage({viewport:{width:844,height:390},isMobile:true,hasTouch:true})
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  const files = []
  page.on('request', req => files.push(new URL(req.url()).pathname))
  await page.addInitScript(v => {
    localStorage.variant = v
    localStorage.sound = 'off'
    const log = window.log = {requests:[], aborted:[], decoded:[], starts:[]}
    const fetch = window.fetch
    window.fetch = function(url, opts) {
      if (typeof url === 'string' && url.endsWith('.mp3')) {
        const file = url.split('/').pop()
        log.requests.push(file)
        if (window.fail === file) return Promise.resolve(new Response('', {status:503}))
        if (window.hold === file) return new Promise((resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            log.aborted.push(file)
            reject(opts.signal.reason)
          }, {once:true})
          window.release = () => resolve(fetch(url, opts))
        })
      }
      return fetch.apply(this, arguments)
    }
    const decode = AudioContext.prototype.decodeAudioData
    AudioContext.prototype.decodeAudioData = async function(bytes) {
      const size = bytes.byteLength
      const b = await decode.call(this,bytes)
      log.decoded.push(size)
      return b
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function(...args) {
      start.apply(this,args)
      if (args[2]) log.starts.push(args.slice(1))
    }
  },variant)
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.waitForSelector('#net.online')
  await page.waitForLoadState('networkidle')
  const regionArt = variant==='sichuan' ?
    ['/art/mountain.webp','/art/title.webp'] : ['/art/hunan-title.webp','/art/hunan.webp']
  assert.deepEqual(files.filter(f => /\.(png|webp)$/.test(f)).sort(), [...regionArt, '/art/logo.webp'].sort())
  assert.ok(await page.isVisible('.profile .game-logo'))
  assert.ok(!files.some(f => f.startsWith('/vendor/')))
  assert.ok(await page.evaluate(() => document.querySelector('h1 img').naturalWidth > 0))
  if (process.argv.includes('--screenshots')) await page.screenshot({path:'.tmp/loading-' + variant + '.png'})
  return {
    page, tap: name => page.tap('[data-do="' + name + '"]'),
    log: () => page.evaluate(() => window.log),
    hidden: hidden => page.evaluate(hidden => {
      Object.defineProperty(document,'hidden',{value:hidden, configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
    },hidden),
  }
}

async function lobby() {
  const {page,tap,log} = await open('changsha')
  await page.locator('link[rel=icon]').evaluate(async link => {
    const icon = new Image()
    icon.src = link.href
    await icon.decode()
  })
  await tap('voice')
  await tap('voice')
  for (const name of ['rules','name']) {
    await tap(name)
    await tap('close')
  }
  await tap('settings')
  await page.tap('[data-voice=male]')
  assert.deepEqual(await log(),{requests:[], aborted:[], decoded:[], starts:[]})
  let count = 0
  for (const value of ['q01','q02','q07','q13','q01']) {
    await page.selectOption('#sample',value)
    await page.tap('[data-audio=preview]')
    await page.waitForFunction(n => log.starts.length===n, ++count)
  }
  const history = await log()
  assert.deepEqual(history.requests,['quick-1.mp3','quick-2.mp3','quick-3.mp3','quick-1.mp3'])
  assert.equal(history.decoded.length,4)
  assert.deepEqual(history.starts[1], quick[0].q02)
  await page.close()
  console.log('✓ 大厅与静音零录音，湖南无四川图片，趣味试听只取目标页并淘汰旧页')
}

async function waiting() {
  const {page,tap,log,hidden} = await open('hongzhong')
  await page.evaluate(() => {window.hold='calls.mp3'})
  await tap('match')
  await page.waitForSelector('body[data-screen=queue]')
  await hidden(true)
  await hidden(false)
  await tap('cancel')
  await page.waitForSelector('body[data-screen=lobby]')
  assert.deepEqual((await log()).aborted,['calls.mp3','calls.mp3'])
  await tap('create')
  await page.waitForSelector('#digits')
  assert.ok(await page.locator('#waiting').evaluate(room =>
    room.querySelector('.game-logo .host-badge').getBoundingClientRect().top >=
    room.querySelector('h2').getBoundingClientRect().bottom
  ), '横屏房主标记遮挡了标题')
  await tap('settings')
  await page.tap('[data-voice=male]')
  await page.waitForFunction(() => log.decoded.length===1)
  await tap('close')
  const guest = await open()
  await guest.tap('voice')
  await guest.tap('join')
  await guest.page.fill('#code', await page.innerText('#digits'))
  await guest.page.tap('form[data-action=join] button')
  await tap('fillBots')
  await page.tap('form[data-action=fillBots] button.jade')
  await Promise.all([page,guest.page].map(p => p.waitForSelector('#hand .tile')))
  assert.deepEqual((await guest.log()).requests,[])
  const history=await log()
  assert.deepEqual(history.aborted,['calls.mp3','calls.mp3','calls.mp3'])
  assert.deepEqual(history.requests,[...history.aborted,'calls-male.mp3'])
  assert.ok(history.decoded[0] <= 320*1024)
  await page.close()
  await guest.page.close()
  console.log('✓ 排队、隐藏、取消、切换音色与好友补位开局，复用候场报牌且静音客人无录音')
}

async function recovery() {
  const {page,tap,log} = await open()
  await page.evaluate(() => {window.fail='calls.mp3'})
  await tap('practice')
  await page.waitForSelector('#hand .tile')
  await page.waitForSelector('#notice.show')
  await page.evaluate(async () => {
    window.fail=null
    window.hold='calls.mp3'
    const v=await import('/voice.js')
    window.call=seq => v.hearTable({code:'retry',game:{call:{seq,type:'peng'}}})
    window.call(0)
    window.call(1)
    window.call(1)
  })
  await tap('voice')
  assert.deepEqual((await log()).aborted,['calls.mp3'])
  await tap('voice')
  const waiting = await page.evaluate(async () => {
    const {preparePhrase,sayPhrase}=await import('/voice.js')
    window.call(2)
    preparePhrase('wait')
    window.pending=sayPhrase('wait')
    return log.requests.slice()
  })
  assert.ok(!waiting.includes('classic.mp3'), '预热未完成，语录抢占报牌带宽')
  await page.evaluate(() => {window.release();return window.pending})
  assert.deepEqual((await log()).starts,[female.calls.peng,female.classic.wait])
  await page.evaluate(async () => {
    window.hold='quick-1.mp3'
    const {sayPhrase,toggleChatVoice}=await import('/voice.js')
    toggleChatVoice()
    toggleChatVoice()
    window.pending=sayPhrase('q02')
  })
  await page.waitForTimeout(2700)
  await page.evaluate(async () => {window.release();await window.pending})
  assert.deepEqual((await log()).starts,[female.calls.peng,female.classic.wait])
  await page.close()
  console.log('✓ 失败不阻塞手牌、重试复用、关闭取消、恢复不补播、过期语录丢弃')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  await lobby()
  await waiting()
  await recovery()
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  server.close()
}
