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
  // 每个测量页使用独立 context 并停用 SW：冷启动请求统计不受启动集
  // 预热（缓存复用行为已由本脚本 cacheReuse 场景与 sw-check 专门覆盖）。
  // 用 init script 移除 serviceWorker 而非 route 拦截：route 会绕过浏览器
  // 网络缓存并干扰 favicon 等自动请求的计时。
  const context = await browser.newContext({viewport:{width:844,height:390},isMobile:true,hasTouch:true})
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', { get: () => undefined, configurable: true })
  })
  const page = await context.newPage()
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
  assert.ok(!files.some(f => f.startsWith('/voice-chat/')), '大厅不预取实时通话模块')
  assert.ok(!files.some(f => /^\/(api\/)?admin\b/.test(f)), '大厅不应预加载后台或调用管理接口')
  const effects = () => files.filter(f => f.startsWith('/win/effects/') || f==='/meld/lettering.js')
  assert.deepEqual(effects(), [], '大厅提前加载了胡牌特效')
  assert.ok(await page.evaluate(() => document.querySelector('h1 img').naturalWidth > 0))
  if (process.argv.includes('--screenshots')) await page.screenshot({path:'.tmp/loading-' + variant + '.png'})
  return {
    page, context, effects, tap: name => page.tap('[data-do="' + name + '"]'),
    log: () => page.evaluate(() => window.log),
    hidden: hidden => page.evaluate(hidden => {
      Object.defineProperty(document,'hidden',{value:hidden, configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
    },hidden),
  }
}

async function simpleDisplay({page,tap}) {
  const openAppearance = async () => {
    await tap('settings')
    await page.tap('[data-settings-tab=skin]')
  }
  const prefs = () => page.evaluate(() => ({...localStorage}))
  const before = await prefs()
  await openAppearance()
  assert.ok(await page.isVisible('[data-win-display="3d"][aria-pressed=true]'))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.locator('.skin-settings [role=status]').filter({hasText:'减少动态效果'}).waitFor()
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.locator('.skin-settings [role=status]').filter({hasText:'本机保存'}).waitFor()
  assert.deepEqual(await prefs(), before)
  await page.tap('[data-win-display=simple]')
  assert.deepEqual(await prefs(), {...before, winDisplay:'simple'})
  await tap('close')
  await page.reload()
  await page.waitForSelector('#net.online')
  await openAppearance()
  assert.ok(await page.isVisible('[data-win-display=simple][aria-pressed=true]'))
  await tap('close')
}

async function lobby() {
  const {page,context,tap,log} = await open('changsha')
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
  await context.close()
  console.log('✓ 大厅与静音零录音，湖南无四川图片，趣味试听只取目标页并淘汰旧页')
}

async function waiting() {
  const {page,context,tap,log,hidden,effects} = await open('hongzhong')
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
  await simpleDisplay(guest)
  await guest.tap('join')
  await guest.page.fill('#code', await page.innerText('#digits'))
  await guest.page.tap('form[data-action=join] button')
  await tap('fillBots')
  assert.deepEqual(effects(), [], '排队或候场提前加载了胡牌特效')
  assert.deepEqual(guest.effects(), [])
  await page.tap('form[data-action=fillBots] button.jade')
  for (const p of [page,guest.page]) {
    await p.waitForSelector('#hand .tile')
    await p.waitForSelector('#board[data-renderer=webgl] canvas')
    await p.waitForLoadState('networkidle')
  }
  assert.ok(effects().includes('/win/effects/index.js'), '3D 模式入桌后未加载特效模块')
  assert.ok(effects().includes('/meld/lettering.js'), '入桌后未加载吃碰杠书法字')
  assert.deepEqual(guest.effects(), [], '简洁模式不应加载特效模块')
  assert.deepEqual((await guest.log()).requests,[])
  const history=await log()
  assert.deepEqual(history.aborted,['calls.mp3','calls.mp3','calls.mp3'])
  assert.deepEqual(history.requests,[...history.aborted,'calls-male.mp3'])
  assert.ok(history.decoded[0] <= 320*1024)
  await context.close()
  await guest.context.close()
  console.log('✓ 排队、隐藏、取消、切换音色与好友补位开局，复用候场报牌且静音客人无录音')
  console.log('✓ 大厅、排队、候场和简洁模式零特效请求，偏好独立、同桌差异、刷新记忆与系统减动')
}

async function recovery() {
  const {page,context,tap,log} = await open()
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
  const decoded = await page.evaluate(async () => {
    const {selectVoice,hearTable} = await import('/voice.js')
    window.hold = 'calls-male.mp3'
    selectVoice('male')
    hearTable({code:'retry',now:5000,winEndsAt:5001,game:{phase:'win',call:{seq:3,type:'hu'}}})
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    window.release()
    return log.decoded.length
  })
  await page.waitForFunction(n => log.decoded.length > n, decoded)
  assert.deepEqual((await log()).starts,[female.calls.peng,female.classic.wait], '语音迟到不应补报胡牌')
  await context.close()
  console.log('✓ 失败不阻塞手牌、重试复用、关闭取消、恢复不补播、过期语录和迟到胡牌声音丢弃')
}

async function cacheReuse() {
  const context = await browser.newContext({ viewport:{width:844,height:390}, isMobile:true, hasTouch:true })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push('缓存复用:' + e.message))
  const url = 'http://127.0.0.1:' + server.address().port + '/'

  // 冷启动（默认四川）：SW 首次注册预热启动集；页面尚不受控，动态素材走网络。
  // 启动集不含任何地区素材——首次访问不因安装预取另一地区。
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(async () => {
    const keys = await (await caches.open('chuanxiang-player')).keys()
    return keys.some(r => new URL(r.url).pathname === '/art/icon-192.png')
  }, null, { timeout: 15000 })
  const cold = await page.evaluate(async () =>
    (await (await caches.open('chuanxiang-player')).keys()).map(r => new URL(r.url).pathname))
  assert.ok(!cold.includes('/art/hunan.webp') && !cold.includes('/art/hunan-title.webp'),
    '启动集预热不含另一地区素材')

  // 受控后访问：四川素材按用途首次请求入缓存
  await page.reload()
  await page.waitForSelector('#net.online')
  await page.waitForFunction(async () => {
    const keys = (await (await caches.open('chuanxiang-player')).keys())
      .map(r => new URL(r.url).pathname)
    return keys.includes('/art/mountain.webp') && keys.includes('/art/title.webp')
  }, null, { timeout: 15000 })

  // 热启动：核心资源应直接命中缓存，不再到达网络（route 只统计真实网络请求）
  const network = []
  await context.route('**/*', route => { network.push(new URL(route.request().url()).pathname); return route.continue() })
  await page.reload()
  await page.waitForSelector('#net.online')
  await page.waitForLoadState('networkidle')
  for (const core of ['/app.js', '/style.css', '/ui.js', '/table.js']) {
    assert.ok(!network.includes(core), '热启动核心资源应复用缓存：' + core)
  }

  // 切换地区：湖南大厅只补湖南素材，仍不预取整包语音、引擎或后台
  await page.evaluate(() => { localStorage.variant = 'changsha' })
  await page.reload()
  await page.waitForSelector('#net.online')
  await page.waitForFunction(async () => {
    const keys = (await (await caches.open('chuanxiang-player')).keys())
      .map(r => new URL(r.url).pathname)
    return keys.includes('/art/hunan.webp') && keys.includes('/art/hunan-title.webp')
  }, null, { timeout: 10000 })
  const store2 = await page.evaluate(async () =>
    (await (await caches.open('chuanxiang-player')).keys()).map(r => new URL(r.url).pathname))
  assert.ok(store2.includes('/art/hunan-title.webp'), '切换地区只补所需素材')
  assert.ok(!store2.some(p => p.startsWith('/vendor/')), '大厅不缓存三维引擎')
  assert.ok(!store2.some(p => p.startsWith('/admin')), '后台不入缓存')
  assert.ok(!store2.some(p => p.startsWith('/win/effects/')), '大厅不缓存胡牌特效')
  assert.ok(!store2.some(p => p.startsWith('/voice-chat/')), '大厅不缓存实时通话模块')
  assert.ok(!store2.some(p => /quick-\d+\.mp3$/.test(p)), '趣味试听页不整包缓存')

  // 再次热启动：地区素材同样复用
  const again = []
  await context.route('**/*', route => { again.push(new URL(route.request().url()).pathname); return route.continue() })
  await page.reload()
  await page.waitForSelector('#net.online')
  await page.waitForLoadState('networkidle')
  assert.ok(!again.includes('/art/hunan-title.webp'), '再次热启动复用地区素材')
  await context.close()
  console.log('✓ 冷启动预热启动集，热启动核心与地区素材全走缓存，切地区只补所需、不预取整包语音皮肤引擎后台')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  await lobby()
  await waiting()
  await recovery()
  await cacheReuse()
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  server.close()
}
