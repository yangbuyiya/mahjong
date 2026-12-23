// One account can have several lobby sockets and one reserved seat. A
// saved seat alone must not turn a disconnected player into an online one.
export class Presence {
  devices = new Map()
  statuses = new Map()

  constructor(rooms) {
    this.rooms = rooms
  }

  active(p) {
    return p.ws?.readyState === 1 && p.ws.accountKey && this.rooms.accounts.auth.valid(p.ws.accountKey)
  }

  connect(p) {
    if (!p.uid) return
    if (!this.devices.has(p.uid)) this.devices.set(p.uid,new Set())
    this.devices.get(p.uid).add(p)
  }

  disconnect(p) {
    const group = this.devices.get(p.uid)
    if (group?.delete(p) && !group.size) this.devices.delete(p.uid)
  }

  online(uid) {
    return [...this.devices.get(uid) ?? []].filter(p=>this.active(p))
  }

  current(uid) {
    const devices = this.online(uid)
    if (!devices.length) return '离线'
    const room = this.rooms.seats.occupied(uid)?.room
    if (room) return room.game && room.game.phase !== 'over' ? '游戏中' : '房间中'
    return devices.some(p=>this.rooms.queueOf(p)) ? '匹配中' : '在线'
  }

  changed(uid) {
    const value = this.current(uid)
    if (value === this.status(uid)) return false
    if (value === '离线') this.statuses.delete(uid)
    else this.statuses.set(uid,value)
    return true
  }

  status(uid) {
    return this.statuses.get(uid) ?? '离线'
  }

  clear() {
    this.devices.clear()
    this.statuses.clear()
  }
}
