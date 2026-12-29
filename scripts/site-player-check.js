// node scripts/site-player-check.js [--screenshots]
// Local static files and real two-player voice. Only the scheduled site stream
// and synthetic login responses are controlled by the test browser.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { installMeter } from './voice-chat-fixture.js'

const errors=[]
const server=createServer({voice:{origin:'http://127.0.0.1'},timings:{bot:90000,turn:180000}})
let browser,url
const desktop={width:1366,height:768}, portrait={width:360,height:780}, landscape={width:844,height:390}
const mode=(phase='open',expectedAt=Date.now()+3600000)=>({phase,version:1,
  message:phase==='open'?'':'正在升级牌桌服务，感谢耐心等待。',expectedAt:phase==='open'?null:expectedAt})
const item=(id,opts={})=>({id,edition:1,kind:'general',title:'公告 '+id,body:'第一行\n第二行 <img src="unsafe"> https://example.test/',
  startAt:Date.now()-2000,endAt:null,lobby:true,table:false,popup:false,...opts})
const snapshot=(seq,announcements=[],state=mode(),more={})=>({seq,now:Date.now(),mode:state,announcements,...more})
const update=(...args)=>({type:'siteUpdate',site:snapshot(...args)})
const visible=(p,selector)=>p.locator(selector).first().waitFor()
const hidden=(p,selector)=>p.locator(selector).first().waitFor({state:'hidden'})
const read=p=>visible(p,'#site-read[open]')
const dismiss=p=>p.click('#site-read .jade')
async function shot(p,name) {
  if (process.argv.includes('--screenshots')) await p.screenshot({path:'.tmp/site/'+name+'.png',animations:'disabled'})
}
async function hit(p,q) {
  assert.deepEqual(await p.locator(q).evaluateAll(nodes=>nodes.filter(node=>{
    const b=node.getBoundingClientRect()
    return b.x<0 || b.y<0 || b.right>innerWidth || b.bottom>innerHeight ||
      !node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
  }).map(n=>n.textContent)),[],q)
}
function watch(p) {
  p.setDefaultTimeout(30000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if (/^https?:/.test(r.url()) && (!r.url().startsWith(url+'/') || r.url().includes('unsafe'))) errors.push(r.url())})
}

// Use synthetic accounts and an in-process WebSocket route to control races,
// batches, missed packets and server restarts without a persistent database.
async function mock({ctx,viewport=desktop,items=[],state=mode(),room='',blocked=false,first={},uid}={}) {
  const p=ctx?await ctx.newPage():await browser.newPage({viewport,isMobile:viewport!==desktop,hasTouch:viewport!==desktop})
  watch(p)
  const f={p,items,state,uid,connections:0,sent:[],seq:0}
  await p.addInitScript(blocked=>{
    if (blocked) {
      for (const k of ['localStorage','sessionStorage','indexedDB']) {
        Object.defineProperty(window,k,{configurable:true,get:()=>{throw new DOMException('denied','SecurityError')}})
      }
    }
  },blocked)
  await p.route('**/api/account/*',async route=>{
    f.uid=route.request().url().endsWith('/login')?(f.lastUid=(f.lastUid??1001)+1):null
    await route.fulfill({json:{ok:true}})
  })
  await p.routeWebSocket(/\/ws$/,ws=>{
    f.ws=ws
    f.connections++
    f.seq=0
    f.send=msg=>ws.send(JSON.stringify(msg))
    f.lobby=()=>f.send({type:'state',screen:'lobby',name:f.uid?'测试牌友':'临时游客',now:Date.now()})
    f.push=(items=f.items,state=f.state,more={})=>{
      f.items=items
      f.state=state
      f.send(update(++f.seq,items,state,more))
    }
    ws.onMessage(payload=>{
      const msg=JSON.parse(payload)
      f.sent.push(msg)
      if (msg.type==='hello') {
        if (f.refuse) return ws.close({code:1013})
        const site=snapshot(++f.seq,f.items,f.state,first)
        const user=f.uid?{uid:f.uid,name:'测试牌友',email:'local@example.test'}:null
        if (f.state.phase==='maintenance') {
          f.send({type:'welcome',site})
          f.send({type:'state',screen:'lobby'})
        } else {
          f.send({type:'welcome',site,token:'test-session',user,accounts:true})
          f.lobby()
        }
      }
      if (msg.type==='ping') f.send({type:'pong'})
      if (msg.type==='siteSync') f.push()
    })
  })
  await p.goto(url+room)
  await visible(p,f.state.phase==='maintenance'?'#maintenance':'body[data-screen=lobby]')
  return f
}

