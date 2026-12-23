import { randomBytes } from 'node:crypto'

export const active = room => !!room.game && room.game.phase !== 'over'

// Sockets and timers are process-local. A restored step receives a new action
// id, while the stable handId is retained for accounting across restarts.
export function restoreTables(service) {
  service.recovering=true
  const saved = service.store?.load() ?? []
  const restricted = service.serviceMode && service.serviceMode.publicState().phase!=='open'
  for (const room of saved) {
    // Never revive a stale waiting seat from a release that predates the
    // maintenance lock. Keep inconsistent storage visible to the clear check.
    if (restricted && !active(room)) continue
    if (active(room)) {
      room.id = randomBytes(12).toString('hex')
      room.recoveredHand = room.handId
    }
    for (const player of room.players) {
      if (player.bot) continue
      service.seats.restore(player)
      player.restored = true
      if (active(room)) player.recovering = true
      else service.expireLater(player)
    }
    service.rooms.set(room.code,room)
  }
  service.moderation?.reconcile()
  for (const room of service.rooms.values()) {
    service.onAdminRefresh?.(room)
    service.schedule(room)
  }
  service.recovering=false
}

// Missing seats are temporary drivers, never invited filler bots. At the end
// of a recovered hand a returning player who then lost connectivity still
// has normal reconnect grace, unless the whole table is offline.
export function releaseAbsent(room,seats,online) {
  if (!room.recoveredHand || room.handId !== room.recoveredHand) return false
  delete room.recoveredHand
  const empty = !room.players.some(p=>!p.bot && online(p))
  for (const [index,p] of room.players.entries()) {
    if (p.bot || online(p) || (!empty && !p.recovering)) continue
    seats.forget(p)
    p.room = null
    if (room.host === p) room.host = null
    room.successors?.delete(p)
    room.players[index] = {bot:true,name:p.name,memberId:p.memberId}
  }
  return room.players.every(p=>p.bot)
}

// Discard uncommitted in-memory changes on I/O failure. Reconnect clients
// only to the last durable state. Never retry the player command itself.
export function storageFault(service,retrying=false) {
  if (service.failed) return
  service.failed = true
  if (!retrying) service.monitor?.fault('storage')
  console.error('牌局保存失败，正在从已提交的记录恢复，请检查数据卷')
  for (const player of service.sessions.values()) if (player.ws) {
    service.monitor?.mark(player.ws,'storage')
    player.ws.close(1011,'storage unavailable')
  }
  service.dispose()
  service.retry = setTimeout(()=>{
    try {
      restoreTables(service)
      service.failed = false
    } catch {
      service.monitor?.fault('game')
      service.failed = false
      storageFault(service,true)
    }
  },2000).unref()
}
