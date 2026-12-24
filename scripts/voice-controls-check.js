// node scripts/voice-controls-check.js [--screenshots]
// Test UI behaviour on loopback. No hardware access, music files or live audio.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'

const shots=process.argv.includes('--screenshots')
const sizes=[[1280,720],[844,390],[568,320],[320,568],[390,844]]
const errors=[]
const original=Rooms.prototype.state, prepared=new WeakSet()
Rooms.prototype.state=function(p) {
  const g=p.room?.game
  if (g && !prepared.has(g)) {
    prepared.add(g)
    g.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
  }
  original.call(this,p)
}
const server=createServer({voice:{origin:'http://127.0.0.1'},timings:{bot:120000,turn:120000,win:shots?6500:3500}})
const vc=id=>'[data-vc='+id+']'
let browser

function install({skin,guest}) {
  Object.assign(localStorage,{skin,name:'同桌',variant:'hongzhong',voice:'off',sound:'off',music:'off',
    musicTrack:'folk',musicVolume:50,winDisplay:'simple'})
  // Simulate a rejected autoplay request and a device without processing options.
  window.blocked=guest
  if (guest) navigator.mediaDevices.getSupportedConstraints=()=>({})
  const NativeContext=AudioContext
  window.AudioContext=class extends NativeContext {
    get state() { return blocked?'suspended':super.state }
    resume() { return blocked?Promise.reject(new Error('autoplay')):super.resume() }
  }
  navigator.mediaDevices.getUserMedia=async constraints=>{
    window.requests=(window.requests||0)+1
    window.constraints=constraints
    const ctx=window.micContext??=new NativeContext()
    window.track=ctx.createMediaStreamDestination().stream.getAudioTracks()[0]
    return new MediaStream([track])
  }
  // Control just the analyser reading. The audio track remains silent.
  AnalyserNode.prototype.getFloatTimeDomainData=function(samples) { samples.fill(window.speaking ? .04 : 0) }
}

