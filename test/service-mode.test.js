import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Rooms } from '../server/rooms.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { createHistory } from '../server/account/history.js'
import { metricsStore } from '../server/admin/metrics-store.js'
import { playerPolicy } from '../server/admin/players-policy.js'
import { installPlayers } from '../server/admin/players-store.js'
import { createServiceMode } from '../server/admin/service-mode.js'
import { initialize, random } from '../server/admin/store.js'
import { operationContext, siteOperations } from '../server/admin/operations.js'
import { VoiceService } from '../server/voice/index.js'

class Socket extends EventEmitter {
  readyState=1
  voiceEligible=true
  events=[]
  send(data) { this.events.push(JSON.parse(data)) }
  frame(type,fields={}) { this.emit('message',JSON.stringify({type,...fields})) }
  last(type='state') { return this.events.findLast(item=>item.type===type) }
  close(code) { this.code=code; this.readyState=3; this.emit('close') }
}

function setup(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const db=openDatabase(':memory:')
  db.exec(`CREATE TABLE accounts(uid INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE account_sessions(key TEXT PRIMARY KEY,uid INTEGER);
    INSERT INTO accounts VALUES(1,'甲'),(2,'乙'),(3,'丙'),(4,'丁');`)
  const history=createHistory(db)
  const store=createRoomStore(db,history)
  const metrics=metricsStore(db,Date.now())
  store.onSettlement=metrics.settlement
  initialize(db,true)
  installPlayers(db)
  const f={db,history,store,metrics,role:'super',broadcasts:[]}
  f.restart=(guest=false)=>{
    f.mode?.close()
    f.rooms?.dispose()
    f.rooms?.voice.close()
    f.mode=createServiceMode({db})
    const accounts=guest ? null : {db,auth:{valid:()=>true,closeSessions(){},setGamePolicy(){}}}
    const rooms=f.rooms=new Rooms({bot:700,win:2000,turn:90000},accounts,store,f.mode)
    rooms.voice=new VoiceService(rooms,{iceServers:()=>[]})
    if (accounts) playerPolicy({db,rooms,accounts,now:Date.now})
    else delete store.onHandEnd
    f.mode.bind({rooms,changed:()=>f.broadcasts.push(f.mode.publicState())})
  }
  f.restart()
  t.after(()=>{f.rooms.dispose();f.rooms.voice.close();f.mode.close();db.close()})
  f.post=(action,fields={})=>{
    const user={uid:4,role:'super'}
    const route=new Map(siteOperations).get('serviceMode/'+action)
    const ctx=operationContext(route,{db,user,now:Date.now,event:{},
      body:{requestId:random(16),version:String(f.mode.publicState().version),...fields},
      access:{identify:()=>({...user,role:f.role}),touch(){}},
    })
    return f.mode[action](ctx)
  }
  f.prepare=fields=>f.post('prepare',{message:'升级演练',expectedAt:'200000',...fields})
  f.list=(role='super')=>f.mode.list({user:{role}})
  f.connect=(uid,token,accountKey=uid && 'key-'+uid)=>{
    const ws=new Socket()
    ws.accountKey=accountKey
    f.rooms.attach(ws,null,true,uid ? {uid,name:'牌友'+uid} : undefined)
    ws.frame('hello',{seatConfirm:true,token})
    return ws
  }
  f.privateRoom=()=>{
    const host=f.connect(1),friend=f.connect(2)
    host.frame('create',{variant:'hongzhong'})
    const {code}=host.last()
    host.frame('configureSeries',{code,round:1,length:8,seconds:20})
    friend.frame('join',{code})
    host.frame('fillBots',{code,round:1})
    return {host,friend,code,room:f.rooms.rooms.get(code)}
  }
  return f
}

function win(f,room,ws) {
  room.game.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
  room.game.wall.splice(-2,2,0,27)
  f.rooms.refresh(room)
  ws.frame('act',{id:room.id,action:{type:'hu'}})
  assert.equal(room.game.phase,'win')
}

function voice(f,game) {
  const {code,round}=game.last()
  game.frame('voiceTicket',{code,round,request:'voice'})
  const ws=new Socket()
  f.rooms.voice.attach(ws,game.accountKey)
  ws.frame('join',{ticket:game.last('voiceTicket').ticket})
  assert.ok(ws.last('joined'))
  return ws
}

