import { randomBytes } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { fields, routeSignal } from './signaling.js'

const id = () => randomBytes(16).toString('hex')
const lease = 10000
const denied = {error:'语音连接已失效，请在当前好友房重试'}

function send(ws,data) {
  if (ws.readyState!==WebSocket.OPEN) return
  if (ws.bufferedAmount>256*1024) {
    ws.monitor?.mark(ws,'overflow')
    return ws.terminate()
  }
  ws.send(JSON.stringify(data))
}

// Keep every piece of voice state out of room snapshots, game messages
// and history. The live game socket, not a user-supplied id, owns a seat.
export class VoiceService {
  hub = new WebSocketServer({noServer:true,maxPayload:32768})
  tables = new WeakMap()
  tickets = new Map()
  issued = new WeakMap()
  active = new Map()
  pending = new Set()

  constructor(rooms,config,now=Date.now) {
    this.rooms=rooms
    this.config=config
    this.now=now
    this.capability={policy:config.policy,turn:config.turn}
    this.timer=setInterval(()=>this.prune(),1000).unref()
  }

  table(room) {
    let table=this.tables.get(room)
    if (!table) {
      table={id:id(),version:0,peers:new Map()}
      this.tables.set(room,table)
    }
    return table
  }

  enabled() {
    const voice=this.rooms.runtime?.voice()
    return !voice || (voice.available && voice.enabled)
  }

  // Never consult auth.valid here: the regular sweeper handles revocations.
  // A dashboard refresh must not revoke a session or broadcast a roster.
  summary() {
    const now=this.now(), tables=new Set()
    let participants=0
    for (const peer of this.active.values()) {
      if (peer.expires<=now || peer.gameExpires<=now || peer.ws.readyState!==WebSocket.OPEN ||
          peer.game.readyState!==WebSocket.OPEN || peer.player.ws!==peer.game || peer.player.room!==peer.room) continue
      participants++
      tables.add(peer.table)
    }
    return {participants,rooms:tables.size}
  }

  seated({room,player,game,memberId}) {
    if (!this.enabled() || this.rooms.failed || this.rooms.site?.blocked() || !room || room.mode!=='private' || this.rooms.rooms.get(room.code)!==room ||
        player.room!==room || player.bot || player.memberId!==memberId || !room.players.includes(player) ||
        !game?.voiceEligible || player.ws!==game || game.readyState!==WebSocket.OPEN) return false
    if (!player.uid) return true
    try {
      return !!(game.accountKey && this.rooms.accounts.auth.valid(game.accountKey))
    } catch {
      // The cleanup timer also runs outside normal game request processing.
      return false
    }
  }

  ticket(player,msg) {
    const {room,memberId,ws:game}=player
    const request=typeof msg.request==='string' && /^[a-zA-Z0-9_:-]{1,64}$/.test(msg.request) ? msg.request : ''
    const reply={type:'voiceTicket',request}
    const seat={room,player,game,memberId}
    const current=this.rooms.runtime?.voice()?.version ?? 0
    if (!this.enabled()) return {...reply,error:'实时语音已暂停'}
    // Old pages do not send a generation. Pin them to their hello so an
    // automatic retry cannot cross a close/reopen while that page is live.
    const legacy=game?.initialVoiceVersion===undefined || game.initialVoiceVersion===current
    const shape=(legacy && fields(msg,'type','code','round','request')) ||
      (msg.version===current && fields(msg,'type','code','round','request','version'))
    if (!request || !shape || !this.seated(seat) ||
        room.code!==msg.code || room.round!==msg.round || this.active.has(game)) return {...reply,...denied}
    this.clearTicket(game)
    const ticket=id()
    this.tickets.set(ticket,{...seat,expires:this.now()+15000})
    this.issued.set(game,ticket)
    return {...reply,ticket}
  }

  clearTicket(game) {
    const ticket=this.issued.get(game)
    if (!ticket) return
    this.tickets.delete(ticket)
    this.issued.delete(game)
  }

  upgrade(req,socket,head,accountKey) {
    if (!this.config.allowed(req) || !this.enabled() || this.pending.size>=128 || this.rooms.failed) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    this.hub.handleUpgrade(req,socket,head,ws=>this.attach(ws,accountKey))
  }

  attach(ws,accountKey) {
    let peer, credit=64, last=this.now()
    this.rooms.monitor?.track(ws,'voice')
    this.pending.add(ws)
    const close=(code,reason)=>{
      ws.monitor?.mark(ws,'normal')
      ws.close(code,reason)
    }
    const timeout=setTimeout(()=>close(4403,'join timeout'),5000).unref()
    ws.on('error',()=>ws.terminate())
    ws.on('close',()=>{
      clearTimeout(timeout)
      if (peer) this.remove(peer)
      else this.pending.delete(ws)
    })
    ws.on('message',(data,binary)=>{
      if (ws.readyState!==WebSocket.OPEN) return
      const now=this.now()
      credit=Math.min(64,credit+Math.max(0,now-last)*0.016)-1
      last=now
      if (binary || credit<0) return close(binary ? 1003 : 4408)
      try {
        const msg=JSON.parse(data.toString())
        if (!peer) {
          peer=this.join(ws,msg,accountKey,now)
          if (!peer) return close(4403,'join denied')
          clearTimeout(timeout)
          this.pending.delete(ws)
          return
        }
        this.receive(peer,msg,now)
      } catch {
        close(4400,'invalid voice message')
      }
    })
  }