async function open(skin,guest) {
  const page=await browser.newPage({viewport:{width:844,height:390},hasTouch:true,isMobile:true})
  page.setDefaultTimeout(10000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(install,{skin,guest})
  if (guest) await page.route('**/vendor/three.module.js',route=>route.abort())
  await page.goto('http://127.0.0.1:'+server.address().port)
  await page.waitForSelector('body[data-screen=lobby] #net.online')
  return page
}

async function layout(p,stage,selector,dimensions=sizes) {
  const label=await p.evaluate(()=>localStorage.skin+'-'+(document.querySelector('#board').dataset.renderer||'waiting'))
  for (const [width,height] of dimensions) {
    await p.setViewportSize({width,height})
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const name=[label,stage,width].join('-')
    const blocked=await p.locator(selector).evaluateAll(elements=>elements.filter(el=>{
      const r=el.getBoundingClientRect()
      if (!r.width || !r.height) return false
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
      const dock=document.querySelector('.vc-dock').getBoundingClientRect()
      const overlap=!el.closest('#voice-chat') && r.left<dock.right && r.right>dock.left && r.top<dock.bottom && r.bottom>dock.top
      return overlap || r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight || !el.contains(hit)
    }).map(el=>el.outerHTML.slice(0,90)))
    if (shots) await p.screenshot({path:'.tmp/voice-controls/'+name+'.png',animations:'disabled'})
    assert.deepEqual(blocked,[],name)
  }
  await p.setViewportSize({width:844,height:390})
}

async function speech(p) {
  await p.tap(vc('open'))
  await p.waitForFunction(()=>window.track?.enabled)
  assert.deepEqual(await p.evaluate(()=>constraints),{video:false,audio:{echoCancellation:true,noiseSuppression:true}})
  assert.equal(await p.locator('.vc-badge[data-speaking=true]').count(),0)
  // Keep recorded-track requests pending. Only the real mix gain changes.
  await p.evaluate(async()=>{
    const fetch=window.fetch, connect=AudioNode.prototype.connect
    window.fetch=(url,init)=>/^\/audio\/(folk|table)\.mp3$/.test(url) ?
      new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason))) : fetch(url,init)
    AudioNode.prototype.connect=function(destination,...rest) {
      if (this instanceof GainNode && destination instanceof AudioDestinationNode) window.mix=this.gain
      return connect.call(this,destination,...rest)
    }
    const music=await import('/music.js')
    music.toggleMusic()
    window.speaking=true
  })
  await p.waitForSelector('.vc-badge[data-speaking=true]')
  await p.waitForFunction(()=>mix.value<.07)
  await p.evaluate(async()=>{
    const music=await import('/music.js'), voice=await import('/voice.js')
    music.setMusicVolume(80)
    music.selectTrack('table')
    voice.toggleVoice()
  })
  assert.ok(await p.evaluate(()=>mix.value>0 && mix.value<.10 && localStorage.musicVolume==='80' && localStorage.voice==='on'))
  await p.tap(vc('duck'))
  await p.waitForFunction(()=>mix.value>.33)
  await p.tap(vc('duck'))
  await p.waitForFunction(()=>mix.value<.10)
  await p.evaluate(()=>window.speaking=false)
  await p.waitForFunction(()=>mix.value>.33)
  await p.evaluate(async()=>{
    const music=await import('/music.js'), voice=await import('/voice.js')
    music.toggleMusic()
    voice.toggleVoice()
  })
  assert.deepEqual(await p.evaluate(()=>[localStorage.musicTrack,localStorage.musicVolume,localStorage.voice,track.enabled]),['table','80','off',true])
  for (const hidden of [true,false]) {
    await p.evaluate(value=>{
      Object.defineProperty(document,'hidden',{value,configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
    },hidden)
    await p.waitForSelector('#voice-chat[data-mode=listen]')
    assert.equal(await p.evaluate(()=>track.readyState),'ended')
  }
}

async function touch(p) {
  const box=await p.locator(vc('hold')).boundingBox()
  const touchPoints=[{x:box.x+box.width/2,y:box.y+box.height/2}]
  const session=await p.context().newCDPSession(p)
  for (const type of ['touchCancel','blur','touchEnd']) {
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints})
    await p.waitForFunction(()=>track.enabled && track.readyState==='live')
    if (type==='blur') await p.evaluate(()=>window.dispatchEvent(new Event('blur')))
    else await session.send('Input.dispatchTouchEvent',{type,touchPoints:[]})
    await p.waitForFunction(()=>!track.enabled)
    if (type==='blur') await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  }
  await session.detach()
  assert.equal(await p.locator('#hand .up').count(),0)
}