test('原游客库和无库实例正常开放，旧状态缺失或损坏不重新开放',t=>{
  assert.equal(createServiceMode({db:null}).publicState().phase,'open')
  const f=setup(t)
  assert.equal(f.list().phase,'open')
  f.restart(true)
  assert.equal(f.list().version,0)
  f.prepare()
  f.restart(true)
  assert.equal(f.list().phase,'preparing')
  const guest=f.connect()
  guest.frame('practice')
  assert.match(guest.last('error').message,/维护/)
  t.mock.timers.tick(150000)
  assert.equal(f.list().phase,'preparing')
  t.mock.method(console,'error',()=>{})
  f.db.exec("UPDATE admin_service_mode SET phase='open',message='',expected_at=NULL")
  assert.equal(f.mode.healthy(),false)
  f.restart()
  assert.equal(f.mode.publicState().phase,'maintenance')
  f.db.exec('DELETE FROM admin_service_mode')
  f.restart()
  assert.equal(f.mode.healthy(),false)
  assert.throws(()=>f.prepare(),{reason:'unavailable'})
  f.db.exec('DROP TABLE admin_service_mode')
  f.restart()
  assert.equal(f.mode.healthy(),false)
})

test('时间和文本校验，版本竞争，撤权与重复操作不会触发第二次广播',t=>{
  const f=setup(t)
  for (const message of ['','  ','字'.repeat(121),'x\n','\u200b提示']) assert.throws(()=>f.prepare({message}),{reason:'mode_message'})
  for (const expectedAt of ['','100000','0900000','1.5','Infinity']) assert.throws(()=>f.prepare({expectedAt}),{reason:'mode_time'})
  const requestId=random(16)
  f.prepare({message:'🀄'.repeat(120),requestId})
  assert.throws(()=>f.prepare({requestId}),{reason:'duplicate'})
  assert.throws(()=>f.post('cancel',{version:'0'}),{reason:'mode_conflict'})
  f.role='viewer'
  assert.throws(()=>f.post('cancel'),{reason:'forbidden'})
  f.role='super'
  f.post('update',{message:'<b>升级</b>',expectedAt:'300000'})
  for (const role of ['admin','viewer']) {
    assert.deepEqual(Object.keys(f.list(role)).sort(),['expectedAt','message','now','phase','playing','queued','version','waiting'])
  }
  assert.equal(f.list().message,'<b>升级</b>')
  assert.equal(f.broadcasts.length,2)
  f.post('cancel')
  assert.equal(f.list().phase,'open')
  assert.equal(f.prepare().cycle,2)
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM admin_service_cycles').get().n,2)
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM admin_audit').all()),/升级|🀄/)
})

test('准备审计与清桌共用事务，等待房、邀请、排队和语音在提交后释放',t=>{
  const f=setup(t)
  const host=f.connect(1),friend=f.connect(2),other=f.connect(3)
  host.frame('friend',{action:'request',target:2})
  friend.frame('friend',{action:'approve',id:friend.last('friends').incoming[0].id})
  host.frame('create')
  const {code}=host.last()
  const call=voice(f,host)
  host.frame('friend',{action:'invite',target:2})
  const {id}=friend.last('invitations').items[0]
  other.frame('match')
  f.db.exec("CREATE TRIGGER stop BEFORE INSERT ON admin_site_audit BEGIN SELECT RAISE(ABORT,'disk'); END")
  assert.throws(()=>f.prepare())
  assert.equal(f.list().waiting,1)
  assert.equal(f.list().queued,1)
  assert.equal(f.store.load().length,1)
  assert.equal(f.rooms.friends.invites.records.size,1)
  assert.equal(call.readyState,1)
  f.db.exec('DROP TRIGGER stop')
  f.prepare()
  assert.equal(f.list().clear,true)
  assert.equal(f.rooms.voice.active.size,0)
  assert.equal(call.code,4403)
  assert.deepEqual(friend.last('invitations').items,[])
  assert.equal(friend.last('friends').friends[0].available,false)
  assert.equal(host.last().screen,'lobby')
  assert.equal(other.last().screen,'lobby')
  assert.equal(f.metrics.state().totalGames,0)
  f.post('cancel')
  assert.equal(friend.last('friends').friends[0].available,true)
  friend.frame('friend',{action:'accept',id})
  assert.equal(friend.last('friendResult').ok,false)
  f.restart()
  assert.equal(f.list().queued,0)
  assert.equal(f.list().waiting,0)
  assert.equal(f.rooms.rooms.has(code),false)
})

