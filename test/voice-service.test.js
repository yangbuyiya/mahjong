import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { Rooms } from '../server/rooms.js'
import { voiceConfig } from '../server/voice/config.js'
import { VoiceService } from '../server/voice/index.js'
import { routeSignal } from '../server/voice/signaling.js'

class Socket extends EventEmitter {
  events=[]
  voiceEligible=true
  readyState=1
  pong=true
  send(raw) { this.events.push(JSON.parse(raw)) }
  ping(nonce) { if (this.pong) this.emit('pong',Buffer.from(nonce)) }
  frame(type,data={}) { this.emit('message',Buffer.from(JSON.stringify({type,...data})),false) }
  last(type) { return this.events.findLast(e=>e.type===type) }
  close(code) {
    if (this.readyState!==1) return
    this.readyState=3
    this.code=code
    this.emit('close')
  }
  terminate() { this.close(1006) }
}

function fixture(t,store) {
  let now=100000
  const rooms=new Rooms({},null,store)
  const service=rooms.voice=new VoiceService(rooms,voiceConfig({
    origin:'https://play.example.test',policy:'relay',turnUrls:['turn:relay.example.test:3478'],
    turnSecret:'private-key-test-only'.repeat(2),
  }),()=>now)
  function connect(token) {
    const ws=new Socket()
    rooms.attach(ws)
    ws.frame('hello',{token})
    return ws
  }
  function request(game) {
    const {code,round}=game.last('state')
    game.frame('voiceTicket',{code,round,request:'test'})
    return game.last('voiceTicket').ticket
  }
  function start(ticket) {
    const ws=new Socket()
    service.hub.clients.add(ws)
    ws.once('close',()=>service.hub.clients.delete(ws))
    service.attach(ws)
    ws.frame('join',{ticket})
    return ws
  }
  const game=connect()
  game.frame('create')
  t.after(()=>{rooms.dispose();service.close()})
  return {rooms,service,game,connect,request,start,advance(ms,sweep=true){now+=ms;if (sweep) service.prune()}}
}

test('两桌汇总含只听，忽略待接、接管与过期成员，查询不触发清扫或账号续验',t=>{
  const {game,connect,request,start,service,advance,rooms}=fixture(t)
  const friend=connect(),third=connect()
  friend.frame('join',{code:game.last('state').code})
  third.frame('create')
  const a=start(request(game)), b=start(request(friend)), c=start(request(third))
  a.frame('mic',{mic:true})
  const pending=new Socket()
  service.hub.clients.add(pending)
  service.attach(pending)
  const events=[a,b,c].map(p=>p.events.length)
  const [player]=rooms.sessions.values()
  player.uid=1
  const auth=t.mock.fn(()=>false)
  rooms.accounts={auth:{valid:auth}}
  assert.deepEqual(service.summary(),{participants:3,rooms:2})
  assert.equal(auth.mock.callCount(),0)
  assert.deepEqual([a,b,c].map(p=>p.events.length),events)
  delete player.uid
  connect(friend.last('welcome').token)
  assert.deepEqual(service.summary(),{participants:2,rooms:2})
  advance(5000)
  a.frame('renew',{seq:1})
  advance(5000,false)
  assert.deepEqual(service.summary(),{participants:1,rooms:1})
  assert.equal(service.active.size,2)
  service.prune()
  assert.equal(service.active.size,1)
})

test('关闭与快速重开之间不接受授权、续期、协商或旧代次，关闭不触及游戏计时',t=>{
  const {game,connect,request,start,service,rooms}=fixture(t)
  const friend=connect()
  const {code,round}=game.last('state')
  friend.frame('join',{code})
  game.frame('fillBots',{code,round})
  let v={enabled:true,available:true,version:1}
  rooms.runtime={voice:()=>v}
  const pending=new Socket()
  service.hub.clients.add(pending)
  service.attach(pending)
  const a=start(request(game)),ticket=request(friend)
  const {deadline,timer}=rooms.rooms.get(code)
  const previous=v
  v={...v,version:2,enabled:false}
  a.frame('renew',{seq:1})
  assert.equal(a.last('renew'),undefined)
  assert.equal(request(game),undefined)
  rooms.runtimeChanged('voice',previous)
  assert.equal(pending.code,4410)
  assert.equal(service.pending.size,0)
  assert.equal(service.active.size,0)
  assert.equal(service.tickets.size,0)
  assert.equal(game.listenerCount('pong'),0)
  assert.equal(rooms.rooms.get(code).deadline,deadline)
  assert.equal(rooms.rooms.get(code).timer,timer)
  v={...v,version:3,enabled:true}
  rooms.runtimeChanged('voice',{enabled:false})
  assert.equal(start(ticket).code,4403)
  game.frame('voiceTicket',{code,round,request:'stale',version:1})
  assert.equal(game.last('voiceTicket').ticket,undefined)
  assert.equal(service.active.size,0)
  assert.equal(start(request(game)).last('joined').members[0].mic,false)
})

