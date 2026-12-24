import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { Rooms } from '../server/rooms.js'
import { createHistory } from '../server/account/history.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'

// Keep the real command dispatcher, room engine and SQL transactions. Stub only
// the transport and login validation so competing decisions can be ordered and
// the deadline can be reached without firing a delayed timer first.
function table(t,variant='sichuan') {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const db = openDatabase(':memory:')
  db.exec('CREATE TABLE accounts(uid INTEGER PRIMARY KEY,name TEXT NOT NULL)')
  const add = db.prepare('INSERT INTO accounts VALUES(?,?)')
  const names = ['游客','房主','同名','同名','金闪闪','小满','晴川']
  for (let i=1;i<names.length;i++) add.run(i,names[i])
  const history = createHistory(db)
  const store = createRoomStore(db,history)
  const rooms = new Rooms({bot:60000,win:1000},{db,auth:{valid:()=>true}},store)
  t.after(()=>{rooms.dispose();db.close()})
  function connect(uid,token) {
    const events = []
    const ws = Object.assign(new EventEmitter(),{readyState:1,accountKey:uid?'test-'+uid:undefined})
    ws.send = data=>events.push(JSON.parse(data))
    ws.close = code=>{ws.readyState=3;ws.closed=code;ws.emit('close')}
    const last = type=>events.findLast(m=>m.type===type)
    const send = (type,fields)=>ws.emit('message',JSON.stringify({type,...fields}))
    const state = ()=>last('state')
    const social = ()=>last('friends')
    const invites = ()=>last('invitations').items
    function friend(action,fields={},ok=true) {
      const mark = events.length
      send('friend',{action,...fields})
      const replies = events.slice(mark).filter(m=>m.type==='friendResult')
      assert.equal(replies.length,1,action)
      assert.equal(replies[0].ok,ok,replies[0].message)
      return replies[0]
    }
    rooms.attach(ws,null,true,uid ? {uid,name:names[uid]} : undefined)
    send('hello',{name:names[0],token})
    return {uid,ws,events,last,send,state,social,invites,friend,token:last('welcome').token}
  }
  const room = p=>rooms.rooms.get(p.state().code)
  const start = p=>p.send('create',{variant})
  const join = (p,host)=>p.send('join',{code:host.state().code})
  return {db,history,store,rooms,room,connect,start,join}
}

function pair(a,b) {
  a.friend('request',{target:b.uid})
  b.friend('approve',{id:b.social().incoming.find(p=>p.uid===a.uid).id})
}
function invite(host,recipient) {
  const count = host.state().players.length
  host.friend('invite',{target:recipient.uid})
  assert.equal(host.state().players.length,count)
  const item = recipient.invites().find(m=>m.name===host.state().name)
  assert.ok(item?.id)
  assert.equal(item.expiresAt-Date.now(),30000)
  assert.equal(item.count,count)
  assert.deepEqual(Object.keys(item).sort(),['count','expiresAt','id','length','name','seconds','variant'])
  return item.id
}
function waiting(t,variant) {
  const setup = table(t,variant)
  const host = setup.connect(1), friend = setup.connect(4)
  pair(host,friend)
  setup.start(host)
  return {...setup,host,friend,code:host.state().code}
}

test('准备维护的准入检查在发送和接受好友邀请之前生效',t=>{
  const {rooms,host,friend}=waiting(t)
  const id=invite(host,friend)
  rooms.serviceMode={publicState:()=>({phase:'preparing'})}
  assert.match(friend.friend('accept',{id},false).message,/维护/)
  assert.match(host.friend('invite',{target:friend.uid},false).message,/维护/)
  assert.equal(host.state().players.length,1)
  assert.equal(friend.state().screen,'lobby')
})

for (const elapsed of [29999,30000,30001]) {
  test('邀请发出 '+elapsed+' 毫秒后处理，清理回调延迟也不延长时限',t=>{
    const {host,friend} = waiting(t)
    const id = invite(host,friend)
    // setTime deliberately does not run timers.
    t.mock.timers.setTime(Date.now()+elapsed)
    const valid = elapsed<30000
    friend.friend('accept',{id},valid)
    assert.equal(host.state().players.length,valid?2:1)
    assert.equal(friend.state().screen,valid?'room':'lobby')
    assert.deepEqual(friend.invites(),[])
    friend.friend('accept',{id},false)
  })
}

