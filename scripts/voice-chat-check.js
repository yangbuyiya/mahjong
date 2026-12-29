// npm run test:voice-chat [-- --screenshots] — private loopback test only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { fakePulse, installMeter } from './voice-chat-fixture.js'
import { runtimeAdmin } from './runtime-admin.js'

const errors=[], states=new Map(), inbox=new Map(), shots=process.argv.includes('--screenshots')
const folder=await mkdtemp(join(tmpdir(),'mahjong-talk-'))
const dbPath=join(folder,'test.sqlite')
const server=createServer({
  voice:{origin:'http://127.0.0.1'},
  accounts:{dbPath,sendCode:async({email,code})=>inbox.set(email,code)},
  timings:{bot:90000,turn:180000,win:450},
})
const original=Rooms.prototype.state, fixed=new WeakSet()
// Deterministic opening win for the host. No test routes on the production server.
Rooms.prototype.state=function(p) {
  const g=p.room?.game
  if (g && !fixed.has(g)) {
    fixed.add(g)
    g.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
    g.wall.splice(-2,2,0,27)
  }
  original.call(this,p)
}

let browser,url,pulse
const vc=(p,id)=>p.locator('[data-vc="'+id+'"]')
async function show(p) {
  if (!await p.isVisible('#vc-panel')) await vc(p,'toggle').click()
}
async function hide(p) {
  if (await p.isVisible('#vc-panel')) await vc(p,'close').click()
}
async function shot(p,name) {
  if (shots) await p.screenshot({path:'.tmp/voice-chat/'+name+'.png',animations:'disabled'})
}
const signed=new Map()
async function open(index,width,height,account,login=false) {
  const p=await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:width<1000})
  p.setDefaultTimeout(12000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('websocket',ws=>ws.on('framereceived',({payload})=>{
    const msg=JSON.parse(payload)
    if(msg.type==='state') states.set(p,msg)
  }))
  if (account) {
    const email=account+'@voice.example.test',password='voice-test-only'
    const post=async (key,data)=>{
      const res=await p.request.post(url+'/api/account/'+key,{headers:{origin:url},data})
      const json=await res.json()
      assert.ok(res.ok(),json.error)
      return json.user
    }
    if (!login) await post('code',{email,purpose:'register'})
    const user=login ? await post('login',{email,password}) :
        await post('register',{email,password,code:inbox.get(email),name:'牌友'})
    signed.set(p,user.uid)
  }
  await p.addInitScript(installMeter,{...pulse,index,skin:index%2?'spring':'classic'})
  await p.goto(url)
  await p.waitForSelector('#net.online',{state:'attached'})
  if (!login) assert.equal(await p.evaluate(()=>performance.getEntriesByType('resource').some(r=>r.name.includes('/voice-chat/'))),false)
  return p
}
async function enter(p,code) {
  await p.click('[data-do=join]')
  await p.fill('#code',code)
  await p.click('[data-action=join] button')
  await vc(p,'toggle').waitFor()
}
async function call(p) {
  await show(p)
  await p.evaluate(()=>meter.observe=true)
  await vc(p,'join').click()
  await p.waitForSelector('#voice-chat[data-status=joined][data-mode=listen]')
}
async function mode(p,id) {
  await show(p)
  await vc(p,id).click()
  await p.waitForSelector('#voice-chat[data-mode='+id+']')
}
async function hears(p,expected,timeout=9000) {
  try { await p.waitForFunction(ids=>meter.hears(ids),expected,{timeout}) }
  catch (e) {
    console.error('播放检查失败',expected,await p.evaluate(()=>({
      peaks:meter.peaks?.(),audio:meter.output?.state,pcs:meter.pcs.map(pc=>[pc.connectionState,pc.signalingState]),
      messages:meter.messages.slice(-16),errors:meter.errors,ui:document.querySelector('#voice-chat')?.innerText
    })))
    throw e
  }
}
async function loginPair(a,b) {
  await a.click('header [data-do=friends]')
  await a.locator('.pal-tabs [data-page="1"]').click()
  await a.fill('.pal-search input',String(signed.get(b)))
  await a.click('.pal-search button')
  await a.click('[data-social=request]')
  await a.waitForSelector('.pal-message:text("好友申请已发送")')
  await a.click('#modal [data-do=close]')
  await b.click('header [data-do=friends]')
  await b.locator('.pal-tabs [data-page="2"]').click()
  await b.click('[data-social=approve]')
  await b.waitForSelector('[data-social=approve]',{state:'detached'})
  await b.click('#modal [data-do=close]')
}
async function main() {
  const a=await open(0,1280,720,'alpha')
  const b=await open(1,844,390,'beta')
  await loginPair(a,b)
  await a.route('**/voice-chat/panel.js',route=>route.abort(),{times:1})
  await a.route('**/voice-chat/audio.js',route=>route.abort(),{times:1})
  await a.tap('[data-do=create]')
  await a.click('#voice-reload')
  const code=await a.innerText('#digits')
  await show(a)
  await shot(a,'consent')
  await hide(a)
  assert.deepEqual(await a.evaluate(()=>[meter.tickets,meter.requests,meter.pcs.length]),[0,0,0])
  await a.locator('.invite-seat').first().click()
  await a.click('[data-social=invite]:enabled')
  await b.click('.invitation [data-social=accept]')
  await Promise.all([a,b].map(call))
  await a.waitForSelector('[data-vc=mute]')
  assert.equal(await b.evaluate(()=>meter.requests),0)
  await shot(a,'waiting')
  await b.evaluate(()=>meter.denied=true)
  await show(b)
  await vc(b,'open').click()
  await b.waitForSelector('.vc-error:text("麦克风权限")')
  await b.evaluate(()=>meter.denied=false)
  await mode(a,'open')
  await hears(b,[0])
  await mode(b,'open')
  await Promise.all([hears(a,[1]),hears(b,[0])])
  console.log('✓ 加载重试、邀请入座、只听免授权、拒绝后重试及双向音频')
  await mode(a,'listen')
  await hears(b,[])
  await a.evaluate(()=>meter.hold=true)
  await mode(a,'push')
  const hold=vc(a,'hold')
  await hold.focus()
  await a.keyboard.down('Space')
  await a.waitForFunction(()=>!!meter.release)
  await a.keyboard.up('Space')
  await a.evaluate(()=>{meter.hold=false;meter.release()})
  await a.waitForFunction(()=>meter.tracks.length===2 && meter.tracks.every(t=>t.readyState==='ended'))
  await hears(b,[])
  const box=await hold.boundingBox()
  await a.mouse.move(box.x+box.width/2,box.y+box.height/2)
  await a.mouse.down()
  await hears(b,[0])
  await a.mouse.move(1,1)
  await hears(b,[])
  await a.mouse.up()
  await hold.focus()
  await a.keyboard.down('Space')
  await hears(b,[0])
  await a.keyboard.up('Space')
  await hears(b,[])
  assert.match(await vc(a,'toggle').getAttribute('aria-label'),/待命/)
  await show(a)
  assert.match(await a.innerText('.vc-hint'),/只听.*释放/)
  await mode(a,'listen')
  await a.waitForFunction(()=>meter.tracks.every(t=>t.readyState==='ended'))
  await mode(a,'open')
  await hears(b,[0])
  await a.evaluate(()=>meter.tracks.at(-1).dispatchEvent(new Event('ended')))
  await a.waitForSelector('#voice-chat[data-mode=listen]')
  await hears(b,[])
  await mode(a,'open')
  console.log('✓ 迟到授权、滑出、键盘松开、设备中断均停发')
  const c=await open(2,568,320)
  const d=await open(3,390,844)
  await enter(c,code)
  await enter(d,code)
  const all=[a,b,c,d]
  await Promise.all(all.map(p=>p.waitForSelector('#hand .tile')))
  await Promise.all([c,d].map(call))
  await Promise.all([c,d].map(p=>mode(p,'open')))
  const ids=[0,1,2,3]
  const check=pages=>Promise.all(pages.map((p,i)=>hears(p,ids.filter(n=>n!==i))))
  await check(all)
  for (const p of all) assert.equal(await p.evaluate(()=>meter.pcs.filter(pc=>pc.connectionState==='connected').length),3)
  await show(a)
  await shot(a,'talking')
  const mute=a.locator('[data-vc=mute][data-member="'+states.get(b).players[1].memberId+'"]')
  await mute.click()
  await hears(a,[2,3])
  await hears(c,[0,1,3])
  await vc(a,'volume').evaluate(el=>{el.value=0;el.dispatchEvent(new Event('input'))})
  await hears(a,[])
  await vc(a,'volume').evaluate(el=>{el.value=72;el.dispatchEvent(new Event('input'))})
  await hears(a,[2,3])
  await mute.click()
  await check(all)
  await Promise.all(all.map(hide))
  console.log('✓ 四种测试音全互连、无本机回放、每端三条连接、定向静音及音量')
  // Close only the original A-B transport. Emit the failure that would
  // normally follow ICE inactivity, without waiting for the OS timeout.
  await Promise.all([a,b].map(p=>p.evaluate(()=>{
    const pc=meter.pcs[0]
    pc.close()
    Object.defineProperty(pc,'connectionState',{value:'failed'})
    pc.onconnectionstatechange()
  })))
  await Promise.all([hears(c,[0,1,3]),hears(d,[0,1,2])])
  await Promise.all([a,b].map(p=>p.waitForFunction(()=>meter.pcs.length>3)))
  await check(all)
  for (const p of all) {
    const counts=await p.evaluate(()=>[meter.pcs.length,meter.pcs.filter(pc=>pc.signalingState!=='closed').length])
    assert.deepEqual(counts,[p===a || p===b?4:3,3])
  }
  console.log('✓ 单对音频链路断开时仅重建这一对，其余五条连接持续可用')
  await finish(all,check)
}
async function finish(all,check) {
  const [a,b,c,d]=all
  await c.evaluate(()=>{meter.dropRenew=true;meter.started=performance.now()})
  await c.waitForFunction(()=>meter.tracks.every(t=>t.readyState==='ended'),null,{timeout:11500})
  assert.ok(await c.evaluate(()=>performance.now()-meter.started<10500))
  await c.evaluate(()=>meter.dropRenew=false)
  await c.waitForSelector('#voice-chat[data-status=joined][data-mode=listen]')
  await mode(c,'open')
  await check(all)
  await c.evaluate(()=>meter.game.close())
  await c.waitForSelector('#voice-chat[data-status=joined][data-mode=listen]')
  await mode(c,'open')
  await check(all)
  await hide(c)
  const before=states.get(a)
  const phone=await open(0,844,390,'alpha',true)
  await phone.click('[data-takeover=yes]')
  await phone.waitForSelector('#hand .tile')
  await a.waitForSelector('body[data-screen=lobby]')
  assert.equal(states.get(phone).deadline,before.deadline)
  assert.deepEqual(states.get(phone).game.hand,before.game.hand)
  await hears(b,[2,3])
  await a.waitForFunction(()=>meter.tracks.every(t=>t.readyState==='ended') && meter.pcs.every(c=>c.signalingState==='closed'))
  await phone.waitForSelector('#voice-chat[data-status=idle]')
  await call(phone)
  await mode(phone,'open')
  await hide(phone)
  const active=[phone,b,c,d]
  await check(active)
  await a.reload()
  await a.waitForSelector('body[data-screen=lobby] #net.online')
  await check(active)
  console.log('✓ 短断线重验只听、手机接管、旧端断音和刷新不反抢')
  for (const round of [1,2]) {
    await phone.click('[data-do=hu]')
    await Promise.all(active.map(p=>p.waitForSelector('#results [data-do=again]')))
    await check(active)
    assert.equal(states.get(b).series.history.length,round)
    if(round===1) {
      await shot(b,'settled')
      await Promise.all(active.map(p=>p.click('#results [data-do=again]')))
      await phone.waitForSelector('[data-do=hu]')
      await check(active)
    }
  }
  const result=await phone.request.get(url+'/api/account/history')
  assert.equal((await result.json()).stats.count,2)
  await show(b)
  await vc(b,'leave').click()
  await hears(phone,[2,3])
  assert.equal(states.get(b).screen,'game')
  await Promise.all(active.map(p=>p.click('#results [data-do=leave]')))
  await Promise.all(active.map(p=>p.waitForSelector('body[data-screen=lobby]')))
  for (const p of active) {
    await p.waitForFunction(()=>meter.tracks.every(t=>t.readyState==='ended') && meter.pcs.every(pc=>pc.signalingState==='closed'))
    assert.deepEqual(await p.evaluate(()=>meter.errors),[])
  }
  const db=new DatabaseSync(dbPath,{readOnly:true})
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM game_settlements').get().n,2)
    await backup(db,join(folder,'snapshot.sqlite'))
    for (const table of ['history','game_rooms','game_snapshots','game_seats','game_series']) {
      const rows=db.prepare('SELECT * FROM '+table).all()
      assert.doesNotMatch(JSON.stringify(rows),/voiceRoom|voiceTicket|iceServers|fingerprint:|candidate:/)
    }
  } finally {db.close()}
  console.log('✓ 结算、原桌续局、退话不退桌、散桌释放和战绩去重')
  await operatorCheck(phone,b)
}

