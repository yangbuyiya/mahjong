import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID, scryptSync } from 'node:crypto'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { Rooms } from '../server/rooms.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { openAccounts } from '../server/account/index.js'
import { metricsStore } from '../server/admin/metrics-store.js'
import { createPlayers } from '../server/admin/players.js'
import { operationContext } from '../server/admin/operations.js'
import { initialize } from '../server/admin/store.js'

const day = 86400000
const owner = {uid:8,role:'super'}
const access = {identify:()=>owner,touch(){}}

function fixture(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000})
  const accounts = openAccounts({dbPath:':memory:'})
  const {db,history} = accounts
  for (let uid=1;uid<=8;uid++) {
    db.prepare("INSERT INTO accounts VALUES(?, ?, ?, X'00', X'00', 1)").run(uid,'玩家'+uid,uid+'@example.test')
    db.prepare('INSERT INTO account_sessions VALUES(?,?,?)').run('key'+uid,uid,100*day)
  }
  const store = createRoomStore(db,history)
  const metrics = metricsStore(db,Date.now())
  store.onSettlement = metrics.settlement
  let rooms,service
  function restart(enabled=true) {
    rooms?.dispose()
    initialize(db,enabled)
    rooms = new Rooms({win:2000,bot:700,turn:90000},enabled ? accounts : null,store)
    service = createPlayers({db,rooms,accounts:enabled ? accounts : null,now:()=>Date.now()})
  }
  restart()
  t.after(()=>{rooms.dispose(); accounts.close()})
  function open(uid,token) {
    const ws = Object.assign(new EventEmitter(),{readyState:1,accountKey:'key'+uid})
    const events = []
    ws.send = data=>events.push(JSON.parse(data))
    ws.close = code=>{
      if (ws.readyState!==1) return
      ws.readyState=3
      ws.closed=code
      ws.emit('close')
    }
    const send = (type,fields)=>ws.emit('message',JSON.stringify({type,...fields}))
    rooms.attach(ws,null,true,{uid,name:'玩家'+uid})
    send('hello',{token})
    const player = [...rooms.sessions.values()].find(p=>p.ws===ws)
    return {ws,player,send,events,token:events[0]?.token}
  }
  function table(count=4) {
    const people = Array.from({length:count},(_,i)=>open(i+1))
    people[0].send('create',{variant:'hongzhong'})
    const room = people[0].player.room
    const {code,round} = room
    people[0].send('configureSeries',{code,round,length:8,seconds:20})
    for (const p of people.slice(1)) p.send('join',{code})
    if (count<4) people[0].send('fillBots',{code,round})
    return {room,people}
  }
  function win(room) {
    room.game.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
    room.game.wall.splice(-2,2,0,27)
    rooms.refresh(room)
    rooms.move(room.players[0],{id:room.id,action:{type:'hu'}})
    assert.equal(room.game.phase,'win')
  }
  const params = uid=>({user:owner,query:new URLSearchParams({uid})})
  const info = uid=>service.detail(params(uid))
  function change(action,uid,fields) {
    const body = {requestId:randomUUID(),uid:String(uid),version:info(uid).player.version,...fields}
    const ctx = operationContext({action,fields:true,roles:['super']},
      {db,access,now:()=>Date.now(),event:{},body,user:owner})
    return service[action](ctx)
  }
  function ban(uid,duration='7') {
    change('ban',uid,{duration,reason:'abuse'})
  }
  function unban(uid) {
    change('unban',uid,{banId:String(info(uid).player.ban.id),reason:'appeal'})
  }
  const record = uid=>service.bans(params(uid)).items
  const audit = ()=>db.prepare("SELECT target,reason FROM admin_audit WHERE action='activate' ORDER BY target").all()
  return {db,accounts,metrics,history,store,open,table,win,info,change,ban,unban,record,restart,audit,
    get rooms(){return rooms},get service(){return service}}
}

