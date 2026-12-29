import { randomBytes, randomInt } from 'node:crypto'
import { WebSocket } from 'ws'
import { createGame, view, act, autoAction, resumeWin } from './game.js'
import { createWinWindow } from './win-window.js'
import { FriendSeries } from './series.js'
import { captureSeats } from './account/history.js'
import { SeatManager } from './session/seat-manager.js'
import { Friends } from './friends/index.js'
import { active, releaseAbsent, restoreTables, storageFault } from './persistence/recovery.js'
import { sayings } from '../public/sayings.js'

const defaults = { exchange: 30000, lack: 30000, turn: 20000, claim: 10000, bot: 700, grace: 90000 }
const phrases = new Set(Object.keys(sayings))
const props = new Set(['egg', 'tomato', 'flower'])
const interactionFields = new Set(['type', 'code', 'round', 'kind', 'key', 'target'])
const interactionCooldown = 3000
const blockedDuringPreparation = new Set(['create','practice','match','join','again','rematch',
  'fillBots','waitFriends','configureSeries','revariant'])
const preparing = '正在准备维护，暂不能加入或开始新牌局'
const matchPaused = '全球匹配已暂停'
const practicePaused = '人机练习已暂停'

function playerName(name) {
  if (typeof name !== 'string') return ''
  const safe = name.replace(/[\p{Cc}\p{Cf}<>&"']/gu, '').trim()
  return Array.from(safe).slice(0, 12).join('')
}

function online(p) {
  return p.bot || p.ws?.readyState === WebSocket.OPEN
}

function computers(variant, count, filler = false) {
  const names = variant === 'sichuan' ? ['青城', '锦里', '峨眉'] : ['岳麓', '湘江', '橘洲']
  return names.slice(0, count).map(name => ({ name, bot: true, filler }))
}

function sameRound(room, msg) {
  // Older first-hand clients only supplied the code. Never accept an unversioned
  // command after the room is reused for another hand.
  return room && msg.code === room.code && (msg.round === undefined ? 1 : msg.round) === room.round
}

function autoAt(room, p) {
  if (p.bot || p.recovering || room.unattended) return room.botAt
  if (p.trustee) return Math.max(room.botAt, p.trusteeAt)
  return Infinity
}

function send(ws, payload) {
  if (ws?.readyState !== WebSocket.OPEN) return
  if (ws.bufferedAmount > 256 * 1024) {
    ws.monitor?.mark(ws,'overflow')
    return ws.terminate()
  }
  ws.send(JSON.stringify(payload))
}

function error(ws, message) {
  send(ws, { type: 'error', message })
}

// A session owns one connection and at most one queue entry or room seat.
// All commands run synchronously, so cancel and the fourth join have a single order.
export class Rooms {
  constructor(timings,accounts,store,serviceMode,runtime) {
    this.accounts = accounts
    this.store = store
    this.timing = { ...defaults, ...timings }
    this.seats = new SeatManager()
    this.sessions = this.seats.sessions
    this.queues = ['sichuan', 'changsha', 'hongzhong'].map(variant => ({ variant, waiting: new Set() }))
    this.rooms = new Map()
    this.serviceMode = serviceMode
    this.runtime = runtime
    if (accounts?.db) this.friends = new Friends(this,send)
    restoreTables(this)
  }

  canStart() {
    return !this.failed && (!this.serviceMode || this.serviceMode.publicState().phase==='open')
  }

  // Only new entries depend on these switches. Existing seats, reconnects
  // and the next hand at the same match table follow the original rules.
  entryPaused(mode) {
    const settings=this.runtime?.read()
    if (!settings) return
    if (!settings.available) return '系统设置异常，暂不能开新桌'
    if (mode==='match' && !settings.matchEnabled) return matchPaused
    if (mode==='practice' && !settings.practiceEnabled) return practicePaused
  }

  entries(ws) {
    const options=this.runtime?.read()
    const control=this.runtime?.voice()
    const voice=ws.voiceEligible && this.voice && {
      version:control?.version ?? 0, enabled:this.voice.enabled(), ...this.voice.capability,
    }
    return {
      version:options?.version ?? 0,
      createEnabled:!this.entryPaused('private'),
      matchEnabled:!this.entryPaused('match'),
      practiceEnabled:!this.entryPaused('practice'),
      ...(voice && {voice}),
    }
  }

  // Called once after the database transaction and in-memory swap.
  runtimeChanged(kind,previous) {
    if (kind==='voice' && this.voice) {
      if (!this.voice.enabled()) this.voice.reset(true)
      else if (!previous.enabled) {
        // Seated players who arrived while paused have no current room key.
        for (const p of this.sessions.values()) {
          if (p.room?.mode==='private' && p.ws?.voiceEligible) this.state(p)
        }
      }
    }
    if (kind==='settings' && previous.matchEnabled && this.entryPaused('match')) {
      const waiting=this.cancelQueues(matchPaused+'，已取消排队')
      if (waiting.length) this.friends?.sync(waiting.map(p=>p.uid))
    }
    this.site?.changed()
  }

  dispose() {
    clearTimeout(this.retry)
    this.voice?.reset()
    this.friends?.dispose()
    for (const p of this.sessions.values()) clearTimeout(p.expire)
    for (const room of this.rooms.values()) clearTimeout(room.timer)
    this.sessions.clear()
    this.rooms.clear()
    for (const queue of this.queues) queue.waiting.clear()
  }

  // Docker sends SIGTERM before removing a container. Freeze the remaining
  // time even when nobody has made a choice since the start of this turn.
  checkpoint() {
    if (this.failed) throw new Error('牌局存储不可用')
    const now = Date.now()
    for (const room of this.rooms.values()) {
      if (active(room)) this.store?.save(room,now)
    }
  }

  expireLater(p) {
    clearTimeout(p.expire)
    p.expire = setTimeout(() => {
      if (p.ws || this.sessions.get(p.tokenHash)!==p) return
      // The last disconnected seat must not discard an unattended recovery
      // before this hand is settled. Ordinary departures still relinquish it.
      if (p.room?.unattended && active(p.room)) {
        p.recovering = true
        return
      }
      this.leave(p)
      this.seats.forget(p)
    }, this.timing.grace).unref()
  }

  attach(ws, lanUrl, enabled = false, user) {
    let p
    const close=(code,reason)=>{
      ws.monitor?.mark(ws,code===1013?'storage':'normal')
      ws.close(code,reason)
    }
    const helloTimeout = setTimeout(() => close(4000, 'hello timeout'), 10000).unref()
    let credit = 32
    let last = Date.now()
    ws.on('error', () => ws.terminate())
    ws.on('message', (data, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (this.failed) return close(1013,'storage unavailable')
      let limit
      try {
        if (ws.accountKey && !this.accounts.auth.valid(ws.accountKey)) return close(4003,'session expired')
        limit = this.moderation?.check(user?.uid)
      } catch { return close(1013,'storage unavailable') }
      if (limit==='active') {
        this.moderation.notice(ws,'active')
        return close(4003,'session expired')
      }
      const now = Date.now()
      credit = Math.min(32, credit + (now - last) / 80) - 1
      last = now
      if (credit < 0) return close(4008, 'rate limit')
      if (binary) return close(1003)
      let msg
      try {
        msg = JSON.parse(data.toString())
      } catch {
        return error(ws, '消息格式错误')
      }
      if (this.site?.intercept(ws,msg)) {
        if (msg?.type==='hello') clearTimeout(helloTimeout)
        return
      }
      if (!p) {
        if (msg?.type !== 'hello') return error(ws, '请先连接游戏')
        clearTimeout(helloTimeout)
        const name = playerName(msg.name) || '牌友' + randomInt(1000, 10000)
        // A displaced device may still hold a valid login cookie. Give it a
        // restricted lobby so it can sign out without a reconnect loop.
        ws.canConfirm = msg.seatConfirm === true
        const seat = this.seats.attach(ws,user,msg.token,name,limit==='departed')
        p = seat.player
        if (user && !p.room && !this.queueOf(p)) {
          p.name = user.name
          this.moderation?.updatedName(p)
          user.name = p.name
        }
        const welcome = () => {
          this.voice?.revoke(seat.old)
          if (seat.old) this.monitor?.mark(seat.old,'normal')
          seat.old?.close(seat.handoff ? 4002 : 4001, 'session resumed')
          if (ws.voiceEligible) ws.initialVoiceVersion=this.runtime?.voice().version
          send(ws, {type:'welcome',token:seat.token,lanUrl,...this.site?.welcome(ws),
            ...(ws.voiceEligible && this.voice.enabled() && {voiceChat:this.voice.capability}),
            ...(seat.handoff && {handoff:true}), ...(seat.restored && {restored:true}),
            ...(seat.pending && {seatHeld:true}),
            ...(seat.offer && {seatOffer:seat.offer}),
            ...(enabled && {accounts:true,user:user ?? null})})
        }
        if (p.room) {
          this.refresh(p.room,welcome)
          // A rolled-back handoff leaves the old credential valid. Let the
          // previous client retry it instead of clearing its session.
          if (this.failed && seat.old) {
            this.monitor?.mark(seat.old,'storage')
            seat.old.close(1011,'storage unavailable')
          }
        } else {
          welcome()
          this.state(p)
        }
        if (!this.failed) {
          if (seat.pending && !ws.canConfirm) send(ws,{type:'siteNotice',message:'其他设备正在打牌，请更新页面后再接管'})
          if (limit) this.moderation.notice(ws,'pending')
          this.friends?.connect(p)
          this.onMetricsJoin?.(p)
        }
      } else if (p.ws === ws) {
        if (msg?.type === 'takeover') {
          if (msg.action==='cancel') {
            if (ws.seatOffer?.id===msg.id) delete ws.seatOffer
            return
          }
          if (limit==='departed' || this.queueOf(p) || p.room || !ws.canConfirm || !ws.accountKey)
            return error(ws,'当前无法接管该座位')
          if (msg.action==='request') {
            const offer = this.seats.offer(p)
            if (!offer) return error(ws,'原座位已失效')
            return send(ws,{type:'seatOffer',...offer})
          }
          const owner = msg.action==='confirm' && this.seats.verify(p,msg.id)
          if (!owner || this.rooms.get(owner.room.code)!==owner.room)
            return error(ws,'接管请求已过期或座位已变化，请重新申请')
          const old = owner.ws, pending = p
          const token = this.seats.transfer(owner,pending,ws)
          p = owner
          this.refresh(owner.room, () => {
            // Only a committed snapshot can revoke the previous connection.
            this.voice?.revoke(old)
            if (old) this.monitor?.mark(old,'normal')
            old?.close(4002,'session resumed')
            if (ws.voiceEligible) ws.initialVoiceVersion=this.runtime?.voice().version
            send(ws,{type:'welcome',token,lanUrl,...this.site?.welcome(ws),
              ...(ws.voiceEligible && this.voice.enabled() && {voiceChat:this.voice.capability}),
              handoff:true,accounts:true,user})
          })
          if (this.failed) {
            if (old) this.monitor?.mark(old,'storage')
            old?.close(1011,'storage unavailable')
          } else {
            this.friends?.presence.disconnect(pending)
            this.friends?.connect(owner)
            this.onMetricsJoin?.(owner)
          }
          return
        }
        if (limit && (!p.room || limit==='departed') && msg?.type!=='ping') {
          return error(ws,'账号即将封禁，不能进入新牌局')
        }
        try { this.command(p, msg) }
        catch {
          this.monitor?.fault('game')
          error(ws,'游戏操作暂时无法处理，请稍后重试')
        }
      }
    })
    ws.on('close', () => {
      clearTimeout(helloTimeout)
      delete ws.seatOffer
      this.voice?.revoke(ws)
      // A refreshed page can take over before the previous socket closes.
      if (this.failed || !p || p.ws !== ws || this.sessions.get(p.tokenHash)!==p) return
      p.ws = null
      this.dequeue(p)
      this.expireLater(p)
      if (p.room) this.refresh(p.room)
      this.friends?.disconnect(p)
    })
  }

  state(p,maintenanceEnd=false) {
    const common = { type: 'state', name: p.name, now: Date.now() }
    const room = p.room
    if (!room) {
      const queue = this.queueOf(p)
      if (!queue) return send(p.ws, { ...common, screen: 'lobby', count: 0 })
      return send(p.ws, { ...common, screen: 'queue', variant: queue.variant, count: queue.waiting.size })
    }
    const seat = room.players.indexOf(p)
    const players = room.players.map(m => ({
      name: m.name, bot: m.bot, online: online(m), trustee: !!(m.trustee || m.recovering), nextReady: !!m.nextReady,
      ...(m.recovering && {recovering:true}),
      ...(m.filler && { filler: true }),
      ...(room.series && { memberId: m.memberId }),
    }))
    const base = { ...common, mode: room.mode, variant: room.variant, code: room.code, round: room.round, players, seat }
    if (room.mode === 'private') {
      if (p.ws?.voiceEligible && this.voice.enabled()) base.voiceRoom=this.voice.table(room).id
      base.hostSeat = room.players.indexOf(room.host)
      base.waitFriends = !!room.waitFriends
      base.series = room.series.view(room.players, room.game?.phase === 'over')
    }
    if (!room.game) return send(p.ws, { ...base, screen: 'room' })
    // Never serialize room.game or a session. The engine builds an individual projection.
    const game = view(room.game, seat)
    if (p.trustee) game.options = null
    send(p.ws, {
      ...base, screen: 'game', game, id: room.id, deadline: room.deadline,
      ...(maintenanceEnd && {maintenanceEnd:true}),
      winEndsAt: room.winWindow?.endsAt ?? null,
    })
  }

  command(p, msg) {
    const ws = p.ws
    if (blockedDuringPreparation.has(msg?.type) && !this.canStart()) return error(ws,preparing)
    switch (msg?.type) {
      case 'voiceTicket':
        return send(ws,this.voice?.ticket(p,msg) ?? {type:'voiceTicket',error:'暂未启用实时语音'})
      case 'friend':
        if (this.friends) return this.friends.command(p,msg)
        return send(ws,{type:'friendResult',action:msg.action,ok:false,message:'请先登录'})
      case 'ping':
        if (msg.sync===true) this.state(p)
        return send(ws, { type: 'pong' })
      case 'cancel':
        if (!this.dequeue(p)) return error(ws, '当前不在匹配队列')
        this.moderation?.updatedName(p)
        this.state(p)
        return this.friends?.sync([p.uid])
      case 'leave':
        // A delayed waiting-room click must never resign from a newly started game.
        if (!sameRound(p.room, msg) || msg.screen !== (p.room.game ? 'game' : 'room')) {
          return error(ws, '牌桌状态已变化，请重新确认离开')
        }
        this.leave(p)
        return this.state(p)
      case 'again':
      case 'rematch':
        return this.afterGame(p, msg)
      case 'fillBots':
      case 'waitFriends':
        return this.hostAction(p, msg)
      case 'revariant':
        return this.hostVariant(p, msg)
      case 'configureSeries':
        return this.configureSeries(p, msg)
      case 'trustee':
        return this.setTrustee(p, msg)
      case 'act':
        return this.move(p, msg)
      case 'interact':
        return this.interact(p, msg)
    }
    if (msg?.type==='join') {
      const problem = this.join(p,this.rooms.get(msg.code))
      if (problem) error(ws,problem)
      return
    }
    const problem = this.entryProblem(p,['create','practice','match'].includes(msg?.type))
    if (problem) return error(ws,problem)
    switch (msg?.type) {
      case 'name': {
        const name = playerName(msg.name)
        if (!name) return error(ws, '请输入昵称')
        if (p.uid) {
          try { this.accounts.auth.rename(p.uid,name) }
          catch { return error(ws, '修改昵称失败，请稍后重试') }
          for (const other of this.sessions.values()) {
            if (other!==p && other.uid===p.uid && !other.room && !this.queueOf(other)) {
              other.name = name
              this.state(other)
            }
          }
        }
        p.name = name
        if (p.uid) this.friends?.sync([p.uid],[],[p.uid])
        return this.state(p)
      }
      case 'create':
        return this.start(p, 'private', msg.variant)
      case 'practice':
      case 'match':
        return this.start(p, msg.type, msg.variant)
      default:
        error(ws, '未知操作')
    }
  }

  entryProblem(p,checkAccount=true) {
    if (checkAccount && !this.canStart()) return preparing
    if (p.room || this.queueOf(p)) return '请先离开当前牌桌或取消匹配'
    if (!p.uid || !checkAccount) return
    if (this.moderation?.restricted(p.uid)) return '账号已受限，不能进入新牌局'
    if (this.seats.occupied(p.uid,p)) return '此账号已在房间内，请先确认接管原座'
    if (this.queues.some(q=>[...q.waiting].some(m=>m.uid===p.uid))) return '此账号已在匹配中'
  }

  // QR codes, typed room codes and invitations compete for the same seats.
  join(p,room) {
    const problem = this.entryProblem(p)
    if (problem) return problem
    if (!room || room.mode!=='private' || this.rooms.get(room.code)!==room) return '没有找到该房间，请检查房号'
    if (room.game || room.players.length>=4) return '房间已满或已经开局'
    if (p.uid && room.players.some(m=>m.uid===p.uid)) return '此账号已在房间内'
    this.enter(room,[p])
  }

  queueOf(p) {
    return this.queues.find(q => q.waiting.has(p))
  }

  notifyQueue(queue) {
    for (const p of queue.waiting) this.state(p)
  }

  dequeue(p) {
    const queue = this.queueOf(p)
    if (!queue) return false
    queue.waiting.delete(p)
    this.notifyQueue(queue)
    return true
  }

  start(p, mode, variant = 'sichuan') {
    if (!this.canStart()) return error(p.ws,preparing)
    if (this.moderation?.restricted(p.uid)) return error(p.ws,'账号已受限，不能进入新牌局')
    const paused=this.entryPaused(mode)
    if (paused) return error(p.ws,paused)
    const queue = this.queues.find(q => q.variant === variant)
    if (!queue) return error(p.ws, '不支持该麻将玩法')
    let players = [p]
    if (mode === 'practice') {
      players.push(...computers(variant, 3))
    } else if (mode === 'match') {
      // Remove sockets already closing even if their close event has not run.
      const { waiting } = queue
      for (const m of waiting) if (!online(m) || this.moderation?.restricted(m.uid)) waiting.delete(m)
      if (p.uid && [...waiting].some(m=>m.uid===p.uid)) return error(p.ws,'此账号已在匹配中')
      waiting.add(p)
      if (waiting.size < 4) {
        this.notifyQueue(queue)
        return this.friends?.sync([p.uid])
      }
      players = Array.from(waiting)
      waiting.clear()
    }
    let code
    do {
      code = String(randomInt(100000, 1000000))
    } while (this.rooms.has(code) || players.some(m => m.previousCode === code))
    const room = { code, mode, variant, players: [], round: 1, createdAt:Date.now() }
    if (mode === 'private') {
      room.host = p
      room.series = new FriendSeries(this.runtime?.read())
    }
    this.rooms.set(code, room)
    this.enter(room, players)
  }

  enter(room, players) {
    if (!this.canStart()) return
    for (const p of players) {
      this.moderation?.updatedName(p)
      room.series?.join(p)
      room.players.push(p)
      if (!p.bot) p.room = room
    }
    this.refresh(room)
  }

  cancelQueues(message) {
    const waiting=this.queues.flatMap(queue=>[...queue.waiting])
    for (const queue of this.queues) queue.waiting.clear()
    for (const p of waiting) {
      send(p.ws,{type:'siteNotice',message})
      this.moderation?.updatedName(p)
      this.state(p)
    }
    return waiting
  }

  // One committed transition releases the entire waiting population. Calling
  // leave() here would refresh partially empty tables and could deal again.
  drainForMaintenance() {
    try {
      this.cancelQueues('准备维护，已取消匹配')
      for (const room of this.rooms.values()) if (!active(room)) this.endForMaintenance(room)
      this.friends?.invites.clear()
      this.friends?.sync([...this.friends.presence.devices.keys()])
    } catch { storageFault(this) }
  }

  endForMaintenance(room) {
    clearTimeout(room.timer)
    for (const p of room.players) {
      if (p.bot || !p.ws) continue
      if (room.game) this.state(p,true)
      else send(p.ws,{type:'siteNotice',message:'准备维护，已结束等待中的牌桌'})
    }
    this.rooms.delete(room.code)
    for (const p of room.players) {
      if (p.bot) continue
      this.voice?.revoke(p.ws)
      p.previousCode = room.code
      p.room = null
      delete p.handoff
      delete p.memberId
      p.nextReady = p.trustee = false
      if (!p.ws) this.seats.forget(p)
      else {
        this.moderation?.updatedName(p)
        this.state(p)
      }
    }
  }

  leave(p) {
    const room = p.room
    if (!room) return
    this.voice?.revoke(p.ws)
    const seat = room.players.indexOf(p)
    p.previousCode = room.code
    p.room = null
    delete p.handoff
    p.trustee = p.nextReady = false
    if (room.game) room.players[seat] = { name: p.name, bot: true, memberId: p.memberId }
    else room.players.splice(seat, 1)
    this.moderation?.updatedName(p)
    delete p.memberId
    room.waitFriends = false
    if (room.host === p) room.host = null
    room.successors?.delete(p)
    if (room.players.every(m => m.bot) && !(active(room) && !this.canStart())) {
      try { this.store?.remove(room.code) }
      catch { return storageFault(this) }
      clearTimeout(room.timer)
      this.rooms.delete(room.code)
    } else {
      this.refresh(room)
    }
    this.friends?.sync([p.uid],[room])
  }

  configureSeries(p, msg) {
    const room = p.room
    if (!room?.series || room.host !== p) return error(p.ws, '仅好友房房主可设置局数和出牌时间')
    if (msg.code !== room.code || msg.round !== room.round || Object.keys(msg).length !== 5 ||
        !room.series.configure(msg, room)) {
      return error(p.ws, '约局设置无效，或牌局已开始、已有牌友准备')
    }
    this.refresh(room)
  }

  hostAction(p, msg) {
    const room = p.room
    if (room?.mode !== 'private' || room.host !== p) return error(p.ws, '仅好友房房主可操作')
    if (room.players.some(m=>this.moderation?.restricted(m.uid))) return error(p.ws,'当前牌桌有账号受限')
    // These commands carry only type, code and round. Count seats here, after
    // any joins that arrived while the host's confirmation dialog was open.
    if (msg.code !== room.code || msg.round !== room.round || Object.keys(msg).length !== 3) {
      return error(p.ws, '房间操作无效或已过期')
    }
    if (msg.type === 'fillBots') {
      const count = room.players.length
      if (room.game || count < 2 || count > 3 || !room.players.every(online)) {
        return error(p.ws, '需有两到三位真人全部在线并等待开局')
      }
      return this.enter(room, computers(room.variant, 4 - count, true))
    }
    if (room.game?.phase !== 'over' || !room.players.some(m => m.filler) ||
        room.players.some(m => m.bot && !m.filler)) {
      return error(p.ws, '只能在有补位电脑的好友桌结算时等朋友')
    }
    room.waitFriends = true
    p.nextReady = true
    this.refresh(room)
  }

  hostVariant(p, msg) {
    const room = p.room
    if (room?.mode !== 'private' || room.host !== p) return error(p.ws, '仅好友房房主可切换玩法')
    if (room.game && room.game.phase !== 'over') return error(p.ws, '牌局进行中，结算后或等待开局时再切换')
    // The room keeps its code, seats and round; the next deal simply reads the new variant.
    if (!sameRound(room, msg) || !this.queues.some(q => q.variant === msg.variant) ||
        Object.keys(msg).length !== 4) {
      return error(p.ws, '切换玩法无效或已过期')
    }
    if (room.variant === msg.variant) return this.state(p)
    room.variant = msg.variant
    this.refresh(room)
  }

  setTrustee(p, msg) {
    const room = p.room
    if (!room?.game || room.game.phase === 'over' || !sameRound(room, msg) ||
        msg.round !== room.round || typeof msg.enabled !== 'boolean' || 'seat' in msg) {
      return error(p.ws, '只能切换本人当前牌局的托管状态')
    }
    if (!!p.trustee === msg.enabled) return this.state(p)
    p.trustee = msg.enabled
    if (p.trustee) p.trusteeAt = Date.now() + this.timing.bot
    this.refresh(room)
  }

  afterGame(p, msg) {
    if (!this.canStart()) return error(p.ws,preparing)
    if (this.moderation?.restricted(p.uid)) return error(p.ws,'账号已受限，不能进入新牌局')
    const room = p.room
    if (room?.game?.phase !== 'over' || !sameRound(room, msg)) {
      return error(p.ws, '原牌局未结束或已离开')
    }
    if (msg.type === 'rematch' && room.mode !== 'match') return error(p.ws, '仅匹配桌可重新匹配')
    if (room.mode === 'practice' || msg.type === 'rematch') {
      const paused=this.entryPaused(room.mode)
      if (paused) return error(p.ws,paused)
      this.leave(p)
      if (this.failed) return
      return this.start(p, room.mode, room.variant)
    }
    if ('seat' in msg || (msg.ready !== undefined && typeof msg.ready !== 'boolean')) {
      return error(p.ws, '准备操作无效')
    }
    if (room.mode === 'match' && room.players.some(m => m.bot)) return error(p.ws, '有人已离桌，请重新匹配')
    p.nextReady = msg.ready ?? true
    if (room.host === p && !p.nextReady) room.waitFriends = false
    this.refresh(room)
  }

  continueTable(room) {
    if (!this.canStart()) return
    const humans = room.players.filter(m => !m.bot)
    if (!humans.length || !humans.every(m => m.nextReady && online(m) && !this.moderation?.restricted(m.uid))) return
    if (room.mode === 'match' && humans.length !== 4) return
    // A stand-in only plays out that hand. Invited bots stay unless the
    // host wants to invite friends or a human left the table.
    if (room.waitFriends || room.players.some(m => m.bot && !m.filler)) room.players = humans
    room.waitFriends = false
    for (const p of humans) p.nextReady = false
    room.series?.advance()
    room.round++
    room.game = null
    room.step = null
  }

  interact(p, msg) {
    const room = p.room
    if (!room?.game || room.game.phase === 'over' || room.game.phase === 'win' || !sameRound(room, msg)) {
      return error(p.ws, '只能在当前进行中的牌局互动')
    }
    const { kind, key, target } = msg
    const from = room.players.indexOf(p)
    const valid = kind === 'phrase' ? phrases.has(key) && !('target' in msg) : kind === 'prop' && props.has(key)
    if (!valid || Object.keys(msg).some(field => !interactionFields.has(field))) {
      return error(p.ws, '无效的互动内容')
    }
    const event = { type: 'interact', code: room.code, kind, key, from }
    if (kind === 'prop') {
      if (!Number.isInteger(target) || target === from || !room.players[target] || !online(room.players[target])) {
        return error(p.ws, '请选择同桌的其他在线牌友')
      }
      event.target = target
    }
    // Keep the cooldown on the session across reconnects. Interactions are
    // transient and never trigger a state refresh or touch the turn timer.
    const now = Date.now()
    if (now < (p.nextInteraction ?? 0)) return error(p.ws, '每 3 秒可互动一次')
    p.nextInteraction = now + interactionCooldown
    for (const player of room.players) send(player.ws, event)
  }

  move(p, msg) {
    const room = p.room
    if (!room?.game || room.game.phase === 'over') return error(p.ws, '当前没有进行中的牌局')
    if (room.game.phase === 'win') return error(p.ws, '正在展示胡牌，请稍候')
    if (p.trustee) return error(p.ws, '正在托管，请先取消托管')
    if (msg.id !== room.id || Date.now() >= room.deadline) return error(p.ws, '操作已过期')
    const seat = room.players.indexOf(p)
    if (!msg.action || typeof msg.action !== 'object' || 'seat' in msg || 'seat' in msg.action) {
      return error(p.ws, '操作无效')
    }
    try {
      act(room.game, seat, msg.action)
    } catch (e) {
      return error(p.ws, e.message)
    }
    this.refresh(room)
  }

  refresh(room,beforeState) {
    if (this.rooms.get(room.code)!==room) return
    let closeAfter = false
    const settled = room.game?.phase === 'over'
    const finish = settled && !this.canStart()
    const released = settled && room.recoveredHand ? room.players.map(p=>p.uid) : []
    room.unattended = !!room.recoveredHand && active(room) && !room.players.some(p=>!p.bot && online(p))
    if (room.game?.phase === 'over') {
      room.series?.settle(room.round,room.game)
      closeAfter = releaseAbsent(room,this.seats,online)
      try { this.moderation?.beforeSettlement(room) }
      catch { return storageFault(this) }
      if (room.players.every(p=>p.bot)) closeAfter = true
    }
    // Keep the host during reconnect grace. If everyone left behind is
    // offline, a new arrival must not jump ahead of those returning players.
    if (room.mode === 'private' && !room.host) {
      if (!room.successors?.size) room.successors = new Set(room.players.filter(m => !m.bot))
      room.host = room.players.find(m => room.successors.has(m) && online(m))
      if (room.host) room.successors = null
    }
    if (room.game?.phase === 'over' && room.mode !== 'practice') {
      this.continueTable(room)
    }
    if (!room.game && room.players.length === 4 && this.canStart() &&
        room.players.every(p=>online(p) && !this.moderation?.restricted(p.uid))) {
      for (const p of room.players) this.moderation?.updatedName(p)
      room.game = createGame(room.variant)
    }
    const g = room.game
    const starting = g && room.step == null
    // A partial simultaneous decision, refresh or reconnect must not extend the window.
    if (g && g.step !== room.step) {
      const now = Date.now()
      if (room.step == null) {
        room.handId = randomBytes(16).toString('hex')
        room.playedMs = 0
        room.playingSince = now
        room.series?.begin(room.players)
        room.roster = captureSeats(room)
      }
      room.step = g.step
      room.id = randomBytes(12).toString('hex')
      room.winWindow = g.phase === 'win' ? createWinWindow(room.round, g.step, now, this.timing.win) : null
      const duration = room.series && g.phase === 'turn' ? room.series.turnTime(this.timing.turn) : this.timing[g.phase]
      room.deadline = room.winWindow || g.phase === 'over' ? null : now + duration
      room.botAt = room.deadline === null ? null : now + this.timing.bot
      if (g.phase === 'over') {
        for (const p of room.players) p.trustee = false
      }
    }
    // A response to a discard or an opening choice can leave g.step unchanged.
    // Persist it too, before acknowledging the state to any participant.
    try { this.store?.save(room,Date.now(),closeAfter || finish) }
    catch { return storageFault(this) }
    if (finish) {
      try {
        beforeState?.()
        this.endForMaintenance(room)
        this.friends?.sync(released,[room])
      } catch { storageFault(this) }
      return
    }
    if (closeAfter) {
      clearTimeout(room.timer)
      this.rooms.delete(room.code)
      this.friends?.sync(released,[room])
      return
    }
    this.onAdminRefresh?.(room)
    beforeState?.()
    for (const p of room.players) if (p.ws) this.state(p)
    this.schedule(room)
    if (!g || starting || settled) this.friends?.sync(released,[room])
  }

  // An early timeout only needs rearming. Do not resend an unchanged step.
  schedule(room) {
    clearTimeout(room.timer)
    const g = room.game
    if (!g || g.phase === 'over') return
    const window = room.winWindow
    if (window) {
      room.timer = setTimeout(() => this.advance(room, window), window.remaining(Date.now())).unref()
      return
    }
    let due = room.deadline
    for (const [i, p] of room.players.entries()) {
      const at = autoAt(room, p)
      if (at < due && view(g, i).options) due = at
    }
    room.timer = setTimeout(() => this.advance(room), Math.max(0, due - Date.now())).unref()
  }

  advance(room, window = null) {
    if (this.rooms.get(room.code) !== room || window !== room.winWindow) return
    const g = room.game
    const now = Date.now()
    if (window) {
      if (!window.matches(room.round, g)) return
      if (window.remaining(now)) return this.schedule(room)
      resumeWin(g)
      return this.refresh(room)
    }
    let acted = false
    for (let i = 0; i < 4 && g.step === room.step; i++) {
      if (now < room.deadline && now < autoAt(room, room.players[i])) continue
      const action = autoAction(g, i)
      if (!action) continue
      act(g, i, action)
      acted = true
    }
    if (acted) this.refresh(room)
    else this.schedule(room)
  }
}
