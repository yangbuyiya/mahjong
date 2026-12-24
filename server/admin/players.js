import { nickname } from '../account/requests.js'
import { fail } from './errors.js'
import { playerPolicy } from './players-policy.js'
import { dayMs, installPlayers, integer, playerQueries } from './players-store.js'

const reasons = {
  note:['ok'],rename:['inappropriate'],disconnect:['security','disruption'],
  ban:['cheating','abuse','disruption','security'],unban:['appeal','correction'],
}

export function createPlayers({db,rooms,accounts,now=Date.now}) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get()) return {}
  installPlayers(db)
  const policy = playerPolicy({db,rooms,accounts,now})
  if (!accounts) return {restricted:policy.restricted}
  const {player,...queries} = playerQueries({db,rooms,now})
  const touch = db.prepare(`INSERT INTO admin_player_versions(uid,version) VALUES(?,1)
    ON CONFLICT(uid) DO UPDATE SET version=version+1`)

  function change({user,body,mutate},action,write,duration) {
    const target = integer(body.uid)
    const reason = action==='note' ? 'ok' : body.reason
    if (!reasons[action].includes(reason)) fail('invalid')
    return mutate({target,reason,duration},()=>{
      const at = now()
      const current = player(target,user,at)
      if (action!=='note' && current.protected) fail('player_protected')
      if (!/^[a-f0-9]{64}$/.test(body.version)) fail('invalid')
      if (current.version!==body.version) fail('player_changed')
      const after = write(target,at,current)
      if (action!=='rename') touch.run(target) // account name changes also cover player-initiated renames
      if (action==='unban') {
        const term = current.ban.duration
        return {after,duration:term==='permanent' ? 0 : Number(term)}
      }
      return {after}
    })
  }

  function note(ctx) {
    const {text} = ctx.body
    if (!text.trim() || !text.isWellFormed() || [...text].length>300 ||
        /[\p{Cc}\p{Cf}<>]/u.test(text)) fail('invalid')
    return change(ctx,'note',(uid,at)=>{
      db.prepare('INSERT INTO admin_player_notes(uid,actor,at,text) VALUES(?,?,?,?)')
        .run(uid,ctx.user.uid,at,text.trim())
    })
  }

  function rename(ctx) {
    const {name} = ctx.body
    if (nickname(name)!==name) fail('invalid')
    return change(ctx,'rename',(uid,at,current)=>{
      if (name===current.name) fail('invalid')
      accounts.auth.rename(uid,name)
      return () => {
        for (const p of rooms.sessions.values()) {
          if (p.uid!==uid || p.room || rooms.queueOf(p)) continue
          p.name = name
          rooms.state(p)
        }
        rooms.friends?.sync([uid],[],[uid])
      }
    })
  }

  function ban(ctx) {
    const {duration,reason} = ctx.body
    if (!['1','7','30','permanent'].includes(duration)) fail('invalid')
    const days = duration==='permanent' ? 0 : Number(duration)
    return change(ctx,'ban',(uid,at,current)=>{
      if (!days && ctx.user.role!=='super') fail('forbidden')
      if (current.ban) fail('player_changed')
      const handId = current.inGame ? rooms.seats.occupied(uid).room.handId : null
      if (current.inGame && !handId) fail('unavailable')
      // Expiry is evaluated on every read. Retire the old row only on the
      // next write, preserving its exact historical end and the unique index.
      db.prepare(`UPDATE admin_player_bans SET ended_at=expires_at
        WHERE uid=? AND ended_at IS NULL AND expires_at<=?`).run(uid,at)
      db.prepare(`INSERT INTO admin_player_bans(uid,actor,at,reason,duration,hand_id,starts_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(uid,ctx.user.uid,at,reason,days,handId,
          handId ? null : at,handId || !days ? null : at+days*dayMs)
      return handId ? ()=>policy.notify(uid,'pending') : policy.immediate(uid)
    },days)
  }

  function unban(ctx) {
    const id = integer(ctx.body.banId)
    return change(ctx,'unban',(uid,at,{ban})=>{
      if (ban?.id!==id) fail('player_changed')
      if (ban.duration==='permanent' && ctx.user.role!=='super') fail('forbidden')
      db.prepare(`UPDATE admin_player_bans SET ended_at=?,ended_by=?,end_reason=?
        WHERE uid=? AND id=?`).run(at,ctx.user.uid,ctx.body.reason,uid,id)
      if (ban.status==='pending') return ()=>policy.notify(uid,'cancelled')
    })
  }

  return {
    ...queries,note,rename,ban,unban,restricted:policy.restricted,
    disconnect:ctx=>change(ctx,'disconnect',uid=>policy.disconnect(uid)),
  }
}
