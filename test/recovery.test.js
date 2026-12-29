import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Rooms } from '../server/rooms.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { createHistory } from '../server/account/history.js'
import { dayOf, metricsStore } from '../server/admin/metrics-store.js'

// Real room commands and SQL transactions with a deterministic clock. The
// separate crash test covers actual TCP, processes and WAL restart.
function fixture(t,variant='hongzhong',runtime) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000})
  const db=openDatabase(':memory:')
  db.exec('CREATE TABLE accounts(uid INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(1),(2)')
  const history=createHistory(db)
  const store=createRoomStore(db,history)
  const timing={turn:240000,exchange:240000,bot:700,win:2000}
  let service=new Rooms(timing,null,store,null,runtime)
  t.after(()=>{service.dispose(); db.close()})
  const restart=()=>{
    service.dispose()
    t.mock.timers.tick(60000)
    service=new Rooms(timing,null,store,null,runtime)
    return service
  }
  function join(uid,token,accountKey,seatConfirm=true) {
    const ws=Object.assign(new EventEmitter(),{readyState:1,events:[],accountKey})
    ws.send=data=>ws.events.push(JSON.parse(data))
    ws.close=code=>{ws.readyState=3; ws.closed=code; ws.emit('close')}
    const send=(type,fields)=>ws.emit('message',JSON.stringify({type,...fields}))
    service.attach(ws,null,true,{uid,name:'同名'})
    send('hello',{seatConfirm,token})
    const welcome=ws.events[0]
    return {ws,send,welcome,token:welcome?.token,state:()=>ws.events.at(-1)}
  }
  const a=join(1), b=join(2)
  a.send('create',{variant})
  const code=a.state().code
  b.send('join',{code})
  a.send('fillBots',{code,round:1})
  const room=service.rooms.get(code)
  if (variant==='hongzhong') {
    room.game.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
    room.game.wall.splice(-2,2,0,27)
    service.refresh(room)
  }
  return {db,history,store,restart,join,a,b,room,code,service}
}

test('好友桌恢复原约定和出牌时间，不追用新默认或因设置损坏阻止原桌回座',t=>{
  let settings={rounds:8,turnSeconds:15,available:true}
  const {restart,join,a,service}=fixture(t,'hongzhong',{read:()=>settings})
  assert.equal(a.state().deadline-Date.now(),15000)
  settings={rounds:4,turnSeconds:20,available:false}
  t.mock.timers.tick(1000)
  service.checkpoint()
  restart()
  const restored=join(1,a.token).state()
  assert.deepEqual([restored.series.length,restored.series.seconds],[8,15])
  assert.equal(restored.deadline-Date.now(),14000)
  const guest=join()
  for (const action of ['practice','match','create']) {
    guest.send(action)
    assert.match(guest.state().message,/系统设置异常/)
  }
  settings.available=true
  guest.send('create')
  assert.equal(guest.state().series.length,4)
})

test('正常停服保存剩余的八秒，停机一分钟不扣时间',t=>{
  const {service,a,restart,join}=fixture(t,'sichuan')
  t.mock.timers.tick(232000)
  service.checkpoint()
  restart()
  const host=join(1,a.token)
  assert.equal(host.state().deadline-Date.now(),8000)
})

test('重启后三分钟仍可认回原座，临时代打不撤销，不改变主动托管', t=>{
  const {a,b,room,code,restart,join}=fixture(t,'sichuan')
  b.send('trustee',{code,round:1,enabled:true})
  const service=restart()
  const host=join(1,a.token)
  assert.equal(host.welcome.restored,true)
  assert.notEqual(host.state().id,room.id)
  assert.equal(host.state().players[1].recovering,true)
  t.mock.timers.tick(700)
  const current=service.rooms.get(code)
  const choice=structuredClone(current.game.players[1].choice)
  assert.equal(choice.tiles.length,3)
  t.mock.timers.tick(180000)
  const friend=join(2,b.token)
  assert.equal(friend.state().seat,1)
  assert.equal(friend.state().players[1].recovering,undefined)
  assert.ok(friend.state().players[1].trustee)
  friend.send('trustee',{code,round:1,enabled:false})
  assert.equal(friend.state().game.options,null)
  assert.deepEqual(current.game.players[1].choice,choice)
  assert.equal(friend.state().deadline-Date.now(),59300)
})