test('八局约局第三局停在胡牌展示，保留语音和接管，完成第三局累计并只激活一次封禁',t=>{
  const f=setup(t)
  const {host,friend,code,room}=f.privateRoom()
  for (const round of [1,2]) {
    win(f,room,host)
    t.mock.timers.tick(2000)
    for (const socket of [host,friend]) socket.frame('again',{code,round})
  }
  assert.equal(room.round,3)
  win(f,room,host)
  const call=voice(f,host)
  f.prepare()
  assert.equal(f.list().playing,1)
  assert.equal(call.readyState,1)
  assert.throws(()=>f.post('confirm'),{reason:'mode_busy'})
  f.rooms.seats.login(1,'next')
  const mobile=f.connect(1,null,'next')
  // 新端登录只提示，主动确认后才接管，旧端语音随转移撤销
  assert.equal(mobile.last('welcome').seatHeld,true)
  mobile.frame('takeover',{action:'confirm',id:mobile.last('welcome').seatOffer.id})
  assert.equal(mobile.last('welcome').handoff,true)
  assert.equal(call.code,4403)
  const nextCall=voice(f,mobile)
  f.db.prepare(`INSERT INTO admin_player_bans(uid,actor,at,reason,duration,hand_id)
    VALUES(2,4,?,'other',1,?)`).run(Date.now(),room.handId)
  t.mock.timers.tick(2000)
  assert.equal(nextCall.code,4403)
  assert.equal(friend.code,4003)
  const final=mobile.events.find(item=>item.maintenanceEnd)
  assert.equal(final.game.phase,'over')
  assert.equal(final.round,3)
  assert.equal(final.series.length,8)
  assert.equal(final.series.history.length,3)
  assert.equal(final.series.members[0].total,36)
  assert.equal(mobile.last().screen,'lobby')
  assert.equal(f.history.list(1).stats.count,3)
  assert.equal(f.history.list(2).stats.count,3)
  assert.equal(f.metrics.state().totalGames,3)
  assert.equal(f.list().clear,true)
  mobile.frame('again',{code,round:3})
  assert.match(mobile.last('error').message,/维护/)
  f.restart()
  assert.equal(f.rooms.rooms.size,0)
  assert.equal(f.history.list(1).stats.count,3)
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM admin_audit WHERE action='activate' AND reason='settled'").get().n,1)
})

test('已结算等待桌返回原成绩，无第四人重连发牌或重复结算',t=>{
  const f=setup(t)
  const {host,friend,room,code}=f.privateRoom()
  win(f,room,host)
  t.mock.timers.tick(2000)
  host.frame('again',{code,round:1})
  friend.close()
  f.prepare()
  assert.equal(host.events.find(e=>e.maintenanceEnd).round,1)
  assert.equal(f.connect(2,friend.last('welcome').token).last().screen,'lobby')
  assert.equal(f.history.list(1).stats.count,1)
  assert.equal(f.list().clear,true)
})

test('纯游客匹配和练习在准备期完成，游客合法重连，重启无人在线照常托管',t=>{
  const f=setup(t)
  const people=Array.from({length:5},()=>f.connect())
  people.forEach((ws,i)=>ws.frame(i<4?'match':'practice',{variant:'hongzhong'}))
  const [match,practice]=[...f.rooms.rooms.values()]
  f.prepare()
  assert.equal(f.list().playing,2)
  const guest=f.connect(undefined,people[0].last('welcome').token)
  assert.equal(guest.last().code,match.code)
  assert.equal(f.connect(undefined,random(32)).last().screen,'lobby')
  win(f,match,guest)
  win(f,practice,people[4])
  f.restart()
  assert.equal(f.list().playing,2)
  t.mock.timers.tick(2000)
  assert.equal(f.list().clear,true)
  assert.equal(f.metrics.state().totalGames,2)
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM history').get().n,0)
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM game_settlements').get().n,2)
})

for (const after of [false,true]) test('结算提交'+(after?'后':'前')+'故障，临时空列表禁止确认，重载后不重复计分',t=>{
  const f=setup(t)
  const {host,room}=f.privateRoom()
  f.prepare()
  win(f,room,host)
  t.mock.method(console,'error',()=>{})
  if (after) f.store.onHandEnd=()=>()=>{throw Error('lost response')}
  else f.db.exec("CREATE TRIGGER stop BEFORE DELETE ON game_rooms BEGIN SELECT RAISE(ABORT,'disk'); END")
  t.mock.timers.tick(2000)
  assert.equal(f.list().blocker,'recovering')
  assert.equal(f.rooms.rooms.size,0)
  assert.throws(()=>f.post('confirm'),{reason:'mode_busy'})
  assert.equal(f.history.list(1).stats.count,Number(after))
  if (!after) f.db.exec('DROP TRIGGER stop')
  t.mock.timers.tick(2000)
  if (!after) t.mock.timers.tick(2000)
  assert.equal(f.list().clear,true)
  assert.equal(f.history.list(1).stats.count,1)
  assert.equal(f.metrics.state().totalGames,1)
  f.db.exec("INSERT INTO game_rooms VALUES('123456','{}')")
  assert.equal(f.list().blocker,'storage')
  assert.throws(()=>f.post('confirm'),{reason:'mode_busy'})
})