test('八局约局第三局胡牌展示时两人待封，重启恢复原局计分一次、换房主，其他人可进第四局',t=>{
  const app = fixture(t)
  const {room,people} = app.table()
  const {code} = room
  for (let round=1;round<3;round++) {
    app.win(room)
    t.mock.timers.tick(2000)
    for (const p of people) p.send('again',{code,round})
  }
  assert.equal(room.round,3)
  app.change('rename',1,{name:'新名字',reason:'inappropriate'})
  app.ban(1,'1')
  app.ban(2,'30')
  app.win(room)
  app.ban(3,'7')
  app.unban(2)
  const hand = room.handId
  const pending = app.info(1).player.ban
  assert.equal(pending.status,'pending')
  assert.equal(pending.expiresAt,null)
  app.restart()
  const restored = app.rooms.rooms.get(code)
  assert.equal(restored.handId,hand)
  const back = people.map(({token},i)=>app.open(i+1,token))
  assert.equal(back[0].player.room,restored)
  assert.ok(back[0].events.some(e=>e.status==='pending'))
  t.mock.timers.tick(1999)
  assert.equal(app.audit().length,0)
  t.mock.timers.tick(1)
  assert.equal(back[0].ws.closed,4003)
  assert.equal(back[2].ws.closed,4003)
  assert.equal(back[0].events.at(-1).status,'active')
  const at = Date.now()
  for (const [uid,days] of [[1,1],[3,7]]) {
    const {player,stats} = app.info(uid)
    assert.equal(player.ban.startsAt,at)
    assert.equal(player.ban.expiresAt,at+days*day)
    assert.equal(player.room,null)
    assert.deepEqual({...stats},{...app.history.list(uid).stats})
    assert.equal(stats.count,3)
    assert.equal(app.db.prepare('SELECT 1 FROM account_sessions WHERE uid=?').get(uid),undefined)
  }
  assert.equal(app.history.list(1).items[0].players[0].name,'玩家1')
  assert.equal(app.info(1).player.name,'新名字')
  assert.equal(app.info(1).stats.zimo,3)
  assert.equal(app.record(2)[0].status,'cancelled')
  assert.equal(restored.host,back[1].player)
  const group = restored.series.view(restored.players,true)
  assert.equal(group.history.length,3)
  assert.equal(group.members[0].total,app.info(1).stats.score)
  assert.equal(group.members[0].active,false)
  app.rooms.refresh(restored)
  assert.equal(app.metrics.state().totalGames,3)
  assert.deepEqual(app.audit().map(row=>[row.target,row.reason]),[[1,'settled'],[3,'settled']])
  for (const i of [1,3]) back[i].send('again',{code,round:3})
  assert.equal(restored.round,4)
  assert.equal(restored.players.length,2)
  back[1].send('fillBots',{code,round:4})
  assert.ok(restored.game)
  assert.deepEqual(restored.players.filter(p=>p.uid).map(p=>p.uid),[2,4])
})

test('主动离座后仅原局由电脑代打，禁止原端和其他设备另开或入桌，最后离席在销房事务激活',t=>{
  const app = fixture(t)
  const {room,people:[a,b]} = app.table(2)
  const {code,round} = room
  const extra = app.open(1)
  app.ban(1)
  extra.send('practice')
  assert.match(extra.events.at(-1).message,/封禁/)
  const noSeat = app.open(1)
  assert.ok(!noSeat.player.room)
  noSeat.send('practice')
  assert.match(noSeat.events.at(-1).message,/封禁/)
  a.send('leave',{code,round,screen:'game'})
  assert.equal(app.info(1).player.ban.status,'pending')
  assert.ok(room.players[0].bot)
  const guest = app.open(5)
  guest.send('create')
  const target = guest.player.room.code
  for (const type of ['join','match','create','practice','again','rematch','fillBots']) {
    a.send(type,{code:target})
    assert.equal(a.events.at(-1).type,'error')
    assert.equal(a.player.room,null)
    assert.ok(!app.rooms.queueOf(a.player))
  }
  assert.ok(!app.open(1,a.token).player.room)
  b.send('leave',{code,round,screen:'game'})
  assert.equal(app.info(1).player.ban.status,'active')
  assert.equal(app.audit()[0].reason,'dissolved')
  assert.equal(app.info(1).stats.count,0)
  assert.ok(!app.rooms.rooms.has(code))
  assert.equal(app.metrics.state().totalGames,0)
})

test('激活审计失败回滚战绩与凭据，恢复后无人在线仍正常完成一局，不重复结算',t=>{
  const app = fixture(t)
  const {room} = app.table(2)
  app.ban(1)
  app.win(room)
  app.db.exec(`CREATE TRIGGER fail_activation BEFORE INSERT ON admin_audit WHEN new.action='activate'
    BEGIN SELECT raise(ABORT,'test'); END`)
  t.mock.timers.tick(2000)
  assert.equal(app.rooms.failed,true)
  assert.equal(app.store.load()[0].game.phase,'win')
  assert.equal(app.info(1).player.ban.status,'pending')
  assert.ok(app.db.prepare('SELECT 1 FROM account_sessions WHERE uid=1').get())
  assert.equal(app.history.list(1).stats.count,0)
  assert.equal(app.metrics.state().totalGames,0)
  app.db.exec('DROP TRIGGER fail_activation')
  t.mock.timers.tick(2000)
  assert.equal(app.rooms.failed,false)
  t.mock.timers.tick(2000)
  assert.equal(app.info(1).player.ban.status,'active')
  assert.equal(app.audit().length,1)
  assert.equal(app.metrics.state().totalGames,1)
  assert.equal(app.history.list(1).stats.count,1)
  assert.equal(app.rooms.rooms.size,0)
  assert.deepEqual(app.store.load(),[])
  app.restart()
  assert.equal(app.audit().length,1)
})

test('账号服务暂时关闭，存档待封仍按原局激活，丢失旧局时只按恢复原因激活一次',t=>{
  const app = fixture(t)
  const {room} = app.table(2)
  app.ban(1,'permanent')
  app.win(room)
  app.restart(false)
  t.mock.timers.tick(2500)
  assert.equal(app.audit()[0].reason,'settled')
  assert.equal(app.history.list(1).stats.count,1)
  app.restart()
  assert.equal(app.info(1).player.ban.status,'active')
  const p = app.open(5)
  p.send('practice')
  app.ban(5)
  app.db.exec('DELETE FROM game_rooms')
  app.restart()
  assert.equal(app.audit()[1].reason,'recovered')
  assert.equal(app.info(5).player.ban.status,'active')
  assert.equal(app.history.list(5).stats.count,0)
})

