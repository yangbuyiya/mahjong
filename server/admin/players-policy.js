import { active } from '../persistence/recovery.js'
import { auditActivation, transaction } from './store.js'
import { dayMs, live } from './players-store.js'

const messages = {
  pending:'该账号将在本局结束后封禁，仅可继续本局。',
  active:'该账号已被封禁，暂时无法登录游戏。',
  cancelled:'已取消本局结束后的封禁。',
  disconnected:'管理员已将该账号下线，请重新登录。',
}

function notice(ws,status) {
  if (ws?.readyState!==1) return
  ws.send(JSON.stringify({type:'playerNotice',status,message:messages[status]}))
}

// Build the replacement seats without touching the live players before commit.
// An opening seat remains in the frozen roster and the settlement projection.
function without(room,uids) {
  const players = []
  for (const p of room.players) {
    if (!uids.has(p.uid)) players.push(p)
    else if (room.game) players.push({bot:true,name:p.name,memberId:p.memberId})
  }
  const update = {players,waitFriends:false}
  if (room.mode==='private') {
    update.host = players.includes(room.host) ? room.host : null
    if (!update.host) {
      const candidates = players.filter(p=>!p.bot)
      const remaining = candidates.filter(p=>room.successors?.has(p))
      update.successors = new Set(remaining.length ? remaining : candidates)
      update.host = candidates.find(p=>update.successors.has(p) && p.ws?.readyState===1)
      if (update.host) update.successors = null
    }
  }
  return update
}

export function playerPolicy({db,rooms,accounts,now}) {
  const current = db.prepare('SELECT hand_id,starts_at FROM admin_player_bans WHERE uid=? AND '+live)
  const name = db.prepare('SELECT name FROM accounts WHERE uid=?')
  const pending = db.prepare(`SELECT uid FROM admin_player_bans WHERE hand_id=?
    AND starts_at IS NULL AND ended_at IS NULL`)
  const start = db.prepare(`UPDATE admin_player_bans SET starts_at=?,
    expires_at=CASE WHEN duration>0 THEN ?+duration*? END
    WHERE hand_id=? AND starts_at IS NULL AND ended_at IS NULL RETURNING uid,duration`)
  const revoke = db.prepare('DELETE FROM account_sessions WHERE uid=? RETURNING key')

  function restricted(uid) {
    return !!uid && !!current.get(uid,now())
  }

  function check(uid) {
    if (!uid) return
    const ban = current.get(uid,now())
    if (!ban) return
    if (ban.starts_at!==null) return 'active'
    const room = rooms.seats.occupied(uid)?.room
    return room && active(room) && room.handId===ban.hand_id ? 'pending' : 'departed'
  }

  function notify(uid,status) {
    for (const p of rooms.sessions.values()) if (p.uid===uid) notice(p.ws,status)
    if (status==='pending') rooms.friends?.invalidate(uid)
  }

  // Credential deletion belongs to the audit transaction. Keep socket closure,
  // voice revocation, queue removal and public notifications on the other side.
  function disconnect(uid,release=false) {
    const keys = revoke.all(uid)
    return () => {
      for (const p of rooms.sessions.values()) {
        if (p.uid!==uid) continue
        notice(p.ws,release ? 'active' : 'disconnected')
        rooms.dequeue(p)
        rooms.voice?.revoke(p.ws)
        delete p.handoff
        if (release) {
          p.room = null
          rooms.seats.forget(p)
          rooms.friends?.disconnect(p)
        }
        p.ws?.close(4003,'session expired')
      }
      accounts?.auth.closeSessions(keys)
      rooms.friends?.invalidate(uid)
    }
  }

  function immediate(uid) {
    const room = rooms.seats.occupied(uid)?.room
    if (room && active(room)) throw new Error('对局尚未结束')
    const update = room && without(room,new Set([uid]))
    const after = room && rooms.store.updateSeatsInTransaction({...room,...update})
    const close = disconnect(uid,true)
    return () => {
      if (room) {
        Object.assign(room,update)
        if (room.players.every(p=>p.bot)) {
          clearTimeout(room.timer)
          rooms.rooms.delete(room.code)
        } else if (room.mode==='private' && room.game && room.players.every(p=>p.bot || p.nextReady)) {
          rooms.refresh(room)
        } else {
          rooms.onAdminRefresh?.(room)
          for (const p of room.players) if (p.ws) rooms.state(p)
        }
      }
      after?.()
      close()
      if (room) rooms.friends?.sync([uid],[room])
    }
  }

  function beforeSettlement(room) {
    const uids = new Set(pending.all(room.handId).map(row=>row.uid))
    if (room.players.some(p=>uids.has(p.uid))) Object.assign(room,without(room,uids))
  }

  // The enclosing room transaction owns the settlement marker, history and
  // snapshot. A failed commit restores the original hand, including seats.
  function activate(handId,reason) {
    const at = now()
    const effects = []
    for (const {uid,duration} of start.all(at,at,dayMs,handId)) {
      auditActivation(db,at,{target:uid,reason,duration})
      effects.push(disconnect(uid,true))
    }
    if (effects.length) return () => { for (const apply of effects) apply() }
  }

  function reconcile() {
    const running = new Set([...rooms.rooms.values()].filter(active).map(room=>room.handId))
    const effects = transaction(db,()=>{
      const pending = db.prepare(`SELECT DISTINCT hand_id FROM admin_player_bans
        WHERE starts_at IS NULL AND ended_at IS NULL`).all()
      const actions = pending.filter(row=>!running.has(row.hand_id)).map(row=>activate(row.hand_id,'recovered'))
      // An older release may have settled without applying the pending ban.
      // Never accept those sessions or leave a restored, ownerless seat behind.
      const time = now()
      db.prepare(`DELETE FROM account_sessions WHERE uid IN (
        SELECT uid FROM admin_player_bans WHERE starts_at IS NOT NULL AND ${live})`).run(time)
      for (const room of rooms.rooms.values()) {
        const released = room.players.filter(p=>p.uid && current.get(p.uid,time)?.starts_at!=null)
        if (!released.length) continue
        Object.assign(room,without(room,new Set(released.map(p=>p.uid))))
        actions.push(rooms.store.updateSeatsInTransaction(room))
        for (const p of released) rooms.seats.forget(p)
        if (room.players.every(p=>p.bot)) {
          clearTimeout(room.timer)
          rooms.rooms.delete(room.code)
        }
      }
      return actions
    })
    for (const effect of effects) effect?.()
  }

  function updatedName(p) {
    if (p.uid) p.name = name.get(p.uid)?.name ?? p.name
  }

  accounts?.auth.setGamePolicy(uid=>{
    const state = check(uid)
    if (state==='active') return messages.active
    if (state==='departed') return '该账号即将被封禁，已离座，不能重新进入游戏。'
  })
  rooms.moderation = {restricted,check,beforeSettlement,notice,reconcile,updatedName}
  rooms.store.onHandEnd = activate
  reconcile()
  return {restricted,notify,disconnect,immediate}
}
