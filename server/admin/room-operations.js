import { performance } from 'node:perf_hooks'
import { WebSocket } from 'ws'
import { dragon, suitOf } from '../../public/rules/hand.js'
import { random } from './store.js'
import { fail } from './errors.js'

const modes = ['private','practice','match']
const variants = ['sichuan','changsha','hongzhong']
const actions = {discard:'打出',chi:'吃',peng:'碰',anGang:'暗杠',gang:'杠',hu:'胡牌',zimo:'自摸',qiangganghu:'抢杠胡'}
const wind = '东南西北'
const connected = player => !player.bot && player.ws?.readyState===WebSocket.OPEN
const status = room => !room.game ? 'waiting' : ['win','over'].includes(room.game.phase) ? room.game.phase : 'playing'
const timerEnd = room => room.game?.phase==='win' ? room.winWindow?.endsAt : room.deadline

// The same websocket also answers random challenges from voice. Only the
// corresponding heartbeat can produce a latency sample.
export function heartbeatPing(ws, time=performance.now()) {
  ws.pulse = {key:'game-'+random(8), time}
  ws.ping(ws.pulse.key)
}
export function heartbeatPong(ws,data,time=performance.now()) {
  if (!ws.pulse || data.toString()!==ws.pulse.key) return
  const elapsed=time-ws.pulse.time
  delete ws.pulse
  if (elapsed>=0 && elapsed<=15000) ws.rtt={ms:Math.max(1,Math.round(elapsed)),time}
}

function announce(room, meta, at) {
  const g=room.game, call=g?.call
  if (!call || call.seq===meta.seq) return
  meta.seq=call.seq
  if (!Object.hasOwn(actions,call.type)) return
  const discard=call.type==='discard'
  const seats=g.win?.seq===call.seq ? g.win.winners : [discard ? g.last?.seat ?? meta.turn : g.turn]
  if (!seats?.length || seats.some(seat=>!Number.isInteger(seat) || seat<0 || seat>3)) return
  let text=seats.map(seat=>wind[seat]+'家').join('、')+' '+actions[call.type]
  // Never copy logs, player choices or melds: an anGang log includes the tile.
  if (discard && Number.isInteger(call.tile)) {
    const tile=call.tile
    text+=tile===dragon ? '红中' : '一二三四五六七八九'[tile%9]+'万筒条'[suitOf(tile)]
  }
  meta.events.push({at,text})
  if (meta.events.length>20) meta.events.shift()
  meta.coverageSince=meta.events[0].at
}

function observe(room, at) {
  const g=room.game
  let m=room.adminObservation
  if (!m) {
    room.adminInstance=random(12)
    m=room.adminObservation={version:0, seats:[], notified:null, events:[], coverageSince:at}
  }
  const signature=[room.mode,room.variant,room.round,room.handId,status(room),room.players.indexOf(room.host)].join('/')
  if (signature!==m.signature || m.seats.length!==room.players.length ||
      m.seats.some((p,i)=>room.players[i]!==p)) {
    m.version++
    m.seats=room.players.slice()
    m.signature=signature
  }
  if (m.hand!==room.handId || m.playing!==!!g) {
    // On restore we do not know when a previous operation happened.
    Object.assign(m,{hand:room.handId,playing:!!g,events:[],seq:g?.call?.seq,coverageSince:at,progress:null})
  }
  const choices=g?.players.filter(p=>p.choice).length ?? 0
  const progress=g ? g.step+'/'+g.phase+'/'+choices : 'waiting'
  if (progress!==m.progress) {
    m.progress=progress
    m.lastProgressAt=at
  }
  announce(room,m,at)
  m.turn=g?.turn
  return m
}

function summary(room,at,online) {
  const m=room.adminObservation
  const state=status(room)
  const abnormal=[]
  if (state==='playing' || state==='win') {
    const until=timerEnd(room)
    if (!Number.isFinite(until)) abnormal.push('缺少操作时钟')
    else if (at-until>=5000) abnormal.push(state==='win'?'胡牌展示超时':'操作计时超时')
    if (at-m.lastProgressAt>=60000 && state!=='win') abnormal.push('60 秒无推进')
  }
  const index=room.players.indexOf(room.host)
  const humans=room.players.filter(p=>!p.bot).length
  let series=null
  if (room.series) {
    const {number,index,length}=room.series.view(room.players,state==='over')
    series={number,index,length}
  }
  return {
    code:room.code,instance:room.adminInstance,version:String(m.version),
    mode:room.mode,variant:room.variant,status:state,round:room.round,series,
    hostSeat:index<0 ? null : index,humans,online,bots:room.players.length-humans,
    active:online>0,createdAt:room.createdAt ?? null,abnormal,lastProgressAt:m.lastProgressAt,
  }
}

function seatView(player,seat,online) {
  const rtt=player.ws?.rtt
  return {seat,uid:player.uid ?? null,name:player.name,bot:!!player.bot,filler:!!player.filler,
    online,trustee:!!player.trustee,recovering:!!player.recovering,
    latency:online && rtt && performance.now()-rtt.time<30000 ? rtt.ms : null}
}

function send(player,message) {
  if (!connected(player) || player.ws.bufferedAmount>256*1024) return false
  try { player.ws.send(JSON.stringify(message)); return true } catch { return false }
}