test('原房号重新分配、同名代打及同页重复入场不复用票据',t=>{
  const {service,rooms,game,request,start}=fixture(t)
  const ticket=request(game)
  const [room]=rooms.rooms.values()
  const [player]=room.players
  const other={...room}
  rooms.rooms.set(room.code,other)
  assert.notEqual(service.table(other).id,service.table(room).id)
  assert.equal(start(ticket).code,4403)
  rooms.rooms.set(room.code,room)
  const replacement=request(game)
  player.bot=true
  assert.equal(start(replacement).code,4403)
  player.bot=false
  const active=start(request(game))
  assert.ok(active.last('joined'))
  assert.equal(start(request(game)).code,4403)
  assert.equal(service.active.size,1)
  service.reset()
  assert.equal(active.code,1006)
  assert.equal(service.active.size,0)
  assert.notEqual(service.table(room).id,game.last('state').voiceRoom)
})

test('语音续期跨过中转凭据到期，乱序重放不能延长独立授权',t=>{
  const {game,request,start,advance}=fixture(t)
  const peer=start(request(game))
  const [initial]=peer.last('joined').iceServers
  assert.match(initial.username,/^700:/)
  for(let i=1;i<=202;i++) {
    advance(3000)
    peer.frame('renew',{seq:i})
    const renew=peer.last('renew')
    assert.equal(renew.seq,i)
    if (i!==160) assert.equal(renew.iceServers,undefined)
    else {
      assert.match(renew.iceServers[0].username,/^1180:/)
      assert.notEqual(renew.iceServers[0].credential,initial.credential)
    }
  }
  advance(9999)
  peer.frame('renew',{seq:201})
  assert.equal(peer.events.at(-1).type,'error')
  advance(1)
  assert.equal(peer.code,4403)
  assert.equal(game.readyState,1)
  assert.equal(game.listenerCount('pong'),0)
})

test('游戏半断开、语音发送背压和过期票据的清理独立于牌局',t=>{
  const {game,request,start,advance,service}=fixture(t)
  game.pong=false
  const a=start(request(game))
  for(let seq=1;seq<=3;seq++) {
    advance(3000)
    a.frame('renew',{seq})
  }
  advance(1000)
  assert.equal(a.code,4403)
  const b=start(request(game))
  b.bufferedAmount=262145
  b.frame('mic',{mic:true})
  assert.equal(b.code,1006)
  assert.equal(game.readyState,1)
  request(game)
  advance(15000)
  assert.equal(service.tickets.size,0)
})

test('恰逢短期授权到期且清理尚未运行时旧端看不到新成员状态',t=>{
  const {game,connect,request,start,advance,service}=fixture(t)
  const second=connect()
  second.frame('join',{code:game.last('state').code})
  const a=start(request(game)), b=start(request(second))
  advance(4000)
  b.frame('renew',{seq:1})
  const count=a.events.length
  advance(6000,false)
  b.frame('mic',{mic:true})
  assert.equal(a.events.length,count)
  assert.deepEqual(b.last('members').members.map(m=>m.id),[b.last('joined').id])
  service.prune()
  assert.equal(a.code,4403)
  assert.equal(b.readyState,1)
})

test('新端接管写盘失败后撤销全部旧媒体，不能发送已接管确认',t=>{
  let failed=false
  const {game,connect,request,start,rooms,service}=fixture(t,{
    load:()=>[],save(){if (failed) throw Error('本地模拟故障')},
  })
  const peer=start(request(game))
  const token=game.last('welcome').token
  const logs=[]
  t.mock.method(console,'error',line=>logs.push(line))
  failed=true
  const next=connect(token)
  assert.equal(next.last('welcome'),undefined)
  assert.equal(next.code,1011)
  assert.equal(game.code,1011)
  assert.equal(peer.code,1006)
  assert.ok(rooms.failed)
  assert.equal(service.active.size,0)
  assert.equal(logs.length,1)
  assert.doesNotMatch(JSON.stringify(logs),new RegExp(token+'|private-key|credential|candidate'))
})

test('强制中转对 SDP 内嵌地址和单独候选实施相同约束',()=>{
  const a={id:'a',pairs:new Map()}, b={id:'b',pairs:new Map()}
  const sdp='v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\n'
  const host='candidate:1 1 udp 1234 192.0.2.2 42012 typ host'
  const relay='candidate:2 1 udp 1234 203.0.113.7 50000 typ relay raddr 0.0.0.0 rport 0 generation 0'
  const leaked=relay.replace('0.0.0.0','192.0.2.2')
  const offer=(value,gen=1)=>routeSignal(a,b,{type:'offer',to:'b',gen,sdp:value},true)
  const ice=candidate=>routeSignal(a,b,{type:'ice',to:'b',gen:1,candidate:{candidate,sdpMid:'0',sdpMLineIndex:0}},true)
  for(const bad of [
    'a='+host,'a='+leaked,'a=rtcp:1234 IN IP4 192.0.2.2','a=remote-candidates:1 192.0.2.2 12001',
    'c=IN IP4 192.0.2.2','m=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  ]) assert.equal(offer(sdp+bad+'\r\n'),undefined)
  assert.ok(offer(sdp+'a='+relay+'\r\n'))
  assert.equal(ice(host),undefined)
  assert.equal(ice(leaked),undefined)
  assert.equal(ice(relay+' '.repeat(2050)),undefined)
  assert.ok(ice(relay))
  assert.equal(offer(sdp,1),undefined)
  assert.ok(offer(sdp,2))
  assert.equal(ice(relay),undefined)
})