test('全员未归时电脑完成本局，正常记分并删除房间，旧凭据只回大厅',t=>{
  const {restart,join,a,store,history,db}=fixture(t)
  const metrics=metricsStore(db,Date.now())
  store.onSettlement=metrics.settlement
  const restored=restart()
  t.mock.timers.tick(700)
  assert.equal(store.load()[0].game.phase,'win')
  assert.equal(history.list(1).stats.count,0)
  t.mock.timers.tick(2000)
  assert.equal(restored.rooms.size,0)
  assert.equal(restored.sessions.size,0)
  assert.deepEqual(store.load(),[])
  assert.equal(history.list(1).stats.score,12)
  assert.equal(history.list(2).stats.score,-4)
  const day=dayOf(Date.now())
  assert.equal(metrics.state().totalGames,1)
  assert.equal(metrics.games(day,day)[0].duration_ms,2700)
  restart()
  assert.equal(join(1,a.token).state().screen,'lobby')
  assert.equal(history.list(1).stats.count,1)
  assert.equal(metrics.state().totalGames,1)
})

test('胡牌展示和局间各重启一次，保留约局和准备状态，不重放结算，原桌继续',t=>{
  const {restart,join,a,b,room,code,history}=fixture(t)
  a.send('act',{id:room.id,action:{type:'hu'}})
  assert.equal(a.state().game.phase,'win')
  const first=room.handId
  restart()
  const host=join(1,a.token)
  join(2,b.token)
  t.mock.timers.tick(2000)
  const settled=host.state()
  assert.equal(settled.game.phase,'over')
  assert.equal(settled.series.history.length,1)
  assert.equal(settled.series.members[0].total,12)
  host.send('again',{code,round:1})
  const restored=restart()
  const back=join(1,a.token)
  const friend=join(2,b.token)
  assert.equal(back.state().players[0].nextReady,true)
  friend.send('again',{code,round:1})
  assert.equal(back.state().round,2)
  assert.equal(back.state().code,code)
  assert.equal(back.state().series.members[0].total,12)
  assert.notEqual(restored.rooms.get(code).handId,first)
  assert.equal(history.list(1).stats.count,1)
})

test('重启回桌后再次短暂掉线，跨过结算仍能在普通保座期内回来',t=>{
  const {restart,join,a,b,code}=fixture(t)
  restart()
  const host=join(1,a.token)
  const friend=join(2,b.token)
  host.send('act',{id:host.state().id,action:{type:'hu'}})
  friend.ws.close()
  t.mock.timers.tick(2100)
  const back=join(2,b.token)
  assert.equal(back.state().game.phase,'over')
  assert.equal(back.state().seat,1)
  assert.equal(back.state().code,code)
  assert.equal(back.state().players[1].bot,false)
})

test('重启后有人短暂回来又全桌离线，电脑仍完成本局后散桌',t=>{
  const {restart,join,a,history}=fixture(t)
  const restored=restart()
  join(1,a.token).ws.close()
  t.mock.timers.tick(700)
  t.mock.timers.tick(2000)
  assert.equal(restored.rooms.size,0)
  assert.equal(history.list(1).stats.count,1)
})

test('原房主未归且仍有其他真人时移交房主，独自准备回原房等朋友', t=>{
  const {restart,join,b,code}=fixture(t)
  restart()
  const friend=join(2,b.token)
  t.mock.timers.tick(700)
  t.mock.timers.tick(2000)
  assert.equal(friend.state().hostSeat,1)
  friend.send('again',{code,round:1})
  assert.equal(friend.state().screen,'room')
  assert.equal(friend.state().code,code)
  assert.equal(friend.state().players.length,1)
  assert.equal(friend.state().series.members[0].total,-4)
})

test('确认交接时写盘失败转移回滚，两端断线重连，恢复后原端凭据接回原座',t=>{
  const {service,a,db,join,code}=fixture(t,'sichuan')
  service.accounts={auth:{valid:key=>key==='mobile'}}
  service.seats.login(1,'mobile')
  const mobile=join(1,undefined,'mobile')
  // 提示阶段不写盘：原端保持连接与控制权，待确认会话看不到手牌
  assert.ok(mobile.welcome.seatHeld)
  assert.equal(mobile.welcome.hand,undefined)
  assert.equal(a.ws.closed,undefined)
  db.exec("CREATE TRIGGER broken BEFORE UPDATE ON game_seats BEGIN SELECT RAISE(ABORT,'test'); END")
  t.mock.method(console,'error',()=>{})
  mobile.send('takeover',{action:'confirm',id:mobile.welcome.seatOffer.id})
  assert.equal(mobile.ws.closed,1011)
  assert.equal(a.ws.closed,1011)
  assert.equal(mobile.ws.events.some(m=>m.handoff),false)
  db.exec('DROP TRIGGER broken')
  t.mock.timers.tick(2000)
  const original=join(1,a.token)
  assert.equal(original.state().code,code)
  assert.deepEqual(original.state().game.hand,a.state().game.hand)
})