// No per-seat leave() while tearing down a table: a leave may start a new hand.
function disband(rooms,room,activate) {
  clearTimeout(room.timer)
  rooms.rooms.delete(room.code)
  const people=room.players.filter(p=>!p.bot)
  for (const p of people) {
    send(p,{type:'roomDissolved',code:room.code,round:room.round})
    rooms.voice?.revoke(p.ws)
    p.previousCode=room.code
    p.room=null
    p.nextReady=p.trustee=false
    delete p.memberId
    delete p.handoff
    delete p.recovering
    delete p.restored
    if (!connected(p)) rooms.seats.forget(p)
  }
  activate?.()
  for (const p of people) if (connected(p)) rooms.state(p)
  rooms.friends?.sync(people.map(p=>p.uid).filter(Boolean),[room])
}

function positive(value) {
  if (!/^[1-9]\d{0,5}$/.test(value)) fail('invalid')
  return Number(value)
}

export function createRoomOperations({rooms,db,now=Date.now}) {
  // A game socket can outlive its session until the next heartbeat. Use the
  // same read-only test as the overview without revoking credentials on GET.
  const session=db.prepare('SELECT uid FROM account_sessions WHERE key=? AND expires>?')
  function onlinePlayers(room,at) {
    return room.players.filter(p=>connected(p) && (!p.uid ||
      (p.ws.accountKey && session.get(p.ws.accountKey,at)?.uid===p.uid)))
  }
  const refresh=room=>observe(room,now())
  rooms.onAdminRefresh=refresh
  function sample() {
    if (!rooms.failed) for (const room of rooms.rooms.values()) refresh(room)
  }
  sample()
  const timer=setInterval(sample,5000).unref()
  function get(code,instance,version) {
    if (!/^\d{6}$/.test(code)) fail('invalid')
    const room=rooms.rooms.get(code)
    if (!room) fail(instance==null?'missing':'stale')
    const m=room.adminObservation ?? refresh(room)
    if (instance!=null && room.adminInstance!==instance || version!=null && String(m.version)!==version) fail('stale')
    return room
  }

  function list({query}) {
    const {code,mode,variant,status:state,abnormal}=Object.fromEntries(query)
    const page=positive(query.get('page') ?? '1'), pageSize=20, at=now()
    for (const [value,choices] of [[mode,modes],[variant,variants],
      [state,['waiting','playing','win','over']],[abnormal,['0','1']]]) {
      if (value!==undefined && !choices.includes(value)) fail('invalid')
    }
    if (code!==undefined && !/^\d{6}$/.test(code)) fail('invalid')
    const rows=[]
    for (const room of rooms.rooms.values()) {
      if (code && room.code!==code || mode && room.mode!==mode || variant && room.variant!==variant ||
          state && status(room)!==state) continue
      if (!room.adminObservation) refresh(room)
      const item=summary(room,at,onlinePlayers(room,at).length)
      if (abnormal===undefined || (abnormal==='1')===!!item.abnormal.length) rows.push(item)
    }
    rows.sort((a,b)=>Number(!!b.abnormal.length)-Number(!!a.abnormal.length) ||
      (b.createdAt??0)-(a.createdAt??0) || a.code.localeCompare(b.code))
    return {page,pageSize,items:rows.slice((page-1)*pageSize,page*pageSize),total:rows.length,generatedAt:at}
  }
  function detail({query}) {
    const room=get(query.get('code'),query.get('instance'))
    const {game:g,adminObservation:m}=room
    const at=now(), online=onlinePlayers(room,at)
    return {room:summary(room,at,online.length),generatedAt:at,phase:g?.phase ?? null,
      turn:g?.phase==='turn' ? g.turn : null,remaining:g?.wall.length ?? null,
      deadline:timerEnd(room) ?? null,seats:room.players.map((p,i)=>seatView(p,i,online.includes(p))),
      events:m.events.slice().reverse(),coverageSince:m.coverageSince}
  }

  function notify({body,mutate}) {
    const {code,instance,version}=body
    const text=body.text.trim()
    if (!text || !text.isWellFormed() || [...text].length>120 || /[\p{Cc}\p{Cf}]/u.test(text)) fail('too_long')
    const room=get(code,instance,version)
    return mutate({roomCode:code,round:room.round},()=>{
      get(code,instance,version)
      const m=room.adminObservation
      if (m.notified!=null && now()-m.notified<10000) fail('rate_limit')
      const recipients=onlinePlayers(room,now())
      if (!recipients.length) fail('empty_room')
      const result={sent:0}
      return {result,after(){
        m.notified=now()
        for (const p of recipients) if (send(p,{type:'roomNotice',code,round:room.round,text})) result.sent++
      }}
    })
  }
  function dissolve({body,mutate}) {
    const {code,instance,version,reason}=body
    if (!['stuck','violation','requested','other'].includes(reason)) fail('invalid')
    const room=get(code,instance,version)
    return mutate({roomCode:code,round:room.round,reason},()=>{
      get(code,instance,version)
      const activate=rooms.store.removeInTransaction(code)
      return {after:()=>disband(rooms,room,activate)}
    })
  }
  return {list,detail,notify,dissolve,close(){clearInterval(timer); delete rooms.onAdminRefresh}}
}