test('同一轮推送中共享好友只读一份资料，其他在线好友的邀请偏好也只查一次',t=>{
  const {rooms,connect} = table(t)
  const [owner,a,b,c,other] = [1,2,3,4,5].map(id=>connect(id))
  for (const p of [a,b,c]) {
    pair(owner,p)
    pair(p,other)
  }
  const profiles = t.mock.method(rooms.friends.store,'list')
  const extra = t.mock.method(rooms.friends.store,'enabled')
  owner.friend('settings',{enabled:false})
  assert.deepEqual(profiles.mock.calls.map(call=>call.arguments[0]).sort(),[1,2,3,4])
  assert.deepEqual(extra.mock.calls.map(call=>call.arguments[0]),[5])
  for (const p of [a,b,c]) {
    assert.equal(p.social().friends.find(f=>f.uid===owner.uid).available,false)
    assert.equal(p.social().friends.find(f=>f.uid===other.uid).available,true)
  }
})

test('同一连接离开再回原房，等待中的邀请提示重新出现',t=>{
  const {host,friend,connect,join,code} = waiting(t)
  const member = connect(2)
  join(member,host)
  invite(host,friend)
  member.send('leave',{code,round:1,screen:'room'})
  assert.equal(member.state().screen,'lobby')
  const before = member.events.length
  join(member,host)
  assert.deepEqual(member.events.slice(before).find(e=>e.type==='roomInvites')?.names,['金闪闪'])
})

test('到期通知期间认证存储不可用，清理仍完成且牌桌可继续邀请',t=>{
  const {host,friend,rooms} = waiting(t)
  const id = invite(host,friend)
  const original = rooms.accounts.auth.valid
  t.mock.method(console,'error',()=>{})
  rooms.accounts.auth.valid = ()=>{ throw new Error('test') }
  t.mock.timers.tick(30000)
  rooms.accounts.auth.valid = original
  friend.friend('accept',{id},false)
  assert.notEqual(invite(host,friend),id)
  assert.equal(host.state().players.length,1)
})

test('同桌冷却、短暂断线、重连剩余时间和无回应自动过期',t=>{
  const {host,friend,connect,join,code} = waiting(t)
  const other = connect(2)
  pair(other,friend)
  const id = invite(host,friend)
  t.mock.timers.tick(5000)
  join(other,host)
  assert.equal(friend.invites()[0].count,2)
  assert.deepEqual(other.last('roomInvites'),{type:'roomInvites',names:['金闪闪']})
  other.friend('invite',{target:friend.uid},false)
  host.friend('invite',{target:friend.uid},false)
  host.ws.close()
  friend.ws.close()
  t.mock.timers.tick(15000)
  const fresh = connect(friend.uid,friend.token)
  assert.equal(fresh.invites()[0].id,id)
  assert.equal(fresh.invites()[0].expiresAt-Date.now(),10000)
  const back = connect(host.uid,host.token)
  assert.equal(back.state().code,code)
  t.mock.timers.tick(10000)
  assert.deepEqual(fresh.invites(),[])
  assert.deepEqual(back.last('roomInvites').names,[])
  assert.match(back.last('friendNotice').message,/过期|超时|失效/)
  fresh.friend('accept',{id},false)
  const next = invite(other,fresh)
  fresh.friend('decline',{id:next})
  assert.deepEqual(fresh.invites(),[])
  back.friend('invite',{target:fresh.uid},false)
  other.send('leave',{code,round:1,screen:'room'})
  other.send('create')
  other.friend('invite',{target:fresh.uid},false)
})