async function entryGates() {
  const entries={version:2,createEnabled:true,matchEnabled:false,practiceEnabled:true}
  const f=await mock({first:{entries}})
  const {p}=f
  await visible(p,'[data-do=match]:disabled')
  assert.ok(await p.isEnabled('[data-do=practice]'))
  f.push([],mode(),{entries:{...entries,version:3,matchEnabled:true,practiceEnabled:false},parts:2,part:0})
  await visible(p,'[data-do=practice]:disabled')
  f.push([],mode('preparing'),{entries})
  await visible(p,'[data-do=create]:disabled')
  f.send(update(f.seq-1,[],mode(),{entries:{...entries,version:3,matchEnabled:true,practiceEnabled:false},parts:2,part:1}))
  assert.ok(await p.isDisabled('[data-do=practice]'))
  f.push([],mode(),{entries})
  await visible(p,'[data-do=practice]:enabled')
  assert.ok(await p.isDisabled('[data-do=match]'))
  assert.ok(await p.isEnabled('[data-do=create]'))
  assert.ok(f.sent.every(m=>['hello','ping','siteSync'].includes(m.type)))
  await p.close()
  console.log('✓ 同阶段切换入口、旧分批失效、准备取消后保留独立限制，不重放排队请求')
}

async function banners() {
  const a=item('签到',{title:'午间活动',kind:'update'}),b=item('周末',{title:'周末约局时间提醒'})
  const f=await mock({items:[a],first:{parts:2,part:0}})
  const {p}=f
  assert.ok(await p.isHidden('#site-roll'))
  f.send(update(f.seq,[b],f.state,{parts:2,part:1}))
  await visible(p,'#site-roll')
  assert.equal(await p.innerText('#site-title span'),a.title)
  await p.locator('#site-title span').filter({hasText:b.title}).waitFor()
  await p.emulateMedia({reducedMotion:'reduce'})
  await p.focus('#site-next')
  await p.keyboard.press('Enter')
  assert.equal(await p.innerText('#site-title span'),a.title)
  await p.focus('#site-title')
  await p.keyboard.press('Enter')
  await read(p)
  assert.equal(await p.textContent('#site-read article'),a.body)
  assert.equal(await p.locator('#site-read article *').count(),0)
  await shot(p,'reader')
  f.push([])
  await hidden(p,'#site-read')
  f.send(update(1,[b]))
  await hidden(p,'#site-roll')
  f.push([b],mode(),{part:0,parts:2})
  f.items=[a,b]
  await visible(p,'#site-roll')
  assert.equal(f.sent.filter(m=>m.type==='siteSync').length,1)
  await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await p.waitForTimeout(200)
  assert.equal(f.sent.filter(m=>m.type==='siteSync').length,2)
  for (const v of [desktop,portrait,landscape,{width:568,height:320}]) {
    await p.setViewportSize(v)
    await hit(p,'#site-roll button,#lobby .choices button')
    await shot(p,'lobby-'+v.width)
  }
  await p.waitForTimeout(5600)
  assert.equal(await p.innerText('#site-title span'),a.title,'减少动态效果应停止自动轮播')
  f.push([item('短期',{endAt:Date.now()+700})])
  await p.click('#site-title')
  await read(p)
  await hidden(p,'#site-read')
  assert.ok(await p.isHidden('#site-roll'))
  assert.ok(f.sent.every(m=>['hello','ping','siteSync'].includes(m.type)))
  await p.close()
  console.log('✓ 首批等待、缺批重取、乱序丢弃、前台同步、轮播与减动、键盘、纯文本、撤回到期和多视口')
}