test('仅最近控制会话可在进程重开后无令牌回座，旧快照仍认原令牌',t=>{
  const {service,a,join,restart,db,code}=fixture(t,'sichuan')
  const auth={auth:{valid:()=>true}}
  service.accounts=auth
  const original=join(1,a.token,'device-a')
  original.send('trustee',{code,round:1,enabled:true})
  original.ws.close(1000)
  const online=restart()
  online.accounts=auth
  assert.equal(join(1,original.token,'device-b').state().screen,'lobby')
  assert.equal(join(undefined,original.token).state().screen,'lobby')
  const resumed=join(1,undefined,'device-a')
  assert.equal(resumed.state().code,code)
  assert.equal(resumed.state().players[0].trustee,true)
  assert.notEqual(resumed.token,original.token)
  assert.doesNotMatch(JSON.stringify(resumed.state()),/controller|device-a/)
  db.exec("UPDATE game_seats SET seats=json_remove(seats,'$[0].controller')")
  restart().accounts=auth
  assert.equal(join(1,undefined,'device-a').state().screen,'lobby')
  const legacy=join(1,resumed.token,'device-a')
  assert.equal(legacy.state().code,code)
  legacy.send('leave',{code,round:1,screen:'game'})
  assert.equal(join(1,undefined,'device-a').state().screen,'lobby')
})

test('接管确认绑定连接、授权时限和局次，旧客户端、跨账号、重放均无效',t=>{
  const {service,a,room,join}=fixture(t,'sichuan')
  service.accounts={auth:{valid:()=>true}}
  service.seats.login(1,'legacy')
  const legacy=join(1,undefined,'legacy',false)
  assert.equal(legacy.welcome.seatOffer,undefined)
  legacy.send('takeover',{action:'request'})
  assert.equal(legacy.state().type,'error')
  const mobile=join(1,undefined,'mobile')
  const other=join(2,undefined,'other')
  const request=()=>{
    mobile.send('takeover',{action:'request'})
    assert.equal(mobile.state().type,'seatOffer')
    return {action:'confirm',id:mobile.state().id}
  }
  const expired=request()
  t.mock.timers.tick(60001)
  mobile.send('takeover',expired)
  assert.match(mobile.state().message,/过期/)
  const stale=request()
  room.round++
  mobile.send('takeover',stale)
  assert.match(mobile.state().message,/过期/)
  room.round--
  const valid=request()
  other.send('takeover',valid)
  assert.equal(other.state().type,'error')
  assert.equal(a.ws.closed,undefined)
  assert.equal(mobile.ws.events.some(m=>m.game),false)
  mobile.send('takeover',valid)
  assert.equal(a.ws.closed,4002)
  assert.deepEqual(mobile.state().game.hand,a.state().game.hand)
  mobile.send('takeover',valid)
  assert.equal(mobile.state().type,'error')
  assert.equal(mobile.ws.events.filter(m=>m.handoff).length,1)
})

test('写入故障不发送未提交的局面，恢复后可从最后一次提交继续',t=>{
  const {db,service,a,room,join}=fixture(t)
  const last=a.state()
  db.exec("CREATE TRIGGER broken BEFORE UPDATE ON game_snapshots BEGIN SELECT RAISE(ABORT,'disk full'); END")
  t.mock.method(console,'error',()=>{})
  a.send('act',{id:room.id,action:{type:'hu'}})
  assert.equal(a.ws.closed,1011)
  assert.equal(a.state(),last)
  assert.ok(service.failed)
  db.exec('DROP TRIGGER broken')
  t.mock.timers.tick(2000)
  assert.equal(service.failed,false)
  const host=join(1,a.token)
  assert.equal(host.state().game.phase,'turn')
  assert.equal(host.state().game.options.hu,true)
})