async function operatorCheck(host,guest) {
  const operator=await runtimeAdmin(url,dbPath,email=>inbox.get(email))
  await guest.click('[data-do=match]')
  await guest.waitForSelector('body[data-screen=queue]')
  await operator.save({rounds:8,turnSeconds:15,matchEnabled:false})
  await guest.waitForSelector('body[data-screen=lobby] [data-do=match]:disabled')
  await host.click('[data-do=create]')
  await host.waitForSelector('#digits')
  assert.equal(states.get(host).series.seconds,15)
  assert.equal(states.get(host).series.length,8)
  await enter(guest,await host.innerText('#digits'))
  const pair=[host,guest]
  await Promise.all(pair.map(call))
  await Promise.all(pair.map(p=>mode(p,'open')))
  await Promise.all([hears(host,[1]),hears(guest,[0])])
  await mode(guest,'listen')
  await guest.evaluate(()=>{meter.hold=true; meter.release=null})
  await mode(guest,'open')
  await guest.waitForFunction(()=>!!meter.release)
  const tracks=await guest.evaluate(()=>meter.tracks.length)
  const tickets=await Promise.all(pair.map(p=>p.evaluate(()=>meter.tickets)))
  await operator.toggle(false)
  await Promise.all(pair.map(p=>p.waitForSelector('#voice-chat',{state:'detached'})))
  await guest.evaluate(()=>{meter.hold=false; meter.release()})
  await guest.waitForFunction(n=>meter.tracks.length===n+1,tracks)
  for (const p of pair) {
    assert.ok(await p.evaluate(()=>meter.tracks.every(t=>t.readyState==='ended') &&
      meter.pcs.every(pc=>pc.signalingState==='closed') && meter.game.readyState===1))
  }
  await operator.toggle(true)
  await Promise.all(pair.map(p=>p.waitForSelector('#voice-chat[data-status=idle]')))
  await guest.waitForTimeout(1050)
  assert.deepEqual(await Promise.all(pair.map(p=>p.evaluate(()=>meter.tickets))),tickets)
  await Promise.all(pair.map(call))
  assert.equal((await operator.read('voice')).participants,2)
  await operator.toggle(false)
  await Promise.all(pair.map(p=>p.waitForSelector('#voice-chat',{state:'detached'})))
  await host.click('[data-do=fillBots]')
  await host.click('form[data-action=fillBots] button.jade')
  await host.click('[data-do=hu]')
  await Promise.all(pair.map(p=>p.waitForSelector('#results [data-do=again]:enabled')))
  await Promise.all(pair.map(p=>p.click('#results [data-do=leave]')))
  await host.click('[data-do=practice]')
  await host.waitForSelector('[data-do=hu]')
  await operator.save({matchEnabled:true,practiceEnabled:false})
  await host.click('[data-do=hu]')
  await host.waitForSelector('#results [data-do=again]:disabled')
  await operator.save({practiceEnabled:true})
  await host.waitForSelector('#results [data-do=again]:enabled')
  assert.equal(states.get(host).game.phase,'over')
  console.log('✓ 后台清队、8 局 15 秒、双向音频停话、迟到授权回收、手动只听重入、停话期间开局结算、练习再开限制')
}

try {
  if (shots) await mkdir('.tmp/voice-chat',{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  url='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({channel:process.argv.includes('--edge')?'msedge':'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader',
    '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']})
  console.log('浏览器',browser.version())
  const source=await browser.newPage()
  await source.goto(url)
  pulse=await fakePulse(source)
  await source.close()
  await main()
  assert.deepEqual(errors,[])
} catch (e) {
  if (errors.length) console.error(errors)
  if (shots) for (const [i,p] of [...states.keys()].entries()) if(!p.isClosed()) await shot(p,'error-'+i)
  throw e
} finally {
  Rooms.prototype.state=original
  await browser?.close()
  await new Promise(resolve=>server.close(resolve))
  await rm(folder,{recursive:true,force:true,maxRetries:3})
}