async function popups() {
  const a=item('版本一',{popup:true,lobby:false}),b={...a,edition:2,title:'更正内容'}
  const ctx=await browser.newContext({viewport:desktop})
  const pair=await Promise.all([mock({ctx}),mock({ctx})])
  for (const f of pair) f.push([a])
  await Promise.race(pair.map(({p})=>read(p)))
  await pair[0].p.waitForTimeout(350)
  const showing=await Promise.all(pair.map(({p})=>p.isVisible('#site-read')))
  assert.equal(showing.filter(Boolean).length,1)
  const f=pair[showing.indexOf(true)],{p}=f
  await dismiss(p)
  await p.reload()
  await visible(p,'#net.online')
  await p.waitForTimeout(300)
  assert.ok(await p.isHidden('#site-read'))
  await p.evaluate(()=>{
    window.sockets=[]
    window.WebSocket=class extends WebSocket {constructor(...args){super(...args);sockets.push(this)}}
  })
  for (let i=0;i<2;i++) {
    await p.click('[data-do=account]')
    await p.fill('[name=email]','player@example.test')
    await p.fill('[name=password]','local-only-fixture')
    await p.click('[data-account-submit]')
    await visible(p,'[data-do=account]:has-text("我的")')
    await p.waitForTimeout(300)
    assert.ok(await p.isHidden('#site-read'))
    await p.click('[data-do=account]')
    await p.click('[data-account-logout]')
    await visible(p,'[data-do=account]:has-text("账号")')
  }
  await p.click('[data-do=account]')
  await visible(p,'.account-panel')
  f.push([b])
  await p.waitForTimeout(300)
  assert.ok(await p.isHidden('#site-read'))
  f.push([])
  await p.click('#modal .close')
  await hidden(p,'#notice.show')
  assert.ok(await p.isHidden('#site-read'))
  f.push([b,item('下一条',{popup:true})])
  await read(p)
  assert.equal(await p.innerText('#site-headline'),b.title)
  await dismiss(p)
  await read(p)
  assert.match(await p.innerText('#site-headline'),/下一条/)
  f.items=[]
  await f.ws.close()
  await hidden(p,'#site-read')
  await visible(p,'#net.online')
  await p.evaluate(msg=>sockets.at(-2).dispatchEvent(new MessageEvent('message',{data:JSON.stringify(msg)})),update(99,[a]))
  await p.waitForTimeout(300)
  assert.ok(await p.isHidden('#site-read'))
  assert.ok(await p.isHidden('#site-roll'))
  await ctx.close()
  for (const blocked of [false,true]) {
    const f=await mock({items:[a],blocked,room:'?room=123456'})
    const {p}=f
    await visible(p,'#code')
    assert.ok(await p.isHidden('#site-read'))
    await p.click('#modal .close')
    await read(p)
    await dismiss(p)
    f.push([a])
    await p.waitForTimeout(300)
    assert.ok(await p.isHidden('#site-read'))
    await p.close()
  }
  console.log('✓ 双标签竞争、刷新、访客登录与换号、公布更正版、账号操作中撤回、逐条展示、断线与旧连接、邀请优先及禁用存储')
}