test('普通成员可邀请，未登录、陌生人和越权请求不能邀请或冒领',t=>{
  const {host,friend,connect,join,code} = waiting(t)
  const guest = connect(), member = connect(2), stranger = connect(5)
  pair(member,friend)
  member.friend('invite',{target:friend.uid},false)
  join(member,host)
  join(guest,host)
  for (const p of [guest,stranger]) p.friend('invite',{target:friend.uid},false)
  for (const target of [host.uid,member.uid,stranger.uid]) member.friend('invite',{target},false)
  member.friend('invite',{target:friend.uid,code},false)
  const id = invite(member,friend)
  for (const p of [host,guest]) assert.deepEqual(p.last('roomInvites'),{type:'roomInvites',names:['金闪闪']})
  stranger.friend('accept',{id},false)
  guest.friend('decline',{id},false)
  member.send('fillBots',{code,round:1})
  assert.match(member.last('error').message,/房主/)
  assert.equal(friend.invites()[0].id,id)
  assert.ok(!JSON.stringify(guest.events).includes(id))
  friend.friend('accept',{id})
  assert.equal(friend.state().screen,'game')
  assert.equal(friend.state().seat,3)
  assert.equal(friend.state().hostSeat,0)
  member.friend('invite',{target:friend.uid},false)
  assert.equal(stranger.state().screen,'lobby')
})

test('多桌同时邀请分别计时，多端只接受首个有效决定',t=>{
  const {host,friend,connect,start} = waiting(t)
  const mobile = connect(friend.uid)
  const b = connect(2), c = connect(6)
  for (const p of [b,c]) { pair(p,friend);start(p) }
  const one = invite(host,friend)
  t.mock.timers.tick(2000)
  const two = invite(b,friend)
  const three = invite(c,friend)
  assert.equal(mobile.invites().length,3)
  mobile.friend('decline',{id:one})
  friend.friend('accept',{id:one},false)
  assert.deepEqual(friend.invites().map(m=>m.id).sort(),[two,three].sort())
  friend.friend('accept',{id:two})
  mobile.friend('accept',{id:two},false)
  mobile.friend('accept',{id:three},false)
  assert.equal(mobile.state().screen,'lobby')
  assert.equal(friend.state().code,b.state().code)
  for (const p of [host,b,c]) assert.deepEqual(p.last('roomInvites').names,[])
  for (const p of [friend,mobile]) assert.deepEqual(p.invites(),[])
  assert.equal(c.state().players.length,1)
})

for (const first of ['邀请','扫码','补电脑']) {
  test('末席竞争，'+first+'先完成后只开一局，其他入口不能顶替',t=>{
    const {host,friend,connect,join,code} = waiting(t)
    const b = connect(6), guest = connect()
    pair(host,b)
    join(connect(2),host)
    join(connect(3),host)
    const id = invite(host,friend)
    const another = invite(host,b)
    if (first==='扫码') join(guest,host)
    if (first==='补电脑') host.send('fillBots',{code,round:1})
    friend.friend('accept',{id},first==='邀请')
    b.friend('accept',{id:another},false)
    if (first==='邀请') {
      join(guest,host)
      assert.ok(guest.last('error'))
      host.send('fillBots',{code,round:1})
      assert.ok(host.last('error'))
    }
    assert.match(b.last('friendNotice').message,/满|开局/)
    assert.equal(b.state().screen,'lobby')
    assert.deepEqual(b.invites(),[])
    assert.equal(host.state().players.length,4)
    assert.equal(host.state().players[3].bot,first==='补电脑')
    assert.equal(guest.state().screen,first==='扫码'?'game':'lobby')
    assert.equal(friend.state().screen,first==='邀请'?'game':'lobby')
    assert.equal(host.events.filter(m=>m.type==='state' && m.screen==='game').length,1)
  })
}

test('离线座位不算空位，第四人接受仍要等原玩家重连',t=>{
  const {host,friend,connect,join} = waiting(t)
  const offline = connect(2), b = connect(6)
  pair(host,b)
  join(offline,host)
  join(connect(),host)
  const id = invite(host,friend)
  invite(host,b)
  offline.ws.close()
  friend.friend('accept',{id})
  assert.equal(host.state().screen,'room')
  assert.equal(host.state().players.length,4)
  assert.deepEqual(b.invites(),[])
  const back = connect(offline.uid,offline.token)
  assert.equal(back.state().screen,'game')
  assert.equal(back.state().seat,1)
})

