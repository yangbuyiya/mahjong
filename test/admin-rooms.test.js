import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Rooms } from '../server/rooms.js'
import { createWinWindow } from '../server/win-window.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { createHistory } from '../server/account/history.js'
import { initialize } from '../server/admin/store.js'
import { createRoomOperations, heartbeatPing, heartbeatPong } from '../server/admin/room-operations.js'
import { operationContext, operations } from '../server/admin/operations.js'

function fixture(t) {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:100000})
  const db=openDatabase(':memory:')
  db.exec('CREATE TABLE accounts(uid INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(1),(2)')
  db.exec(`CREATE TABLE account_sessions(key TEXT PRIMARY KEY,uid INTEGER,expires INTEGER);
    INSERT INTO account_sessions VALUES('key1',1,1000000),('key2',2,1000000)`)
  initialize(db,true)
  const store=createRoomStore(db,createHistory(db))
  const valid=db.prepare('SELECT 1 FROM account_sessions WHERE key=? AND expires>?')
  const accounts={auth:{valid:key=>!!valid.get(key,Date.now())}}
  const rooms=new Rooms({turn:300000,exchange:300000,bot:300000},accounts,store)
  const admin=createRoomOperations({rooms,db})
  t.after(()=>{admin.close(); rooms.dispose(); db.close()})
  function join(uid) {
    const ws=Object.assign(new EventEmitter(),{readyState:1,events:[],bufferedAmount:0})
    if (uid) ws.accountKey='key'+uid
    ws.send=text=>ws.events.push(JSON.parse(text))
    ws.close=()=>{ws.readyState=3; ws.emit('close')}
    const send=(type,fields)=>ws.emit('message',JSON.stringify({type,...fields}))
    rooms.attach(ws,null,true,uid ? {uid,name:'牌友'+uid} : null)
    send('hello',{name:'临时玩家'})
    return {ws,send,state:()=>ws.events.filter(e=>e.type==='state').at(-1)}
  }
  const a=join(1), b=join(2)
  a.send('create',{variant:'hongzhong'})
  const {code}=a.state()
  b.send('join',{code})
  const room=rooms.rooms.get(code)
  const detail=()=>admin.detail({query:new URLSearchParams({code})})
  function fields() {
    const {instance,version}=detail().room
    return {code,instance,version,requestId:randomUUID()}
  }
  function command(name,body) {
    const route=new Map(operations).get('rooms/'+name)
    const user={uid:1,role:'super'}
    const access={identify:()=>user,touch(){}}
    return admin[name](operationContext(route,{db,now:Date.now,access,user,event:{},body,rooms}))
  }
  const list=params=>admin.list({query:new URLSearchParams(params)})
  const fill=()=>a.send('fillBots',{code,round:1})
  return {a,b,rooms,db,room,store,join,code,detail,fields,command,list,fill}
}

test('三种模式的公开房间列表不含队列，区分保座、离线和无样本，旧快照时间未知',t=>{
  const {a,b,rooms,join,list,fill,detail,db,store,code}=fixture(t)
  const c=join()
  c.send('practice',{variant:'changsha'})
  const queue=join()
  queue.send('match',{variant:'sichuan'})
  assert.equal(list().total,2)
  assert.equal(list({status:'waiting'}).total,1)
  for (let i=0;i<3;i++) join().send('match',{variant:'sichuan'})
  assert.equal(list({mode:'match'}).total,1)
  assert.equal(list({variant:'changsha'}).items[0].bots,3)
  assert.equal(detail().room.createdAt,Date.now())
  assert.equal(detail().seats[0].latency,null)
  assert.equal(detail().room.hostSeat,0)
  assert.equal(detail().room.series.length,4)
  for (const params of [{code:'01'},{page:'0'},{abnormal:'2'},{mode:'queue'},{status:'all'},{variant:'all'}]) {
    assert.throws(()=>list(params),{status:400})
  }
  fill()
  assert.equal(detail().room.online,2)
  a.ws.close()
  b.ws.close()
  assert.equal(detail().room.active,false)
  assert.equal(list({code}).total,1)
  assert.equal(rooms.queues[0].waiting.size,0)
  assert.equal(store.load().find(r=>r.code===code).createdAt,Date.now())
  db.prepare("UPDATE game_rooms SET info=json_remove(info,'$.createdAt') WHERE code=?").run(code)
  assert.equal(store.load().find(r=>r.code===code).createdAt,undefined)
})

