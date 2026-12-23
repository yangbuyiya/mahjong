import { createFriendStore, FriendError } from './store.js'
import { Presence } from './presence.js'
import { Invitations } from './invitations.js'
import { SettlementContacts } from './settlement.js'
import { friendCommand } from './commands.js'

// These projections are independent of the public game state. A new
// connection always gets a baseline, even when the old tab is still open.
export class Friends {
  sent = new WeakMap()

  constructor(rooms,send) {
    this.rooms = rooms
    this.send = send
    this.store = createFriendStore(rooms.accounts.db)
    this.presence = new Presence(rooms)
    this.contacts = new SettlementContacts(this.store)
    this.invites = new Invitations(this.store,this.presence,
      e=>this.sync([e.sender.uid,e.target],[e.room]),
      (uid,message)=>this.notice(uid,message))
  }

  dispose() {
    this.presence.clear()
    this.invites.clear()
  }

  notice(uid,message) {
    try {
      for (const p of this.presence.online(uid)) this.send(p.ws,{type:'friendNotice',message})
    } catch {
      // Expiry runs outside the room command handler. Never send to an
      // unverified device or stop the timer loop when auth is unavailable.
      console.error('好友提示暂时无法送达')
    }
  }

  command(p,msg) {
    const reply = {type:'friendResult',action:typeof msg.action==='string'?msg.action:''}
    try {
      if (!p.uid || !this.presence.active(p)) throw new FriendError('请先登录')
      const result = friendCommand(this,p,msg)
      if (!this.rooms.failed) this.send(p.ws,{...reply,ok:true,...result})
    } catch (error) {
      if (p.uid && (msg.action==='accept' || msg.action==='decline')) this.sync([p.uid])
      const message = error instanceof FriendError ? error.message : '好友服务暂时不可用，请重试'
      this.send(p.ws,{...reply,ok:false,message})
    }
  }

  connect(p) {
    this.presence.connect(p)
    this.sync([p.uid],p.room?[p.room]:[])
  }

  disconnect(p) {
    this.presence.disconnect(p)
    this.sync([p.uid])
  }

  invalidate(uid) {
    const ids = [uid], rooms = []
    for (const entry of this.invites.records.values()) {
      if (entry.reason || (entry.sender.uid!==uid && entry.target!==uid)) continue
      this.invites.finish(entry,'邀请已失效')
      ids.push(entry.target,entry.sender.uid)
      rooms.push(entry.room)
    }
    this.sync(ids,rooms)
  }

  // Keep social delivery failures independent of the saved turn and timer.
  sync(accounts, tables=[], notify=[]) {
    if (this.rooms.failed) return
    try {
      this.publish(accounts,tables,notify)
    } catch {
      console.error('好友状态同步失败，请检查账号数据库')
    }
  }

  publish(accounts,tables,notify) {
    const ids = new Set(accounts.filter(Boolean))
    const rooms = new Set(tables)
    for (const room of rooms) for (const p of room.players) if (p.uid) ids.add(p.uid)
    const changed = new Set(notify)
    for (const uid of ids) if (this.presence.changed(uid)) changed.add(uid)
    const profiles = new Map()
    for (const uid of changed) {
      const profile = this.store.list(uid)
      profiles.set(uid,profile)
      const {friends,incoming,outgoing} = profile
      for (const peer of [...friends,...incoming,...outgoing]) ids.add(peer.uid)
    }
    this.invites.reconcile(ids,rooms)
    for (const room of rooms) {
      if (room.mode!=='private' || room.game) continue
      const names = this.invites.names(room)
      for (const p of room.players) {
        if (p.uid) ids.add(p.uid)
        if (p.ws && (!p.uid || this.presence.active(p))) {
          // A player can leave and rejoin on the same socket. Their new
          // membership needs a baseline even if all pending names match.
          const membership = [room.code,room.round,p.memberId].join('/')
          this.deliver(p,'roomInvites',{names},membership)
        }
      }
    }
    // Read each connected account once before walking its friends. This
    // avoids repeating a preference query for every edge in a shared group.
    const online = new Map()
    for (const uid of ids) {
      const devices = this.presence.online(uid)
      if (!devices.length) continue
      online.set(uid,devices)
      if (!profiles.has(uid)) profiles.set(uid,this.store.list(uid))
    }
    const preferences = new Map()
    for (const [uid,profile] of profiles) preferences.set(uid,profile.enabled)
    for (const [uid,devices] of online) this.account(uid,devices,profiles.get(uid),preferences)
  }

  account(uid,devices,profile,preferences) {
    const items = this.invites.incoming(uid)
    for (const p of devices) {
      const friends = profile.friends.map(({uid:target,name})=>{
        const status = this.presence.status(target)
        if (status==='在线' && !preferences.has(target)) preferences.set(target,this.store.enabled(target))
        const available = status==='在线' && this.rooms.canStart() && preferences.get(target) &&
          !this.invites.cooling(uid,target,p.room)
        return {uid:target,name,status,available}
      })
      this.deliver(p,'friends',{...profile,friends})
      this.deliver(p,'invitations',{items})
      if (p.room?.game?.phase === 'over') {
        this.deliver(p,'friendSeats',{items:this.contacts.items(p)},p.room.handId)
      }
    }
  }

  deliver(p,type,data,context) {
    const {ws} = p
    if (!this.sent.has(ws)) this.sent.set(ws,{})
    const last = this.sent.get(ws)
    const body = JSON.stringify(data)
    if (last[type]?.body === body && last[type].context === context) return
    last[type] = {body,context}
    this.send(ws,{type,...data,...(type==='invitations' && {now:Date.now()})})
  }
}