async function maintenance() {
  const f=await mock({viewport:portrait,uid:2001,room:'?room=123456'})
  const {p}=f
  await visible(p,'#code')
  f.push([item('测试')],mode('preparing'))
  await hidden(p,'#modal')
  await visible(p,'#site-prepare')
  assert.equal(await p.locator('.choices button:disabled').count(),4)
  await hit(p,'#site-prepare,#site-title,.lobby-personal button:not([hidden])')
  await shot(p,'preparing-mobile')
  await p.click('[data-do=account]')
  await visible(p,'.account-card')
  const when=Date.UTC(2026,11,23,8,30)
  f.push([],mode('maintenance',when),{now:when-600})
  await visible(p,'#maintenance')
  await hidden(p,'#modal,header,#lobby,#waiting,#table,#invitations,#notice,#lost,#site-banners')
  assert.equal(await p.evaluate(()=>sessionStorage.getItem('session')),null)
  assert.match(await p.innerText('#maintenance strong'),/北京时间.*16:30/)
  await visible(p,'#maintenance strong:text("维护仍在进行")')
  f.push([item('正式维护屏蔽',{popup:true})],mode('maintenance'))
  await p.waitForTimeout(200)
  assert.doesNotMatch(await p.innerText('body'),/正式维护屏蔽|账号|测试牌友|临时游客/)
  await shot(p,'maintenance-mobile')
  f.refuse=true
  await f.ws.close()
  await visible(p,'#maintenance small:text("正在重连")')
  await p.waitForTimeout(2350)
  assert.ok(f.connections>=2 && f.connections<=3,'断线应退避')
  f.refuse=false
  await visible(p,'#maintenance small:text("已连接")')
  const before=f.connections
  const after=item('恢复后仍有效',{popup:true})
  f.push([after],mode())
  await read(p)
  assert.equal(await p.innerText('#site-headline'),after.title)
  await dismiss(p)
  await visible(p,'[data-do=account]:has-text("我的")')
  assert.equal(f.connections,before+1)
  assert.equal(f.sent.filter(m=>m.type==='hello').at(-1).token,null)
  assert.ok(f.sent.every(m=>['hello','ping','siteSync'].includes(m.type)))
  await p.close()
  const guest=await mock({state:mode('maintenance'),room:'?room=654321'})
  await shot(guest.p,'maintenance')
  guest.state=mode()
  await guest.ws.close()
  await visible(guest.p,'#net.online')
  assert.equal(guest.connections,2)
  assert.equal(await guest.p.evaluate(()=>location.search),'')
  assert.ok(await guest.p.isHidden('dialog[open]'))
  assert.ok(await guest.p.isVisible('[data-do=account]:has-text("账号")'))
  await guest.p.close()
  const retry=await mock({state:mode('maintenance')})
  retry.refuse=true
  retry.push([],mode())
  await visible(retry.p,'#maintenance h2:text("正在进入大厅")')
  await visible(retry.p,'#maintenance small:text("正在重连")')
  retry.refuse=false
  await visible(retry.p,'#net.online')
  await hidden(retry.p,'#maintenance')
  await retry.p.close()
  console.log('✓ 邀请与账号面板清理、正式维护隔离、北京时间、超期、断网退避与恢复、有效账号和游客均只重连一次')
}