test('心跳前已失效的账号连接不计在线、不收通知，查询不清理凭据和保座',t=>{
  const {a,b,room,fill,fields,command,list,detail,db}=fixture(t)
  fill()
  const deadline=room.deadline
  a.ws.rtt={ms:12,time:performance.now()}
  db.prepare('UPDATE account_sessions SET expires=? WHERE uid=1').run(Date.now())
  assert.equal(list().items[0].online,1)
  const {seats}=detail()
  assert.equal(seats[0].online,false)
  assert.equal(seats[0].latency,null)
  assert.equal(seats[1].online,true)
  assert.equal(command('notify',{...fields(),text:'核对在线'}).sent,1)
  assert.equal(a.ws.events.filter(e=>e.type==='roomNotice').length,0)
  assert.equal(b.ws.events.filter(e=>e.type==='roomNotice').length,1)
  t.mock.timers.tick(10000)
  db.exec('DELETE FROM account_sessions WHERE uid=2')
  assert.equal(list().items[0].active,false)
  assert.equal(detail().room.online,0)
  assert.throws(()=>command('notify',{...fields(),text:'无人在线'}),{reason:'empty_room'})
  assert.equal(a.ws.readyState,1)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM account_sessions WHERE uid=1').get().n,1)
  assert.equal(room.players[0].ws,a.ws)
  assert.equal(room.deadline,deadline)
})

test('只匹配游戏心跳，语音挑战与过期包不产生延迟样本',t=>{
  const {a,detail}=fixture(t)
  const ws=a.ws
  ws.ping=key=>{ws.last=key}
  heartbeatPing(ws,0)
  heartbeatPong(ws,'other',9)
  assert.equal(detail().seats[0].latency,null)
  heartbeatPong(ws,ws.last,42)
  assert.equal(detail().seats[0].latency,42)
  heartbeatPing(ws,100)
  heartbeatPong(ws,ws.last,20000)
  assert.equal(ws.rtt.ms,42)
  ws.rtt.time=-31000
  assert.equal(detail().seats[0].latency,null)
})

test('只显示已提交的公开动作，隐藏暗杠、牌墙、未决选择，换局清空，最多20条',t=>{
  const {fill,room,detail,rooms}=fixture(t)
  fill()
  const g=room.game, originalDeadline=room.deadline
  g.logs.push('极密的杠牌')
  g.players[0].choice={type:'peng',payload:'私有'}
  g.players[1].melds=[{type:'anGang',tile:13}]
  g.phase='claim'
  g.call={type:'anGang',tile:13,seq:1}
  assert.equal(detail().events.length,0)
  rooms.onAdminRefresh(room)
  const response=detail()
  assert.equal(response.turn,null)
  assert.equal(response.remaining,g.wall.length)
  assert.equal(response.events[0].text,'东家 暗杠')
  assert.doesNotMatch(JSON.stringify(response),/极密|私有|choice|discards|melds|wall|hand|token|accountKey|options|cookie/)
  assert.equal(room.deadline,originalDeadline)
  for (let i=2;i<=22;i++) {
    g.call={type:'discard',seq:i,tile:0}
    g.last={seat:2}
    rooms.onAdminRefresh(room)
    rooms.onAdminRefresh(room)
  }
  assert.equal(detail().events.length,20)
  assert.equal(detail().events[0].text,'西家 打出一万')
  room.handId=randomUUID()
  rooms.onAdminRefresh(room)
  assert.equal(detail().events.length,0)
})

test('异常按进度和有效计时窗口判定，候场、正常展示与恢复不误报',t=>{
  const {rooms,room,fill,detail,list}=fixture(t)
  t.mock.timers.tick(61000)
  assert.deepEqual(detail().room.abnormal,[])
  fill()
  t.mock.timers.tick(59999)
  assert.equal(list({abnormal:'1'}).total,0)
  t.mock.timers.tick(1)
  assert.equal(list({abnormal:'1'}).total,1)
  room.game.players[1].choice={type:'pass'}
  rooms.onAdminRefresh(room)
  assert.equal(list({abnormal:'0'}).total,1)
  room.deadline=null
  assert.deepEqual(detail().room.abnormal,['缺少操作时钟'])
  room.game.phase='win'
  room.winWindow={endsAt:Date.now()+70000}
  rooms.onAdminRefresh(room)
  t.mock.timers.tick(70000)
  assert.deepEqual(detail().room.abnormal,[])
  t.mock.timers.tick(5000)
  assert.ok(detail().room.abnormal.includes('胡牌展示超时'))
  room.game.phase='turn'
  room.deadline=Date.now()+5000
  rooms.onAdminRefresh(room)
  assert.deepEqual(detail().room.abnormal,[])
  assert.ok(rooms.rooms.has(room.code))
})

