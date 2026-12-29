import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'
import { issueCode } from '../server/admin/setup-code.js'

const password = 'admin-test-only'
const email = uid=>'player'+uid+'@example.test'
const limit = {duration:'7',reason:'abuse'}
const kick = {reason:'security'}
const rename = {name:'新名字',reason:'inappropriate'}

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'mj-players-'))
  const dbPath = join(dir,'mahjong.sqlite')
  let server,db,origin,code,owner,time=Date.now()
  const sockets = new Set()
  async function stop() {
    for (const ws of sockets) ws.terminate()
    db?.close()
    if (server?.listening) await new Promise(resolve=>server.close(resolve))
  }
  t.after(async()=>{ await stop(); rmSync(dir,{recursive:true,force:true}) })

  async function call(path,body,session=owner,status=200) {
    const headers = {origin,'content-type':'application/json','x-admin-request':'1'}
    if (session?.cookie) headers.cookie = session.cookie
    if (session?.csrf) headers['x-csrf-token'] = session.csrf
    const response = await fetch(origin+'/api/'+(path.startsWith('account/') ? '' : 'admin/')+path,{
      headers,method:body===undefined ? 'GET' : 'POST',body:JSON.stringify(body),
    })
    const data = await response.json()
    assert.equal(response.status,status,path+' '+JSON.stringify(data))
    if (status!==200) assert.deepEqual(Object.keys(data),['error'])
    return {...data,cookie:response.headers.get('set-cookie')?.split(';')[0]}
  }
  const login = uid=>call('login',{email:email(uid),password},null)
  const game = (uid,status=200)=>call('account/login',{email:email(uid),password},null,status)
  const read = (path,actor=owner,status)=>call('players'+path,undefined,actor,status)
  const detail = async (uid=2)=> (await read('/detail?uid='+uid)).player
  async function change(action,fields,player,actor=owner,status=200) {
    const {uid,version} = player ?? await detail()
    return call('players/'+action,{uid:String(uid),version,requestId:randomUUID(),...fields},actor,status)
  }
  async function start() {
    server = createServer({
      accounts:{dbPath,now:()=>time,async sendCode(mail){ code=mail.code }},
      voice:{origin:'http://127.0.0.1'},timings:{grace:60000},
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    origin = 'http://127.0.0.1:'+server.address().port
    db = new DatabaseSync(dbPath)
    if (!db.prepare('SELECT 1 FROM accounts').get()) {
      await call('account/code',{email:email(1),purpose:'register'})
      await call('account/register',{email:email(1),name:'测试站长',password,code})
      // Simulate accounts retained from before registration time was collected.
      const add = db.prepare(`INSERT INTO accounts(uid,name,email,salt,verifier)
        SELECT ?,?,?,salt,verifier FROM accounts WHERE uid=1`)
      for (let uid=2;uid<=25;uid++) add.run(uid,uid===25 ? '100%' : '同名',email(uid))
      const verify = await call('setup/verify',{email:email(1),password,code:issueCode(db,time)})
      await call('setup/confirm',{},verify)
      db.exec("INSERT INTO admin_roles VALUES(3,'admin',1),(4,'viewer',1)")
    }
    owner = await login(1)
  }

  async function connect(user,voice=false) {
    const url = origin.replace('http:','ws:')+(voice ? '/ws/voice' : '/ws')
    const ws = new WebSocket(url,{origin,headers:{cookie:user?.cookie ?? ''}})
    sockets.add(ws)
    const messages = on(ws,'message',{close:['close']})
    const closed = once(ws,'close').then(([status])=>{sockets.delete(ws); return status})
    await once(ws,'open')
    const send = (type,data)=>ws.send(JSON.stringify({type,...data}))
    async function wait(type,match=()=>true) {
      for (;;) {
        const {done,value} = await messages.next()
        assert.ok(!done,'未收到 '+type)
        const msg = JSON.parse(value[0])
        if (msg.type===type && match(msg)) return msg
      }
    }
    return {ws,send,wait,closed}
  }

  async function open(user,token) {
    const client = await connect(user)
    client.send('hello',{seatConfirm:true,name:'同名',token})
    const welcome = await client.wait('welcome')
    const initial = await client.wait('state')
    return {...client,welcome,initial}
  }
  async function reset(uid) {
    await call('account/code',{email:email(uid),purpose:'reset'})
    await call('account/reset',{email:email(uid),password,code})
  }
  async function restart() { await stop(); await start() }
  await start()
  return {call,read,change,detail,login,game,open,connect,reset,restart,
    tick(ms){time+=ms},get time(){return time},get db(){return db}}
}

test('注册玩家去重、分页、字面检索和只读限制，备注署名及版本和授权冲突跨重启保留',{timeout:30000},async t=>{
  const app = await setup(t)
  const {read,call,change,detail} = app
  const viewer = await app.login(4), admin = await app.login(3)
  await app.open()
  const rows = await read('?name=同名',viewer)
  assert.equal(rows.total,23)
  assert.equal(rows.items.length,20)
  assert.equal((await read('?name=同名&page=2')).items.length,3)
  assert.equal((await read('?name=%25')).total,1)
  const old = (await read('?uid=2',viewer)).items
  assert.equal(old.length,1)
  assert.equal(old[0].uid,2)
  assert.equal(old[0].registeredAt,null)
  assert.equal(old[0].lastLoginAt,null)
  assert.equal(old[0].email,'p***@example.test')
  assert.equal((await detail(1)).registeredAt,app.time)
  for (const query of ['?uid=2x','?status=test','?ban=test','?page=0','?name=']) {
    await read(query,viewer,400)
  }
  await read('/detail?uid=888',viewer,404)
  for (const path of ['/bans?uid=2','/notes?uid=2']) await read(path,viewer,403)
  const text = '反馈已处理'.repeat(60)
  for (const invalid of ['',text+'字','<b>','包含\n换行']) {
    await change('note',{text:invalid},old[0],admin,400)
  }
  await change('note',{text},old[0],viewer,403)
  await change('note',{text},old[0],admin)
  assert.doesNotMatch(JSON.stringify(await call('audit')),/反馈已处理/)
  await change('rename',rename,old[0],admin,409)
  const latest = await detail()
  for (const invalid of ['','<昵称>','玩家'.repeat(7),'\u200b名字']) {
    await change('rename',{...rename,name:invalid},latest,admin,400)
  }
  for (const uid of [1,3,4]) {
    const p = await detail(uid)
    assert.ok(p.protected)
    for (const [action,fields] of [['rename',rename],['disconnect',kick],['ban',limit]]) {
      await change(action,fields,p,undefined,409)
    }
  }
  const appoint = {uid:'2',role:'viewer',reason:'appointment',version:String((await call('admins')).version)}
  await call('admins/change',appoint)
  await change('ban',limit,latest,admin,409)
  await call('admins/change',{...appoint,role:'remove',version:String((await call('admins')).version)})
  await change('ban',limit,latest,admin,409)
  await app.restart()
  assert.deepEqual((await read('/notes?uid=2')).items,[{id:1,text,actor:3,at:app.time}])
  const user = await app.open(await app.game(2))
  const stale = await detail()
  user.send('name',{name:'自行改名'})
  await user.wait('state',s=>s.name==='自行改名')
  await change('rename',rename,stale,undefined,409)
  const p = await detail()
  await change('rename',{...rename,name:'同名'},p)
  assert.equal((await user.wait('state')).name,'同名')
  assert.equal((await detail()).lastLoginAt,app.time)
})

test('双端强退与正在通话的好友桌，写审计失败保留连接，独立后台有效，待生效允许原座换端',{timeout:30000},async t=>{
  const app = await setup(t)
  const {open,game,read,change,detail,call} = app
  const cookie = await game(2)
  const host = await open(cookie)
  const second = await open(await game(2))
  app.db.exec("INSERT INTO friend_pairs VALUES(2,5,2,'pair',1)")
  const peer = await open(await game(5))
  host.send('create')
  const {code,round} = await host.wait('state',s=>s.screen==='room')
  peer.send('join',{code})
  await peer.wait('state',s=>s.screen==='room')
  const waiting = await detail()
  host.send('fillBots',{code,round})
  const state = await host.wait('state',s=>s.screen==='game')
  await change('ban',limit,waiting,undefined,409)
  const target = await detail()
  assert.equal(target.room.code,code)
  assert.ok(target.inGame)
  assert.equal((await read('?status=playing&uid=2')).total,1)
  host.send('voiceTicket',{request:'r1',code,round})
  const voice = await app.connect(cookie,true)
  voice.send('join',{ticket:(await host.wait('voiceTicket')).ticket})
  await voice.wait('joined')
  await change('rename',rename,target)
  await peer.wait('friends',f=>f.friends.some(m=>m.uid===2 && m.name===rename.name))
  const renamed = await detail()
  assert.equal(renamed.name,rename.name)
  app.db.exec(`CREATE TRIGGER fail_kick BEFORE INSERT ON admin_audit WHEN new.action='disconnect'
    BEGIN SELECT raise(ABORT,'test'); END`)
  await change('disconnect',kick,renamed,undefined,503)
  host.send('ping')
  await host.wait('pong')
  assert.equal(voice.ws.readyState,1)
  app.db.exec('DROP TRIGGER fail_kick')
  await change('disconnect',kick,renamed)
  for (const device of [host,second]) {
    assert.equal((await device.wait('playerNotice')).status,'disconnected')
    assert.equal(await device.closed,4003)
  }
  await voice.closed
  assert.equal((await call('account/me',undefined,cookie)).user,null)
  const offline = await detail()
  assert.equal(offline.status,'offline')
  assert.ok(offline.reserved && offline.inGame)
  assert.equal((await read('?status=offline&uid=2')).total,1)
  assert.equal((await call('me')).user.uid,1)
  // 原端已退出，新登录可以接回离线座位。
  const back = await open(await game(2))
  const resumed = back.initial
  assert.equal(resumed.screen,'game')
  assert.equal(resumed.players[0].name,'同名')
  assert.equal(resumed.deadline,state.deadline)
  assert.equal(resumed.code,code)
  await change('ban',limit)
  assert.equal((await back.wait('playerNotice')).status,'pending')
  const pending = await detail()
  assert.equal(pending.ban.status,'pending')
  assert.equal(pending.ban.startsAt,null)
  assert.equal((await read('?ban=pending')).total,1)
  const another = await open(await game(2))
  assert.equal(another.welcome.seatHeld,true)
  // 封禁待生效的提示在连接时即送达，确认接管后资格保持
  assert.equal((await another.wait('playerNotice')).status,'pending')
  another.send('takeover',{action:'confirm',id:another.welcome.seatOffer.id})
  await another.wait('welcome', m=>m.handoff===true)
  assert.equal(await back.closed,4002)
  const retable = await another.wait('state', s=>s.screen==='game')
  assert.equal(retable.code,code)
  assert.equal(retable.deadline,state.deadline)
  another.send('voiceTicket',{request:'r2',code,round})
  assert.ok((await another.wait('voiceTicket')).ticket)
  await change('unban',{banId:String(pending.ban.id),reason:'appeal'})
  const cancelled = await call('audit?action=unban')
  assert.equal(cancelled.items[0].duration,7)
  assert.equal((await another.wait('playerNotice')).status,'cancelled')
  another.send('leave',{code,round,screen:'game'})
  assert.equal((await another.wait('state',s=>s.screen==='lobby')).name,rename.name)
  another.send('practice')
  assert.equal((await another.wait('state',s=>s.screen==='game')).players[0].name,rename.name)
  assert.equal((await read('/bans?uid=2')).items[0].status,'cancelled')
})

test('大厅排队、邀请及候场即时限制，密码重置、永久权限和解除不会复活设备或旧邀请',{timeout:30000},async t=>{
  const app = await setup(t)
  const {open,game,detail,change,call,read} = app
  const admin = await app.login(3), peer = await open(await game(5))
  const cookie = await game(2), user = await open(cookie)
  app.db.exec("INSERT INTO friend_pairs VALUES(2,5,2,'pair',1)")
  peer.send('create')
  const {code} = await peer.wait('state',s=>s.screen==='room')
  peer.send('friend',{action:'invite',target:2})
  const {items:[{id}]} = await user.wait('invitations',f=>f.items.length)
  const lobby = await detail()
  const permanent = {...limit,duration:'permanent',requestId:randomUUID()}
  await change('ban',permanent,lobby,admin,403)
  await change('ban',permanent,lobby)
  await change('ban',permanent,lobby,undefined,409)
  assert.equal((await user.wait('playerNotice')).status,'active')
  assert.equal(await user.closed,4003)
  const active = await detail()
  assert.equal(active.ban.expiresAt,null)
  assert.equal(active.ban.status,'active')
  assert.equal((await read('?ban=active')).total,1)
  await call('admins/change',{uid:'2',role:'viewer',version:String((await call('admins')).version),
    reason:'appointment'},undefined,409)
  await game(2,403)
  await app.reset(2)
  await game(2,403)
  const unban = {banId:String(active.ban.id),reason:'appeal'}
  await change('unban',unban,active,admin,403)
  await change('unban',unban,active)
  const lifted = await call('audit?action=unban&result=success')
  assert.equal(lifted.items[0].duration,0)
  assert.equal((await call('account/me',undefined,cookie)).user,null)
  const returned = await open(await game(2))
  returned.send('friend',{action:'accept',id})
  assert.equal((await returned.wait('friendResult')).ok,false)
  returned.send('match')
  await returned.wait('state',s=>s.screen==='queue')
  assert.equal((await detail()).status,'matching')
  await change('disconnect',kick)
  await returned.closed
  const again = await open(await game(2))
  again.send('join',{code})
  await again.wait('state',s=>s.screen==='room')
  await change('ban',limit,undefined,admin)
  await again.closed
  assert.equal((await detail()).room,null)
  await peer.wait('state',s=>s.screen==='room' && s.players.length===1)
  const guest = await open()
  guest.send('join',{code})
  assert.equal((await guest.wait('state',s=>s.screen==='room')).players.length,2)
  assert.deepEqual((await read('/bans?uid=2',admin)).items.map(row=>row.status),['active','lifted'])
})