async function waiting(first,a,b) {
  await first.evaluate(()=>{navigator.mediaDevices.getUserMedia=undefined})
  await first.tap('[data-do=create]')
  const code=await first.innerText('#digits')
  async function join(p) {
    if (p!==first) {
      await p.tap('[data-do=join]')
      await p.fill('#code',code)
      await p.tap('[data-action=join] button')
    }
    const requests=await p.evaluate(()=>window.requests)
    await p.tap(vc('toggle'))
    await p.tap(vc('join'))
    await p.waitForSelector('#voice-chat[data-status=joined]')
    assert.equal(await p.evaluate(()=>window.requests),requests)
  }
  await join(first)
  assert.ok(await first.isDisabled(vc('open')) && await first.isDisabled(vc('push')))
  await join(a)
  await join(b)
  await b.waitForSelector(vc('resume'))
  await b.evaluate(()=>window.blocked=false)
  await b.tap(vc('resume'))
  await b.waitForSelector(vc('resume'),{state:'hidden'})
  for (const option of ['echo','noise']) assert.ok(await b.isDisabled(vc(option)))

  // All three guests have the same name. Muting follows the member when
  // seats shift, but leaving and rejoining the same seat creates a new member.
  const badge=i=>a.locator('#waiting .slot').nth(i).locator('.vc-badge')
  const id=await badge(2).getAttribute('data-member')
  const muted=vc('mute')+'[data-member="'+id+'"]'
  assert.deepEqual(await a.locator('.vc-peer strong').allTextContents(),['同桌','同桌'])
  await a.tap(muted)
  assert.equal(await badge(2).getAttribute('title'),'已屏蔽')
  await first.tap(vc('close'))
  await first.tap('#waiting [data-do=leave]')
  await a.waitForSelector('#waiting .slot:first-child .game-logo')
  assert.equal(await badge(1).getAttribute('data-member'),id)
  assert.equal(await badge(1).getAttribute('title'),'已屏蔽')
  assert.equal(await a.getAttribute(muted,'aria-pressed'),'true')
  await first.close()

  await b.evaluate(()=>{
    const media=navigator.mediaDevices
    const capture=media.getUserMedia
    media.getUserMedia=options=>new Promise(resolve=>{
      window.allow=()=>{media.getUserMedia=capture;resolve(capture(options))}
    })
  })
  await b.tap(vc('open'))
  await b.waitForFunction(()=>!!window.allow)
  await b.tap(vc('close'))
  await b.tap('#waiting [data-do=leave]')
  await b.waitForSelector('body[data-screen=lobby]')
  await b.evaluate(()=>window.allow())
  await b.waitForFunction(()=>track.readyState==='ended')
  await a.waitForSelector(muted,{state:'detached'})
  await join(b)
  await a.waitForSelector(vc('mute')+'[aria-pressed=false]')
  assert.notEqual(await badge(1).getAttribute('data-member'),id)
  assert.notEqual(await badge(1).getAttribute('title'),'已屏蔽')
  console.log('✓ 无麦克风只听、同名换座保留屏蔽、新成员不继承、离桌后迟到授权立即释放')
}

async function run(skin) {
  const [first,a,b]=await Promise.all([open(skin,false),open(skin,false),open(skin==='classic'?'spring':'classic',true)])
  const both=fn=>Promise.all([a,b].map(fn))
  await waiting(first,a,b)
  await speech(a)
  console.log('✓ 只听、恢复播放、设备选项、切歌与音量衰减、报牌开关、后台停麦')
  const dock='.vc-dock button'
  await both(async p=>{
    await p.tap(vc('push'))
    await layout(p,'room',dock+',header button,#waiting button')
  })
  await a.tap('[data-do=fillBots]')
  await a.tap('#modal [type=submit]')
  await a.waitForSelector('#board[data-renderer=webgl]')
  await b.waitForSelector('#board[data-renderer=canvas]')
  await touch(a)
  await both(async p=>{
    await layout(p,'table',dock+',header button,#seats button,#hand button,#controls button,[data-do=log],[data-do=trustee]')
    assert.equal(await p.locator('#seats .vc-badge').count(),2)
    await p.tap(vc('toggle'))
    await layout(p,'controls','#vc-panel button,#vc-panel input')
    await p.tap(vc('open'))
    await p.tap(vc('close'))
  })
  await a.tap('[data-do=hu]')
  await both(async p=>{
    await p.waitForSelector('#win-panel')
    await layout(p,'win',dock,[[844,390],[320,568]])
    await p.tap(vc('stop'))
    await p.tap(vc('toggle'))
    await p.waitForSelector('#win-panel')
    await p.tap(vc('push'))
    await p.waitForSelector('#results [data-do=again]')
    await layout(p,'results',dock+',#results button')
    assert.equal(await p.locator('#results .vc-badge').count(),2)
  })
  await a.tap(vc('toggle'))
  await a.tap(vc('leave'))
  await a.waitForSelector('#voice-chat[data-status=idle]')
  await both(p=>p.tap('#results [data-do=again]'))
  await a.waitForSelector('#hand .tile')
  assert.ok(await a.isVisible('#voice-chat[data-status=idle]'))
  assert.ok(await b.isVisible('#voice-chat[data-status=joined][data-mode=push]'))
  await both(p=>p.close())
  console.log('✓ '+skin+' 房主和异肤牌友，WebGL 与 Canvas、横竖屏、触控取消、胡牌关麦、结算退话及续局')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser=await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  await run('classic')
  await run('spring')
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  server.close()
}
