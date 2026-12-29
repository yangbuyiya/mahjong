import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'
import { voiceConfig, voiceEnvironment } from '../server/voice/config.js'
import { runtimeAdmin } from '../scripts/runtime-admin.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const origin='http://127.0.0.1'
const turnUrls=['turn:relay.example.test:3478?transport=udp']
const turnSecret='temporary-secret-for-tests-only-0123456789'

async function setup(t,{voice={},accounts=false,timings,persistent=false}={}) {
  let now=Date.now(), accountClock=now, requests=0, code
  const dir=persistent && mkdtempSync(join(tmpdir(),'mahjong-test-voice-'))
  const dbPath=dir ? join(dir,'table.sqlite') : ':memory:'
  const server=createServer({
    timings,
    accounts:accounts ? {dbPath,now:()=>accountClock,async sendCode(mail){code=mail.code}} : undefined,
    voice:voice && {origin,...voice,now:()=>now},
  })
  const sockets=new Set()
  t.after(async()=>{
    for(const socket of sockets) socket.terminate()
    await new Promise(resolve=>server.close(resolve))
    if (dir) rmSync(dir,{recursive:true,force:true})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base=origin+':'+server.address().port
  const url=base.replace(/^http/,'ws')+'/ws'

  async function post(action,body,cookie='') {
    const res=await fetch(base+'/api/account/'+action,{
      method:'POST',headers:{origin:base,cookie,'content-type':'application/json'},body:JSON.stringify(body),
    })
    assert.equal(res.status,200)
    return res.headers.get('set-cookie')?.split(';')[0]
  }
  async function account(action='register',email='test@example.test') {
    const password='test-password-only'
    if (action==='login') return post('login',{email,password})
    await post('code',{email,purpose:action})
    return post(action,{email,password,code,...(action==='register' && {name:'同名'})})
  }
  async function connect(path,cookie='') {
    const ws=new WebSocket(url+path,{origin:base,headers:{cookie}})
    sockets.add(ws)
    const messages=on(ws,'message',{close:['close']})
    const closed=once(ws,'close').then(([n])=>{sockets.delete(ws);return n})
    await once(ws,'open')
    const seen=[]
    function send(type,data) { ws.send(JSON.stringify({type,...data})) }
    async function wait(type,predicate=()=>true) {
      for (;;) {
        const {value,done}=await messages.next()
        assert.equal(done,false,'未收到 '+type+' 就断开')
        const msg=JSON.parse(value[0])
        seen.push(msg)
        if (msg.type===type && predicate(msg)) return msg
      }
    }
    return {ws,send,wait,closed,seen,cookie}
  }
  async function game(cookie,token) {
    const user=await connect('',cookie)
    const {send,wait}=user
    send('hello',{seatConfirm:true,name:'同名',token})
    const welcome=await wait('welcome')
    await wait('state')
    const state=()=>user.seen.findLast(m=>m.type==='state')
    async function action(type,fields) {
      const {code,round,screen}=state()
      if (type) send(type,fields ?? {code,round,screen})
      send('ping')
      await wait('pong')
      return state()
    }
    async function ticket(fields) {
      const {code,round}=state()
      const request='r'+(++requests)
      send('voiceTicket',{request,code,round,...fields})
      return wait('voiceTicket')
    }
    return {...user,welcome,state,action,ticket}
  }
  async function participate(player) {
    const {ticket,error}=await player.ticket()
    assert.ok(ticket,error)
    const peer=await connect('/voice',player.cookie)
    peer.send('join',{ticket})
    const joined=await peer.wait('joined')
    let seq=0
    const renew=()=>{peer.send('renew',{seq:++seq}); return peer.wait('renew')}
    return {...peer,joined,id:joined.id,renew}
  }
  return {url,base,game,post,account,participate,dbPath,dir,voice:cookie=>connect('/voice',cookie),
    admin:()=>runtimeAdmin(base,dbPath,()=>code),
    advance(ms){now+=ms}, expireLogin(){accountClock+=31*86400000}}
}

const probe=base=>promisify(execFile)(process.execPath,['deploy/probe.mjs',base,'--voice'],{timeout:12000})

test('语音控制按提交代次停止进行中和待接信令，准备维护中的牌桌仍可继续',{timeout:30000},async t=>{
  const app=await setup(t,{accounts:true,persistent:true,voice:{policy:'relay',turnUrls,turnSecret}})
  const operator=await app.admin()
  assert.match((await probe(app.base)).stdout,/策略 relay/)
  const [a,b,c,d]=await Promise.all([app.game(await app.account()),app.game(),app.game(),app.game()])
  const {code,round}=await a.action('create',{variant:'hongzhong'})
  for (const guest of [b,c,d]) await guest.action('join',{code})
  const state=await a.action()
  const active=await app.participate(a), unused=await b.ticket(), pending=await app.voice()
  const info=await operator.read('voice')
  assert.deepEqual([info.participants,info.rooms,info.voiceConnections,info.policy],[1,1,2,'relay'])
  assert.doesNotMatch(JSON.stringify(info),/credential|ticket|turn:|example.test|memberId|voiceRoom/)
  await operator.mode('prepare',{message:'准备中',expectedAt:String(Date.now()+600000)})
  assert.equal((await active.renew()).members.length,1)
  await operator.toggle(false)
  assert.equal(await active.closed,4410)
  assert.equal(await pending.closed,4410)
  assert.ok((await b.ticket()).error)
  const update=await a.wait('siteUpdate',m=>m.site.entries?.voice?.enabled===false)
  assert.equal(update.site.mode.phase,'preparing')
  assert.equal((await operator.read('voice')).participants,0)
  await assert.rejects(once(new WebSocket(app.url+'/voice',{origin:app.base}),'open'),/403/)
  assert.match((await probe(app.base)).stdout,/后台暂停/)
  await operator.mode('cancel')
  const denied=await app.game()
  assert.equal(denied.welcome.voiceChat,undefined)
  assert.equal(denied.welcome.site.entries.voice.enabled,false)
  await operator.toggle(true)
  const after=await a.action()
  assert.equal(after.deadline,state.deadline)
  assert.equal(after.id,state.id)
  assert.notEqual(after.voiceRoom,state.voiceRoom)
  assert.equal((await operator.read('voice')).participants,0)
  const replay=await app.voice()
  replay.send('join',{ticket:unused.ticket})
  assert.equal(await replay.closed,4403)
  assert.ok((await b.ticket()).error)
  assert.ok((await b.ticket({version:info.version})).error)
  const permitted=(await operator.read('voice')).version
  const fresh=await app.voice()
  fresh.send('join',{ticket:(await b.ticket({version:permitted})).ticket})
  assert.equal((await fresh.wait('joined')).members[0].mic,false)
  await a.action('act',{id:state.id,action:{type:'discard',tile:state.game.hand[0]}})
  assert.notEqual(a.state().id,state.id)
})

test('语音巡检区分自动策略和部署缺失',{timeout:20000},async t=>{
  const direct=await setup(t)
  assert.match((await probe(direct.base)).stdout,/策略 auto/)
  const disabled=await setup(t,{voice:null})
  await assert.rejects(probe(disabled.base),/语音部署不可用/)
})

test('配置仅允许显式启用和安全来源，强制中转缺少授权时不降级',()=>{
  assert.equal(voiceEnvironment({}),null)
  for (const invalid of [
    {origin:'http://example.test'},{origin:'https://example.test/path'},{policy:'direct'},
    {policy:'relay'},{policy:'relay',turnUrls},{turnUrls,turnSecret:'short'},
    {turnUrls:['turn:example.test:65536'],turnSecret},{stunUrls:['https://example.test']},
  ]) assert.equal(voiceConfig({origin,...invalid}),null)
  const config=voiceConfig(voiceEnvironment({
    VOICE_ENABLED:'true',VOICE_ORIGIN:'https://game.example.test',VOICE_POLICY:'relay',
    VOICE_STUN_URLS:'stun:example.test,stun:example.net:3478',
    VOICE_TURN_URLS:turnUrls.join(','),VOICE_TURN_SECRET:turnSecret,
  }))
  assert.equal(config.policy,'relay')
  const servers=config.iceServers(5000)
  assert.equal(servers.length,1)
  assert.deepEqual(servers[0].urls,turnUrls)
  assert.match(servers[0].username,/^605:/)
  assert.ok(servers[0].credential)
  assert.equal(JSON.stringify(servers).includes(turnSecret),false)
})

test('原有无配置与中转配置缺失均可启动并按旧协议打牌',async t=>{
  for (const voice of [null,{policy:'relay'}]) {
    const app=await setup(t,{voice})
    assert.equal((await fetch(app.base+'/healthz')).status,200)
    const p=await app.game()
    assert.equal(p.welcome.voiceChat,undefined)
    assert.equal((await p.action('create',{})).voiceRoom,undefined)
    assert.ok((await p.ticket()).error)
    assert.equal((await p.action('leave')).screen,'lobby')
  }
})

test('独立通话握手拒绝无来源、跨站来源和未认证首帧',{timeout:10000},async t=>{
  const app=await setup(t)
  for (const opts of [{},{origin:'https://other.example.test'}]) {
    const ws=new WebSocket(app.url+'/voice',opts)
    await assert.rejects(once(ws,'open'),/403/)
  }
  const idle=await app.voice()
  const invalid=await app.voice()
  invalid.send('join',{ticket:'missing'})
  assert.equal(await invalid.closed,4403)
  assert.equal(await idle.closed,4403)
})

test('单次票据到期、换发、重放、伪造、退话与离桌',{timeout:10000},async t=>{
  const app=await setup(t)
  const p=await app.game()
  assert.deepEqual(p.welcome.voiceChat,{policy:'auto',turn:false})
  assert.ok((await p.ticket()).error)
  const room=await p.action('create',{})
  assert.ok(room.voiceRoom)
  for(const fields of [{seat:0},{round:room.round+1},{code:'bad'}]) assert.ok((await p.ticket(fields)).error)
  async function denied(ticket) {
    const voice=await app.voice()
    voice.send('join',{ticket})
    assert.equal(await voice.closed,4403)
  }
  const a=await p.ticket(), b=await p.ticket()
  await denied(a.ticket)
  app.advance(15000)
  await denied(b.ticket)
  const current=await p.ticket()
  app.advance(14999)
  const live=await app.voice()
  live.send('join',{ticket:current.ticket})
  assert.equal((await live.wait('joined')).members.length,1)
  assert.ok((await p.ticket()).error)
  await denied(current.ticket)
  live.send('leave')
  assert.equal(await live.closed,1000)
  assert.equal((await p.action()).code,room.code)
  const next=await p.ticket()
  await p.action('leave')
  await denied(next.ticket)
  await p.action('match',{})
  assert.ok((await p.ticket()).error)
  await p.action('cancel',{})
  await p.action('practice',{})
  assert.ok((await p.ticket()).error)
})

test('四端仅同桌成员可见，接收者与代次经过校验，游戏消息不混用',{timeout:10000},async t=>{
  const app=await setup(t)
  const users=await Promise.all(Array.from({length:5},()=>app.game()))
  const {code}=await users[0].action('create',{})
  const a=await app.participate(users[0])
  for (const p of users.slice(1,4)) await p.action('join',{code})
  await users[4].action('create',{})
  const [b,c,foreign]=await Promise.all([users[1],users[2],users[4]].map(app.participate))
  assert.equal((await a.renew()).members.length,3)
  assert.equal((await foreign.renew()).members.length,1)
  const d=await app.participate(users[3])
  const full=await a.renew()
  assert.equal(full.members.length,4)
  assert.equal(new Set(full.members.map(m=>m.memberId)).size,4)
  for (const m of full.members) assert.deepEqual(Object.keys(m).sort(),['id','memberId','mic'])
  b.send('mic',{mic:true})
  await a.wait('members',m=>m.members.some(x=>x.id===b.id && x.mic))
  const [x,y]=a.id<b.id ? [a,b] : [b,a]
  const sdp='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'
  const gen=1
  const candidate={candidate:'candidate:1 1 udp 12 192.0.2.1 5000 typ host',sdpMid:'0',sdpMLineIndex:0}
  for (const invalid of [
    {to:foreign.id},{to:x.id},{from:a.id},{rebuild:1},{sdp:sdp+'m=video 9 UDP/TLS/RTP/SAVPF 77\r\n'},
  ]) {
    x.send('offer',{to:y.id,gen,sdp,...invalid})
    await x.wait('error')
  }
  x.send('offer',{to:y.id,gen,sdp})
  assert.deepEqual(await y.wait('offer'),{type:'offer',from:x.id,gen,sdp})
  y.send('answer',{to:x.id,gen,sdp})
  assert.equal((await x.wait('answer')).from,y.id)
  x.send('ice',{to:y.id,gen,candidate})
  assert.deepEqual((await y.wait('ice')).candidate,candidate)
  y.send('restart',{to:x.id,gen})
  assert.equal((await x.wait('restart')).gen,1)
  x.send('offer',{to:y.id,gen:2,sdp,rebuild:true})
  assert.deepEqual(await y.wait('offer'),{type:'offer',from:x.id,gen:2,sdp,rebuild:true})
  x.send('ice',{to:y.id,gen,candidate})
  await x.wait('error')
  for (const other of [c,d,foreign]) {
    await other.renew()
    assert.equal(other.seen.some(m=>m.sdp || m.candidate),false)
  }
  const game=users[0]
  const before=await game.action()
  assert.equal(before.screen,'game')
  game.send('interact',{code,round:before.round,kind:'phrase',key:'q02'})
  await game.wait('interact')
  assert.equal((await game.action()).deadline,before.deadline)
  assert.equal(users.some(u=>u.seen.some(m=>m.members || m.sdp || m.candidate)),false)
  d.ws.send('x'.repeat(32769))
  assert.equal(await d.closed,1009)
  for(let i=0;i<80;i++) c.send('mic',{mic:false})
  assert.equal(await c.closed,4408)
  assert.equal((await a.renew()).members.length,2)
  for(const u of users.slice(0,4)) assert.equal((await u.action()).code,code)
})

test('实时复核账号和座位，换端、同页刷新和退出后其他通话成员可立即撤销',{timeout:20000},async t=>{
  const app=await setup(t,{accounts:true,voice:{turnUrls,turnSecret}})
  const cookie=await app.account()
  const old=await app.game(cookie)
  const guest=await app.game()
  const {code}=await old.action('create',{})
  const outside=await app.game(cookie)
  assert.equal(outside.state().screen,'lobby')
  assert.ok((await outside.ticket({code,round:1})).error)
  const wrong=await app.voice()
  wrong.send('join',{ticket:(await old.ticket()).ticket})
  assert.equal(await wrong.closed,4403)
  await guest.action('join',{code})
  const a=await app.participate(old)
  const b=await app.participate(guest)
  assert.equal(b.joined.members.length,2)
  assert.ok(b.joined.iceServers[0].credential)
  assert.equal(JSON.stringify(b.joined).includes(turnSecret),false)

  const updated=await app.account('login')
  const mobile=await app.game(updated)
  // 新端登录只提示，主动确认后才接管，旧端语音随转移撤销
  assert.equal(mobile.welcome.seatHeld,true)
  mobile.send('takeover',{action:'confirm',id:mobile.welcome.seatOffer.id})
  const takeoverWelcome=await mobile.wait('welcome', m=>m.handoff===true)
  await mobile.wait('state')   // 确认换端后的桌面广播已送达
  assert.equal(await old.closed,4002)
  assert.equal(await a.closed,4403)
  const removed=await b.wait('members')
  assert.deepEqual(removed.members.map(m=>m.id),[b.id])
  assert.equal(mobile.state().voiceRoom,guest.state().voiceRoom)
  b.send('offer',{to:a.id,gen:1,sdp:'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'})
  await b.wait('error')
  assert.ok((await outside.ticket()).error)
  const c=await app.participate(mobile)
  assert.notEqual(a.id,c.id)
  assert.equal(c.joined.members.find(m=>m.id===c.id).mic,false)
  const refreshed=await app.game(updated,takeoverWelcome.token)
  assert.equal(await mobile.closed,4001)
  assert.equal(await c.closed,4403)
  const d=await app.participate(refreshed)
  assert.equal(d.joined.members.length,2)
  await app.post('logout',{},updated)
  assert.equal(await refreshed.closed,4003)
  assert.equal(await d.closed,4403)
  assert.deepEqual((await b.renew()).members.map(m=>m.id),[b.id])
  const observer=await app.game(updated,takeoverWelcome.token)
  assert.equal(observer.state().screen,'lobby')
  assert.ok((await observer.ticket()).error)
})

test('续期触发登录过期回调只撤销一次，不误删其余端点',{timeout:10000},async t=>{
  const app=await setup(t,{accounts:true})
  const host=await app.game(await app.account())
  const guest=await app.game()
  const {code}=await host.action('create',{})
  await guest.action('join',{code})
  const a=await app.participate(host)
  const b=await app.participate(guest)
  app.expireLogin()
  const after=await b.renew()
  assert.equal(await a.closed,4403)
  assert.equal(await host.closed,4003)
  assert.equal(after.version,b.joined.version+1)
  assert.deepEqual(after.members.map(m=>m.id),[b.id])
  assert.equal((await b.renew()).version,after.version)
  assert.equal(b.seen.filter(m=>m.type==='members').length,1)
})

test('原位短断线只保留游戏资格，旧语音和未用票据立即失效',{timeout:10000},async t=>{
  const app=await setup(t)
  const p=await app.game()
  const room=await p.action('create',{})
  const unused=await p.ticket()
  p.ws.close()
  await p.closed
  const back=await app.game('',p.welcome.token)
  assert.equal(back.state().voiceRoom,room.voiceRoom)
  const replay=await app.voice()
  replay.send('join',{ticket:unused.ticket})
  assert.equal(await replay.closed,4403)
  const voice=await app.participate(back)
  back.ws.close()
  assert.equal(await voice.closed,4403)
  const restored=await app.game('',back.welcome.token)
  const fresh=await app.participate(restored)
  assert.notEqual(fresh.id,voice.id)
  assert.equal(fresh.joined.members[0].mic,false)
  await restored.action('leave')
  assert.equal(await fresh.closed,4403)
})

test('两账号两游客：真实邀请、换端、结算续局、备份与散桌不留通话私密数据',{timeout:30000},async t=>{
  const logs=[]
  for(const method of ['log','error','warn','info','debug']) {
    t.mock.method(console,method,(...parts)=>logs.push(parts.map(String).join(' ')))
  }
  const app=await setup(t,{accounts:true,persistent:true,voice:{turnUrls,turnSecret},timings:{bot:6,win:30}})
  const host=await app.game(await app.account())
  const email='friend@example.test'
  const guest=await app.game(await app.account('register',email))
  const p=await app.game(), q=await app.game()
  const target=guest.welcome.user.uid
  async function friend(client,action,extra) {
    await client.action('friend',{action,...extra})
    const reply=client.seen.findLast(m=>m.type==='friendResult')
    assert.equal(reply.action,action)
    assert.equal(reply.ok,true)
  }
  await friend(host,'request',{target})
  const received=await guest.wait('friends',m=>m.incoming.length)
  await friend(guest,'approve',{id:received.incoming[0].id})
  const {code,voiceRoom}=await host.action('create',{variant:'hongzhong'})
  const a=await app.participate(host)
  for (const client of [p,q]) await client.action('join',{code})
  await friend(host,'invite',{target})
  const invite=await guest.wait('invitations',m=>m.items.length)
  assert.ok((await guest.ticket({code,round:1})).error)
  await friend(guest,'accept',{id:invite.items[0].id})
  const [b,c,d]=await Promise.all([p,q,guest].map(app.participate))
  assert.equal((await a.renew()).members.length,4)
  const before=await host.action()
  assert.equal(before.screen,'game')
  const [x,y]=a.id<b.id ? [a,b] : [b,a]
  const sdp='v=0\r\ns=verification-only-rtc\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'
  x.send('offer',{to:y.id,gen:1,sdp})
  assert.equal((await y.wait('offer')).sdp,sdp)
  x.send('ice',{to:y.id,gen:1,candidate:{candidate:'candidate:1 1 udp 1 192.0.2.85 5555 typ host'}})
  await y.wait('ice')
  const phone=await app.game(await app.account('login',email))
  // 新端登录只提示，主动确认后接管并撤销旧端语音
  assert.equal(phone.welcome.seatHeld,true)
  phone.send('takeover',{action:'confirm',id:phone.welcome.seatOffer.id})
  await phone.wait('welcome', m=>m.handoff===true)
  await phone.wait('state')
  assert.equal(await guest.closed,4002)
  assert.equal(await d.closed,4403)
  const mobile=await app.participate(phone)
  const members=(await a.renew()).members
  assert.ok(members.some(m=>m.id===mobile.id))
  assert.ok(!members.some(m=>m.id===d.id))
  const after=await host.action()
  assert.equal(after.deadline,before.deadline)
  assert.equal(after.id,before.id)

  const active=[host,p,q,phone]
  const {DatabaseSync,backup}=process.getBuiltinModule('node:sqlite')
  const db=new DatabaseSync(app.dbPath,{readOnly:true})
  const snapshots=[]
  try {
    for(const round of [1,2]) {
      for(const user of active) {
        const state=await user.action()
        assert.equal(state.round,round)
        assert.equal(state.voiceRoom,voiceRoom)
      }
      const savePath=join(app.dir,'backup-'+round+'.sqlite')
      await backup(db,savePath)
      snapshots.push(readFileSync(savePath,'utf8'))
      assert.equal(db.prepare('SELECT count(*) AS n FROM game_snapshots').get().n,1)
      await Promise.all(active.map(async user=>{
        const state=await user.action('trustee',{code,round,enabled:true})
        if (state.game?.phase!=='over') await user.wait('state',s=>s.game?.phase==='over' && s.round===round)
      }))
      const report=host.state().series
      assert.equal(report.history.length,round)
      assert.equal(report.members.reduce((sum,m)=>sum+m.total,0),0)
      for(const member of report.members) {
        const total=report.history.reduce((sum,game)=>sum+game.scores.find(p=>p.id===member.id).score,0)
        assert.equal(member.total,total)
      }
      assert.deepEqual((await b.renew()).members,members)
      assert.equal(db.prepare('SELECT count(*) AS n FROM history').get().n,round*2)
      assert.equal(db.prepare('SELECT count(DISTINCT event) AS n FROM history').get().n,round)
      if (round===1) await Promise.all(active.map(user=>user.action('again',{code,round})))
    }
    for(const user of active) assert.equal((await user.action('leave')).screen,'lobby')
    for(const peer of [a,b,c,mobile]) assert.equal(await peer.closed,4403)
    assert.equal(db.prepare('SELECT count(*) AS n FROM game_rooms').get().n,0)
    snapshots.push(JSON.stringify(db.prepare('SELECT * FROM history').all()))
  } finally {
    db.close()
  }
  const views=[...active,guest].flatMap(u=>u.seen.flatMap(m=>[m.series,m.type==='invitations' && m.items]))
  const audit=[...snapshots,JSON.stringify(views),...logs].join('\n')
  const evidence=[turnSecret,voiceRoom,'verification-only-rtc','192.0.2.85','iceServers','"mic"','"voiceRoom"']
  for(const peer of [a,b,c,d,mobile]) {
    const {username,credential}=peer.joined.iceServers[0]
    evidence.push(peer.id,username,credential)
  }
  for(const m of [...active,guest].flatMap(u=>u.seen)) if (m.ticket) evidence.push(m.ticket)
  for(const marker of evidence) assert.equal(audit.includes(marker),false,'通话私密数据进入存档、备份、邀请、战报或日志')
})

for (const variant of ['sichuan','changsha','hongzhong']) {
  test('同桌换位换房主、托管、结算、续局、电脑补位不继承通话 '+variant,{timeout:20000},async t=>{
    const app=await setup(t,{timings:{bot:3,win:10}})
    const [host,p,q]=await Promise.all([app.game(),app.game(),app.game()])
    const room=await host.action('create',{variant:variant==='sichuan'?'hongzhong':'sichuan'})
    const {voiceRoom,code,round}=room
    await p.action('join',{code})
    await q.action('join',{code})
    const [a,b,c]=await Promise.all([host,p,q].map(app.participate))
    await host.action('revariant',{code,round,variant})
    await host.action('leave')
    assert.equal(await a.closed,4403)
    const first=await p.action()
    assert.equal(first.seat,0)
    assert.equal(first.hostSeat,0)
    assert.equal(first.variant,variant)
    assert.equal(first.voiceRoom,voiceRoom)
    const roster=await b.renew()
    assert.equal(roster.members.find(m=>m.id===b.id).memberId,first.players[0].memberId)
    assert.equal(roster.members.length,2)
    await p.action('fillBots',{code,round})
    await Promise.all([p,q].map(user=>user.action('trustee',{code,round,enabled:true})))
    for (const user of [p,q]) {
      if (user.state().game?.phase!=='over') await user.wait('state',s=>s.game?.phase==='over')
    }
    await p.action('again',{code,round})
    const second=await q.action('again',{code,round})
    assert.equal(second.round,2)
    assert.equal(second.voiceRoom,voiceRoom)
    const after=await b.renew()
    assert.deepEqual(after.members,roster.members)
    assert.equal(after.version,roster.version)
    assert.equal(b.seen.at(-1).type,'renew')
    assert.equal(b.seen.at(-2).type,'renew')
    await q.action('leave')
    assert.equal(await c.closed,4403)
    const state=await p.action()
    assert.ok(state.players[1].bot)
    assert.deepEqual((await b.renew()).members.map(m=>m.id),[b.id])
    assert.ok((await q.ticket()).error)
  })
}