test('房间通知不跨桌、不改时限，受限频和审计保护，离线不补发',t=>{
  const {a,b,db,room,fill,join,fields,command}=fixture(t)
  const other=join()
  other.send('practice')
  fill()
  const deadline=room.deadline
  const count=p=>p.ws.events.filter(e=>e.type==='roomNotice').length
  for (const text of ['   ','字'.repeat(121),'第一行\n第二行']) {
    assert.throws(()=>command('notify',{...fields(),text}),{status:400})
  }
  const body={...fields(),text:'<示例> 仅本房间'}
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT,'test'); END")
  assert.throws(()=>command('notify',body))
  assert.equal(count(a),0)
  db.exec('DROP TRIGGER broken')
  assert.equal(command('notify',body).sent,2)
  assert.throws(()=>command('notify',body),{reason:'duplicate'})
  assert.throws(()=>command('notify',{...fields(),text:'第二次'}),{status:429})
  assert.deepEqual([count(a),count(b),count(other)],[1,1,0])
  assert.equal(room.deadline,deadline)
  const meta=db.prepare('SELECT * FROM admin_operations').get()
  assert.equal(meta.delivered,2)
  assert.ok(!JSON.stringify(meta).includes(body.text))
  b.ws.close()
  t.mock.timers.tick(10000)
  assert.equal(command('notify',{...fields(),text:'字'.repeat(120)}).sent,1)
  a.ws.close()
  t.mock.timers.tick(10000)
  assert.throws(()=>command('notify',{...fields(),text:'空房'}),{reason:'empty_room'})
})

test('处置确认绑定房间实例、席位、局次及状态，正常出牌不影响确认',t=>{
  const {rooms,room,command,fields,fill}=fixture(t)
  const confirm=()=>({...fields(),reason:'requested'})
  const original=confirm()
  room.players.reverse()
  rooms.onAdminRefresh(room)
  assert.throws(()=>command('dissolve',original),{status:409})
  const old=confirm()
  fill()
  assert.throws(()=>command('dissolve',old),{status:409})
  const before=confirm()
  room.game.step++
  rooms.onAdminRefresh(room)
  assert.equal(fields().version,before.version)
  room.game.phase='over'
  rooms.onAdminRefresh(room)
  assert.throws(()=>command('dissolve',before),{reason:'stale'})
  const ended=confirm()
  room.round++
  rooms.onAdminRefresh(room)
  assert.throws(()=>command('dissolve',ended),{status:409})
  const reused=confirm()
  const replacement={...room,adminObservation:null}
  rooms.rooms.set(room.code,replacement)
  rooms.onAdminRefresh(replacement)
  assert.throws(()=>command('dissolve',reused),{reason:'stale'})
  clearTimeout(room.timer)
})

for (const stage of ['候场','出牌','展示']) {
  test('整桌解散'+stage+'时保留旧成绩，失败可恢复，成功不复活',t=>{
    const {a,b,db,room,rooms,store,fields,command,fill}=fixture(t)
    db.exec("INSERT INTO game_settlements VALUES('older',1); INSERT INTO history VALUES(1,'older',1,'private',0,8,0,'{}')")
    if (stage!=='候场') {
      fill()
      room.game.players[0].score=10
      if (stage==='展示') {
        room.game.phase='win'
        room.game.win={seq:1,winners:[0],tile:3}
        room.winWindow=createWinWindow(room.round,room.game.step,Date.now(),1000)
      }
      store.save(room)
      rooms.onAdminRefresh(room)
    }
    const body={...fields(),reason:'stuck'}
    db.exec("CREATE TRIGGER fault BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT,'test'); END")
    assert.throws(()=>command('dissolve',body))
    assert.ok(rooms.rooms.has(room.code))
    assert.equal(store.load().length,1)
    assert.ok(!a.ws.events.some(e=>e.type==='roomDissolved'))
    db.exec('DROP TRIGGER fault')
    b.ws.close()
    const revoked=[]
    rooms.voice={revoke:ws=>revoked.push(ws),reset(){}}
    command('dissolve',body)
    assert.equal(rooms.rooms.size,0)
    assert.ok(revoked.includes(a.ws))
    assert.equal(a.state().screen,'lobby')
    assert.equal(a.ws.events.filter(e=>e.type==='roomDissolved').length,1)
    assert.equal(store.load().length,0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM game_settlements').get().n,1)
    assert.equal(db.prepare('SELECT sum(score) AS n FROM history').get().n,8)
    assert.throws(()=>command('dissolve',body),{status:409})
    assert.equal(db.prepare("SELECT count(*) AS n FROM admin_audit WHERE action='dissolve'").get().n,1)
    t.mock.timers.tick(310000)
    assert.equal(rooms.rooms.size,0)
    const restored=new Rooms({},null,store)
    assert.equal(restored.rooms.size,0)
    restored.dispose()
  })
}