  join(ws,msg,accountKey,now) {
    if (!fields(msg,'type','ticket') || msg.type!=='join') return
    const grant=this.tickets.get(msg.ticket)
    if (!grant) return
    this.clearTicket(grant.game)
    if (grant.expires<=now || grant.game.accountKey!==accountKey || !this.seated(grant) ||
        this.active.has(grant.game)) return
    const table=this.table(grant.room)
    const peer={...grant,ws,table,id:id(),pairs:new Map(),mic:false,seq:0,
      expires:now+lease,gameExpires:now+lease,issuedAt:now}
    const iceServers=this.config.iceServers(now)
    this.active.set(peer.game,peer)
    // A live voice socket cannot keep a partitioned game socket authorised.
    // Probe the owning game connection only while its player is in voice.
    peer.pong=data=>{
      if (data.toString()===peer.challenge && this.now()<peer.gameExpires) {
        peer.gameExpires=peer.challengeTime+lease
        peer.challenge=null
      }
    }
    peer.game.on('pong',peer.pong)
    table.peers.set(peer.id,peer)
    table.version++
    const roster=this.roster(table)
    send(ws,{type:'joined',id:peer.id,iceServers,...roster})
    this.broadcast(table,peer,roster)
    return peer
  }

  roster(table) {
    // Membership can expire between the periodic sweeps. Session checks can
    // synchronously revoke a connection, so read the version after them.
    const now=this.now()
    const members=[]
    for (const peer of table.peers.values()) {
      if (this.valid(peer,now)) members.push({id:peer.id,memberId:peer.memberId,mic:peer.mic})
    }
    return {version:table.version,members}
  }

  broadcast(table,except,roster=this.roster(table)) {
    const msg={type:'members',...roster}
    for (const {id} of roster.members) {
      const p=table.peers.get(id)
      if (p && p!==except) send(p.ws,msg)
    }
  }

  valid(peer,now) {
    return this.active.get(peer.game)===peer && peer.expires>now && peer.gameExpires>now &&
      peer.ws.readyState===WebSocket.OPEN && this.seated(peer)
  }

  receive(peer,msg,now) {
    if (!this.valid(peer,now)) return this.remove(peer)
    const {table,ws}=peer
    if (msg?.type==='leave' && fields(msg,'type')) return this.remove(peer,1000)
    if (msg?.type==='renew' && fields(msg,'type','seq') && Number.isSafeInteger(msg.seq) && msg.seq>peer.seq) {
      peer.seq=msg.seq
      peer.expires=now+lease
      if (!peer.challenge && (!peer.challengeTime || now-peer.challengeTime>=2000)) {
        peer.challenge=id()
        peer.challengeTime=now
        peer.game.ping(peer.challenge)
      }
      for (const other of table.peers.values()) if (!this.valid(other,now)) this.remove(other)
      const reply={type:'renew',seq:msg.seq,...this.roster(table)}
      if (this.config.turn && now-peer.issuedAt>=480000) {
        reply.iceServers=this.config.iceServers(now)
        peer.issuedAt=now
      }
      return send(ws,reply)
    }
    if (msg?.type==='mic' && fields(msg,'type','mic') && typeof msg.mic==='boolean') {
      if (peer.mic===msg.mic) return
      peer.mic=msg.mic
      table.version++
      return this.broadcast(table)
    }
    const target=table.peers.get(msg?.to)
    if (target && peer!==target && this.valid(target,now)) {
      const out=routeSignal(peer,target,msg,this.config.policy==='relay')
      if (out) return send(target.ws,out)
    }
    send(ws,{type:'error',error:'语音消息无效或已过期'})
  }

  remove(peer,code=4403) {
    if (this.active.get(peer.game)!==peer) return
    this.active.delete(peer.game)
    peer.game.off('pong',peer.pong)
    const {table}=peer
    table.peers.delete(peer.id)
    for (const other of table.peers.values()) other.pairs.delete(peer.id)
    table.version++
    this.broadcast(table)
    if (peer.ws.readyState===WebSocket.OPEN) {
      const expired=Math.min(peer.expires,peer.gameExpires)<=this.now()
      peer.ws.monitor?.mark(peer.ws,expired?'timeout':'normal')
      peer.ws.close(code)
    }
  }

  revoke(game) {
    if (!game) return
    this.clearTicket(game)
    const peer=this.active.get(game)
    if (peer) this.remove(peer)
  }

  prune() {
    const now=this.now()
    for (const grant of this.tickets.values()) if (grant.expires<=now) this.clearTicket(grant.game)
    for (const peer of this.active.values()) if (!this.valid(peer,now)) this.remove(peer)
  }

  reset(paused=false) {
    for (const peer of this.active.values()) peer.game.off('pong',peer.pong)
    this.tables=new WeakMap()
    this.tickets.clear()
    this.issued=new WeakMap()
    this.active.clear()
    this.pending.clear()
    for (const ws of this.hub.clients) {
      ws.monitor?.mark(ws,this.rooms.failed?'storage':'normal')
      if (paused) ws.close(4410,'voice paused')
      else ws.terminate()
    }
  }

  close() {
    clearInterval(this.timer)
    this.reset()
    this.hub.close()
  }
}
