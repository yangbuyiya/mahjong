import { randomUUID } from 'node:crypto'
import { FriendError } from './store.js'

const lifetime = 30000
const expired = '邀请已过期或失效'
const full = '房间已满或已开局'

function index(map,key) {
  if (!map.has(key)) map.set(key,new Set())
  return map.get(key)
}

function drop(map,key,entry) {
  const set = map.get(key)
  if (set?.delete(entry) && !set.size) map.delete(key)
}

// Records stay indexed until the cooldown ends, even if the recipient
// declines immediately. Neither an invitation nor its timer owns a seat.
export class Invitations {
  records = new Map()
  targets = new Map()
  tables = new Map()

  constructor(store,presence,onExpiry,notice) {
    Object.assign(this,{store,presence,onExpiry,notice})
  }

  clear() {
    for (const entry of this.records.values()) clearTimeout(entry.timer)
    this.records.clear()
    this.targets.clear()
    this.tables.clear()
  }

  cooling(uid,target,room) {
    for (const entry of this.targets.get(target) ?? []) {
      if ((entry.sender.uid === uid || entry.room === room) && entry.expiresAt > Date.now()) return true
    }
    return false
  }

  send(sender,target) {
    if (!this.presence.rooms.canStart()) throw new FriendError('准备维护中，暂不能邀请好友')
    const {room,uid} = sender
    const policy = this.presence.rooms.moderation
    if (policy?.restricted(uid) || policy?.restricted(target)) throw new FriendError('对方暂时无法接受邀请')
    if (!room || room.mode !== 'private' || room.game || room.players.length >= 4 ||
        !room.players.includes(sender)) throw new FriendError('请在有空座的好友房邀请')
    if (!this.store.areFriends(uid,target) || this.presence.current(target) !== '在线' ||
        !this.store.enabled(target)) throw new FriendError('对方暂时无法接受邀请')
    if (this.cooling(uid,target,room)) throw new FriendError('已邀请过该好友，请稍后再试')
    const name = this.store.list(uid).friends.find(f=>f.uid===target).name
    const {round,variant,series:{length,seconds}} = room
    const entry = {id:randomUUID(),sender,target,name,room,round,variant,length,seconds,
      expiresAt:Date.now()+lifetime}
    this.records.set(entry.id,entry)
    index(this.targets,target).add(entry)
    index(this.tables,room).add(entry)
    this.arm(entry)
  }

  arm(entry) {
    entry.timer = setTimeout(()=>{
      if (Date.now() < entry.expiresAt) return this.arm(entry)
      this.records.delete(entry.id)
      drop(this.targets,entry.target,entry)
      drop(this.tables,entry.room,entry)
      this.finish(entry,'邀请已过期','邀请已过期')
      this.onExpiry(entry)
    },Math.max(0,entry.expiresAt-Date.now())).unref()
  }

  finish(entry,reason,feedback) {
    if (entry.reason) return
    entry.reason = reason
    if (feedback) this.notice(entry.sender.uid,feedback)
    if (reason !== '已处理') this.notice(entry.target,reason)
  }

  invalid(entry) {
    const {room,sender,target} = entry
    if (entry.reason) return entry.reason
    const policy = this.presence.rooms.moderation
    if (policy?.restricted(sender.uid) || policy?.restricted(target)) return expired
    if (Date.now() >= entry.expiresAt) return '邀请已过期'
    if (sender.room !== room || !room.players.includes(sender)) return expired
    if (room.game || room.players.length >= 4) return full
    if (room.round !== entry.round || room.variant !== entry.variant ||
        room.series.length !== entry.length || room.series.seconds !== entry.seconds) return '约局已变更，请重新邀请'
    if (!this.store.areFriends(sender.uid,target) || !this.store.enabled(target)) return expired
    if (this.presence.rooms.seats.occupied(target) ||
        this.presence.online(target).some(p=>this.presence.rooms.queueOf(p))) return expired
  }

  // Check the exact deadline even if a delayed timer has not run yet.
  take(uid,id,accept) {
    if (accept && !this.presence.rooms.canStart()) throw new FriendError('准备维护中，暂不能接受邀请')
    const entry = this.records.get(id)
    if (!entry || entry.target !== uid) throw new FriendError(expired)
    const invalid = this.invalid(entry)
    if (invalid) throw new FriendError(invalid)
    this.finish(entry,'已处理',accept ? null : '好友已婉拒邀请')
    return entry.room
  }

  // Only examine invitations for the affected players or room.
  reconcile(ids,rooms) {
    const affected = new Set()
    for (const uid of ids) for (const entry of this.targets.get(uid) ?? []) affected.add(entry)
    for (const room of rooms) for (const entry of this.tables.get(room) ?? []) affected.add(entry)
    for (const entry of affected) {
      if (entry.reason) continue
      const reason = this.invalid(entry)
      if (reason) this.finish(entry,reason)
      ids.add(entry.target)
      rooms.add(entry.room)
    }
  }

  incoming(uid) {
    const items = []
    for (const entry of this.targets.get(uid) ?? []) {
      const {id,sender,variant,length,seconds,room,expiresAt} = entry
      if (!entry.reason && expiresAt > Date.now()) {
        items.push({id,name:sender.name,variant,length,seconds,count:room.players.length,expiresAt})
      }
    }
    return items
  }

  names(room) {
    return [...this.tables.get(room) ?? []].filter(e=>!e.reason && e.expiresAt>Date.now()).map(e=>e.name)
  }
}