test('限期精确截止，失效凭据不因解封或到期恢复，历史可连续查看',t=>{
  const app = fixture(t)
  for (const duration of ['1','7','30']) {
    const start = Date.now()
    app.ban(1,duration)
    assert.equal(app.info(1).player.ban.startsAt,start)
    const end = start+Number(duration)*day
    t.mock.timers.setTime(end-1)
    assert.equal(app.service.restricted(1),true)
    t.mock.timers.setTime(end)
    assert.equal(app.service.restricted(1),false)
    assert.equal(app.info(1).player.ban,null)
    assert.equal(app.record(1)[0].endedAt,end)
    assert.equal(app.record(1)[0].status,'expired')
    assert.equal(app.db.prepare('SELECT 1 FROM account_sessions WHERE uid=1').get(),undefined)
  }
  app.ban(1,'permanent')
  t.mock.timers.setTime(Date.now()+365*day)
  assert.equal(app.service.restricted(1),true)
  app.unban(1)
  assert.deepEqual(app.record(1).map(row=>row.status),['lifted','expired','expired','expired'])
})

test('旧版本已结算却保留了待封席位，恢复后清旧凭据、旧座位且不重复计分',t=>{
  const app = fixture(t)
  const {room} = app.table(2)
  app.win(room)
  t.mock.timers.tick(2000)
  // Simulate a hand ended by the old release, which did not know about bans.
  app.db.prepare(`INSERT INTO admin_player_bans(uid,actor,at,reason,duration,hand_id)
    VALUES(1,8,10000,'abuse',7,?)`).run(room.handId)
  app.restart()
  assert.equal(app.audit()[0].reason,'recovered')
  assert.equal(app.info(1).player.room,null)
  assert.equal(app.db.prepare('SELECT 1 FROM account_sessions WHERE uid=1').get(),undefined)
  const [back] = app.store.load()
  assert.equal(back.players[0].bot,true)
  assert.equal(back.players[1].uid,2)
  assert.equal(app.info(1).stats.count,1)
  app.db.exec("INSERT INTO account_sessions VALUES('stale',1,900000)")
  app.restart()
  assert.equal(app.audit().length,1)
  assert.equal(app.db.prepare('SELECT 1 FROM account_sessions WHERE uid=1').get(),undefined)
})

test('结算页封禁即刻释放与移交房主，队列玩家不留匹配资格',t=>{
  const app = fixture(t)
  const {room,people:[a,b]} = app.table(2)
  app.win(room)
  t.mock.timers.tick(2000)
  a.send('again',{code:room.code,round:1})
  app.ban(1)
  assert.equal(app.info(1).player.ban.status,'active')
  assert.equal(room.host,b.player)
  assert.equal(app.store.load()[0].host.uid,2)
  assert.equal(app.metrics.state().totalGames,1)
  const p = app.open(5)
  p.send('match')
  app.ban(5)
  for (const uid of [3,4,6]) app.open(uid).send('match')
  assert.equal(app.rooms.queues[0].waiting.size,3)
  assert.equal(app.rooms.rooms.size,1)
  app.open(7).send('match')
  assert.equal(app.rooms.rooms.size,2)
  assert.equal(app.rooms.seats.occupied(5),undefined)
})

test('接收密码后、异步校验返回前封禁，登录事务不再签发新 Cookie',async t=>{
  const app = fixture(t)
  const password = 'valid-password'
  const salt = Buffer.alloc(16)
  const hash = scryptSync(password,salt,32,{N:65536,r:8,p:2,maxmem:96*1024*1024})
  app.db.prepare('UPDATE accounts SET salt=?,verifier=? WHERE uid=1').run(salt,hash)
  async function login(interrupt) {
    const input = Buffer.from(JSON.stringify({email:'1@example.test',password}))
    const req = Object.assign(Readable.from([input]),{
      url:'/api/account/login',method:'POST',socket:{remoteAddress:'127.0.0.1'},
      headers:{host:'127.0.0.1',origin:'http://127.0.0.1','content-type':'application/json'},
    })
    const headers = {}
    const res = {statusCode:200,setHeader(k,v){headers[k]=v},end(data){this.data=JSON.parse(data)}}
    const finished = app.accounts.auth.handle(req,res)
    if (interrupt) {
      await setImmediate()
      assert.ok(req.readableEnded && !res.data)
      interrupt()
    }
    await finished
    return {...res,cookie:headers['Set-Cookie']}
  }
  const blocked = await login(()=>app.ban(1,'1'))
  assert.equal(blocked.statusCode,403)
  assert.match(blocked.data.error,/封禁/)
  assert.equal(blocked.cookie,undefined)
  assert.equal(app.db.prepare('SELECT 1 FROM account_sessions WHERE uid=1').get(),undefined)
  t.mock.timers.setTime(Date.now()+day)
  assert.ok((await login()).cookie)
})