test('关闭接收同步所有设备、撤销旧邀请，不影响主动邀请',t=>{
  const {host,friend,connect,start} = waiting(t)
  const mobile = connect(friend.uid)
  const id = invite(host,friend)
  mobile.friend('settings',{enabled:false})
  assert.equal(friend.social().enabled,false)
  for (const p of [mobile,friend]) assert.deepEqual(p.invites(),[])
  assert.deepEqual(host.last('roomInvites').names,[])
  t.mock.timers.tick(30000)
  assert.deepEqual(host.social().friends,[{uid:friend.uid,name:'金闪闪',status:'在线',available:false}])
  host.friend('invite',{target:friend.uid},false)
  friend.friend('settings',{enabled:true})
  assert.equal(mobile.social().enabled,true)
  assert.equal(host.social().friends[0].available,true)
  mobile.friend('accept',{id},false)
  friend.friend('settings',{enabled:false})
  const other = connect(6)
  pair(friend,other)
  start(friend)
  invite(friend,other)
})

const invalidations = [
  ['删除',({host,friend})=>host.friend('remove',{target:friend.uid})],
  ['拉黑',({host,friend})=>friend.friend('block',{target:host.uid})],
  ['排队再取消',({friend})=>{friend.send('match');friend.send('cancel')}],
  ['练习',({friend})=>friend.send('practice')],
  ['另开好友房',({friend})=>friend.send('create')],
  ['换玩法再改回',({host,code})=>{
    for (const variant of ['changsha','sichuan']) host.send('revariant',{code,round:1,variant})
  }],
  ['调整局数再改回',({host,code})=>{
    for (const length of [8,4]) host.send('configureSeries',{code,round:1,length,seconds:20})
  }],
  ['调整时限再改回',({host,code})=>{
    for (const seconds of [15,20]) host.send('configureSeries',{code,round:1,length:4,seconds})
  }],
  ['离开再回原房',({host,connect,join,code})=>{
    const other = connect()
    join(other,host)
    host.send('leave',{code,round:1,screen:'room'})
    join(host,other)
  }],
  ['销房',({host,code})=>host.send('leave',{code,round:1,screen:'room'})],
]
for (const [label,change] of invalidations) {
  test(label+'时立即撤销邀请，迟到消息不能改变牌桌',t=>{
    const env = waiting(t)
    const {host,friend} = env
    const id = invite(host,friend)
    change(env)
    assert.deepEqual(friend.invites(),[])
    if (host.state().screen==='room') assert.deepEqual(host.last('roomInvites').names,[])
    const before = friend.state()
    friend.friend('accept',{id},false)
    assert.deepEqual(friend.state(),before)
  })
}

test('入座写盘故障不发送成功消息，恢复后保留原座且旧邀请失效',t=>{
  const {host,friend,db,rooms,store,connect,code} = waiting(t)
  const id = invite(host,friend)
  db.exec("CREATE TRIGGER fail_join BEFORE UPDATE ON game_seats BEGIN SELECT RAISE(ABORT,'test'); END")
  t.mock.method(console,'error',()=>{})
  friend.send('friend',{action:'accept',id})
  assert.ok(rooms.failed)
  assert.equal(friend.ws.closed,1011)
  assert.equal(friend.state().screen,'lobby')
  assert.ok(!friend.events.some(m=>m.type==='friendResult' && m.action==='accept' && m.ok))
  assert.equal(store.load()[0].players.length,1)
  db.exec('DROP TRIGGER fail_join')
  t.mock.timers.tick(2000)
  const back = connect(host.uid,host.token), retry = connect(friend.uid,friend.token)
  assert.equal(back.state().code,code)
  assert.deepEqual(retry.invites(),[])
  retry.friend('accept',{id},false)
})

// The winning player is deliberately not seat zero. A ranking-sorted result
// must identify the original participant even when two names are identical.
function win(t,room,winner,seat) {
  room.game.turn = seat
  room.game.players[seat].hand = [0,0,1,1,2,2,3,3,4,4,5,5,6,6]
  winner.send('act',{id:room.id,action:{type:'hu'}})
  assert.equal(winner.state().game.phase,'win')
  t.mock.timers.tick(1000)
}