async function atTable() {
  // The existing voice fixture creates local audio buffer tracks, with no
  // microphone or network media source. Real peers, seats and game commands.
  async function player(viewport,index) {
    const p=await browser.newPage({viewport,hasTouch:true,isMobile:!!index})
    watch(p)
    const samples=Array.from({length:2048},(_,i)=>.2*Math.sin(i*Math.PI/32))
    await p.addInitScript(installMeter,{samples,hz:750,index,skin:'classic'})
    await p.addInitScript(()=>{
      localStorage.voice='on'
      window.calls=0
      const start=AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start=function(...args) {
        if (args[2]) window.calls++
        start.apply(this,args)
      }
    })
    await p.goto(url)
    await visible(p,'#net.online')
    return p
  }
  async function inject(p,...messages) {
    await p.evaluate(messages=>{
      for (const msg of messages) meter.game.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(msg)}))
    },messages)
  }
  const a=await player(desktop,0), b=await player(portrait,1)
  const both=action=>Promise.all([a,b].map(action))
  await a.click('[data-do=create]')
  const code=await a.innerText('#digits')
  await b.click('[data-do=join]')
  await b.fill('#code',code)
  await b.click('[data-action=join] button')
  await both(async p=>{
    await p.click('[data-vc=toggle]')
    await p.evaluate(()=>meter.observe=true)
    await p.click('[data-vc=join]')
    await visible(p,'#voice-chat[data-status=joined]')
    await p.click('[data-vc=open]')
    await visible(p,'#voice-chat[data-mode=open]')
    await p.click('[data-vc=close]')
  })
  await a.click('[data-do=fillBots]')
  await a.click('[data-action=fillBots] .jade')
  await both(async(p,i)=>{
    await visible(p,'#hand .tile')
    await p.waitForFunction(i=>meter.hears([1-i]),i)
  })
  await a.locator('#hand .tile:enabled').first().click()
  await a.focus('[data-do=discard]')
  await b.focus('[data-do=trustee]')
  const short=item('仅本局',{popup:true,table:true,endAt:Date.now()+3500})
  const regular=item('牌桌公告',{lobby:false,table:true})
  await both(async(p,i)=>{
    await p.evaluate(()=>{window.timerBefore=document.querySelector('#timer');window.focusBefore=document.activeElement})
    await inject(p,update(2,[short,regular]),{type:'roomNotice',code,round:1,text:'本桌通知'})
    await visible(p,'#site-toggle')
    await visible(p,'#notice.show:text("房间通知 · 本桌通知")')
    assert.ok(await p.evaluate(()=>document.activeElement===focusBefore && document.querySelector('#timer')===timerBefore))
    assert.ok(await p.isHidden('dialog[open]'))
    assert.equal(await p.evaluate(()=>calls),0)
    await hit(p,'#site-toggle,#hand button,#controls button,.vc-dock button:not([hidden])')
    await p.click('#site-toggle')
    assert.match(await p.innerText('#site-list'),/牌桌公告/)
    assert.equal(await p.locator('#site-list img,#site-list a').count(),0)
    await shot(p,'table-'+(i?'mobile':'desktop'))
    await p.click('#site-toggle')
    await inject(p,update(3,[short,regular],mode('preparing')))
    await visible(p,'#site-toggle:text("准备维护")')
    assert.ok(await p.evaluate(()=>meter.tracks[0].readyState==='live' && meter.tickets===1))
    await inject(p,update(4,[short,regular]))
    await p.waitForFunction(i=>meter.hears([1-i]),i)
  })
  await b.setViewportSize(landscape)
  await hit(b,'#site-toggle,#hand button,.vc-dock button:not([hidden])')
  await a.click('[data-do=discard]')
  await both(p=>p.waitForFunction(()=>calls===1))
  await both(async p=>{
    await inject(p,update(5,[short,regular]))
    await p.waitForTimeout(180)
    assert.equal(await p.evaluate(()=>calls),1)
    await p.waitForFunction(()=>!document.querySelector('#site-list').textContent.includes('仅本局'))
  })
  const summary={type:'state',screen:'game',maintenanceEnd:true,seat:0,round:3,
    players:[0,1,2,3].map(memberId=>({name:'临时牌友'+memberId,memberId})),
    game:{phase:'over',players:[4,-1,-2,-1].map(score=>({score}))},
    series:{index:3,length:8,members:[8,-5,-2,-1].map((total,id)=>({id,total}))}}
  await both(async(p,i)=>{
    await inject(p,update(6,[regular],mode('preparing')),summary,{type:'state',name:'临时牌友',screen:'lobby'})
    await visible(p,'#site-score')
    assert.deepEqual(await p.locator('#site-score tbody tr:first-child td').allTextContents(),['+4','+8'])
    assert.ok(await p.isHidden('#voice-chat'))
    assert.ok(await p.evaluate(()=>meter.tracks.every(t=>t.readyState==='ended')))
    await shot(p,'scores-'+i)
    await p.click('#modal .jade')
    await inject(p,update(7,[]))
    assert.ok(await p.isEnabled('[data-do=match]'))
    assert.ok(await p.isHidden('#site-read'))
    await p.close()
  })
  console.log('✓ 两端真实出牌与模拟音源通话、焦点和计时、单房消息并存、准备与取消、到期不补播、末局和累计分及语音释放')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  url='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server','--use-fake-device-for-media-stream']})
  for (const scenario of [atTable,entryGates,banners,popups,maintenance]) {
    const filter=process.argv.find(v=>v.startsWith('--only='))
    if (!filter || filter==='--only='+scenario.name) await scenario()
  }
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  server.close()
}