test('上局未接受的邀请不会在下一局腾出空位后重新激活',t=>{
  const {host,friend,connect,join,room,code} = waiting(t,'hongzhong')
  const id = invite(host,friend)
  const guest = connect()
  join(guest,host)
  host.send('fillBots',{code,round:1})
  win(t,room(host),host,0)
  host.send('waitFriends',{code,round:1})
  host.friend('invite',{target:friend.uid},false)
  guest.send('again',{code,round:1})
  assert.equal(host.state().screen,'room')
  assert.equal(host.state().round,2)
  assert.deepEqual(friend.invites(),[])
  friend.friend('accept',{id},false)
  assert.equal(host.state().players.length,2)
  join(friend,host)
  assert.equal(friend.state().round,2)
  assert.equal(friend.state().seat,2)
})

for (const [variant,mode] of [['hongzhong','private'],['changsha','match']]) {
  test(variant+' 结算按原座位加好友，覆盖同名、重排、游客、电脑、跨端审批与原桌续局',t=>{
    const {connect,start,join,room,history} = table(t,variant)
    const host = connect(1), first = connect(2), winner = connect(3), observer = connect(5)
    pair(observer,winner)
    const players = [host,first,winner]
    if (mode==='private') {
      start(host)
      join(first,host)
      join(winner,host)
      host.send('fillBots',{code:host.state().code,round:1})
    } else {
      players.push(connect())
      for (const p of players) p.send('match',{variant})
    }
    const current = room(host)
    const {code,round} = host.state()
    assert.equal(current.mode,mode)
    assert.equal(observer.social().friends[0].status,'游戏中')
    win(t,current,winner,2)
    const settled = host.state()
    assert.equal(settled.game.phase,'over')
    assert.equal(settled.players[1].name,settled.players[2].name)
    assert.ok(settled.game.players[2].score>settled.game.players[0].score)
    assert.equal(observer.social().friends[0].status,'房间中')
    const items = host.last('friendSeats').items
    assert.deepEqual(items.map(m=>m.seat).sort(),[1,2])
    const id = items.find(m=>m.seat===2).id
    const unused = items.find(m=>m.seat===1).id
    assert.ok(id && id!==unused)
    for (const value of [settled,history.list(1)]) {
      const serialized = JSON.stringify(value)
      assert.ok(!serialized.includes(id))
      assert.doesNotMatch(serialized,/"(uid|email|friendSeats|token|session|accountKey)":/)
    }
    if (mode==='match') assert.equal(players[3].last('friendSeats'),undefined)
    first.friend('addSeat',{id},false)
    observer.friend('addSeat',{id},false)
    host.friend('addSeat',{id})
    assert.equal(first.social().incoming.length,0)
    const pending = winner.social().incoming[0]
    assert.equal(pending.uid,host.uid)
    const secondDevice = connect(winner.uid)
    secondDevice.friend('approve',{id:pending.id})
    assert.ok(host.social().friends.some(m=>m.uid===winner.uid))
    host.friend('addSeat',{id},false)
    assert.deepEqual(host.state().game,settled.game)
    assert.ok(host.state().players.every(p=>!p.nextReady))
    for (const p of players) p.send('again',{code,round})
    assert.equal(host.state().round,2)
    assert.equal(host.state().code,code)
    host.friend('addSeat',{id:unused},false)
    win(t,current,winner,2)
    assert.deepEqual(host.last('friendSeats').items.map(m=>m.seat),[1])
    const fresh = host.last('friendSeats').items[0].id
    assert.notEqual(fresh,unused)
    host.friend('addSeat',{id:unused},false)
    first.send('leave',{code,round:2,screen:'game'})
    host.friend('addSeat',{id:fresh},false)
    assert.equal(first.social().incoming.length,0)
    assert.equal(history.list(1).stats.count,2)
  })
}

test('四川已胡等待的牌友仍在游戏中，不推送打牌内容',t=>{
  const {connect,start,join,room} = table(t)
  const host = connect(1), friend = connect(4)
  pair(host,friend)
  start(host)
  join(connect(),host)
  host.send('fillBots',{code:host.state().code,round:1})
  const current = room(host)
  assert.equal(friend.social().friends[0].status,'游戏中')
  const before = friend.events.length
  current.game.phase = 'turn'
  for (const p of current.game.players) p.lack = 2
  win(t,current,host,0)
  assert.equal(host.state().game.players[0].won,true)
  assert.equal(host.state().game.phase,'turn')
  assert.equal(friend.social().friends[0].status,'游戏中')
  assert.equal(friend.events.length,before)
})
