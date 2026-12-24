import { digest, publicUser, transaction } from './store.js'
import { fail } from './errors.js'
import { active } from '../persistence/recovery.js'

const pageSize = 20
export const dayMs = 86400000
export const live = 'ended_at IS NULL AND (expires_at IS NULL OR expires_at>?)'

export function integer(value) {
  const n = Number(value)
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(n)) fail('invalid')
  return n
}

export function installPlayers(db) {
  transaction(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS admin_player_notes (
      id INTEGER PRIMARY KEY, uid INTEGER NOT NULL REFERENCES accounts(uid),
      actor INTEGER NOT NULL REFERENCES accounts(uid), at INTEGER NOT NULL, text TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS player_notes ON admin_player_notes(uid,id);
    CREATE TABLE IF NOT EXISTS admin_player_bans (
      id INTEGER PRIMARY KEY, uid INTEGER NOT NULL REFERENCES accounts(uid),
      actor INTEGER NOT NULL REFERENCES accounts(uid), at INTEGER NOT NULL, reason TEXT NOT NULL,
      duration INTEGER NOT NULL CHECK(duration IN (0,1,7,30)), hand_id TEXT,
      starts_at INTEGER, expires_at INTEGER, ended_at INTEGER, ended_by INTEGER, end_reason TEXT,
      CHECK(starts_at IS NOT NULL OR hand_id IS NOT NULL)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS player_bans ON admin_player_bans(uid,id);
    CREATE UNIQUE INDEX IF NOT EXISTS player_open_ban ON admin_player_bans(uid) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS player_hand_bans ON admin_player_bans(hand_id)
      WHERE starts_at IS NULL AND ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS admin_player_versions (
      uid INTEGER PRIMARY KEY REFERENCES accounts(uid), version INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS player_name_change AFTER UPDATE OF name ON accounts
    WHEN OLD.name<>NEW.name BEGIN
      INSERT INTO admin_player_versions(uid,version) VALUES(NEW.uid,1)
        ON CONFLICT(uid) DO UPDATE SET version=version+1;
    END;
  `))
}

function page(db,query,columns,source,args,project=row=>row) {
  const page = integer(query.get('page') ?? '1')
  if (page>1000000) fail('invalid')
  const {total} = db.prepare('SELECT COUNT(*) AS total '+source).get(...args)
  const rows = db.prepare('SELECT '+columns+' '+source+' ORDER BY 1 DESC LIMIT ? OFFSET ?')
    .all(...args,pageSize,(page-1)*pageSize)
  return {items:rows.map(project),total,page,pageSize}
}

function penalty(row) {
  return {
    id:row.id,status:row.starts_at===null ? 'pending' : 'active',
    duration:row.duration ? String(row.duration) : 'permanent',
    startsAt:row.starts_at,expiresAt:row.expires_at,
  }
}

function record(row,time) {
  const ban = penalty(row)
  if (row.ended_by) ban.status = row.starts_at===null ? 'cancelled' : 'lifted'
  else if (row.expires_at!==null && row.expires_at<=time) ban.status = 'expired'
  return {
    ...ban,actor:row.actor,at:row.at,reason:row.reason,
    endedAt:ban.status==='expired' ? row.expires_at : row.ended_at,
    endedBy:row.ended_by,endReason:row.end_reason,
  }
}

export function playerQueries({db,rooms,now}) {
  const activity = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ops_account_activity'").get()
    && db.prepare('SELECT registered_at AS registeredAt,last_login_at AS lastLoginAt FROM ops_account_activity WHERE uid=?')
  const valid = db.prepare('SELECT 1 FROM account_sessions WHERE key=? AND uid=? AND expires>?')
  const stats = db.prepare(`SELECT COUNT(*) count, COUNT(CASE WHEN score>0 THEN 1 END) wins,
    COALESCE(SUM(score),0) score, COALESCE(SUM(zimo),0) zimo FROM history WHERE uid=?`)
  const find = db.prepare('SELECT uid,name,email FROM accounts WHERE uid=?')
  const current = db.prepare('SELECT id,duration,starts_at,expires_at FROM admin_player_bans WHERE uid=? AND '+live)
  const version = db.prepare(`SELECT s.version AS roles,v.version, r.role FROM admin_state s
    LEFT JOIN admin_player_versions v ON v.uid=? LEFT JOIN admin_roles r ON r.uid=? WHERE s.id=1`)

  // Never call auth.valid() or refresh an expiring game session for a read.
  function presence(time) {
    const entries = new Map()
    for (const p of rooms.sessions.values()) {
      if (!p.uid || p.bot) continue
      const entry = entries.get(p.uid) ?? {status:'offline'}
      entries.set(p.uid,entry)
      const online = p.ws?.readyState===1 && p.ws.accountKey && valid.get(p.ws.accountKey,p.uid,time)
      if (p.room) {
        entry.room = p.room
        entry.reserved = !online
      }
      if (online) {
        if (rooms.queueOf(p)) entry.status = 'matching'
        else if (entry.status==='offline') entry.status = 'online'
      }
    }
    for (const entry of entries.values()) {
      if (entry.room && entry.status!=='offline') entry.status = active(entry.room) ? 'playing' : 'room'
    }
    return entries
  }

  function project(row,actor,state,time) {
    const {uid,name,email} = publicUser(row)
    const {status='offline',room,reserved=false} = state.get(uid) ?? {}
    const banRow = current.get(uid,time)
    const ban = banRow ? penalty(banRow) : null
    const inGame = !!room && active(room)
    const table = room ? {code:room.code,instance:room.adminInstance,round:room.round} : null
    const revision = version.get(uid,uid)
    return {
      uid,name,email,status,room:table,inGame,reserved,ban,
      protected:uid===actor.uid || !!revision.role,
      ...activity?.get(uid) ?? {registeredAt:null,lastLoginAt:null},
      version:digest(JSON.stringify([uid,name,revision,ban,status,table,room?.handId,inGame,reserved])),
    }
  }

  function player(uid,actor,time) {
    const row = find.get(uid)
    if (!row) fail('missing')
    return project(row,actor,presence(time),time)
  }

  function list({query,user}) {
    const time = now(), state = presence(time)
    const filters = [], args = []
    if (query.has('uid')) {
      filters.push('uid=?')
      args.push(integer(query.get('uid')))
    }
    if (query.has('name')) {
      const name = query.get('name')
      if (!name.trim() || [...name].length>12 || /[\p{Cc}\p{Cf}]/u.test(name)) fail('invalid')
      filters.push('instr(name,?)>0')
      args.push(name)
    }
    if (query.has('status')) {
      const status = query.get('status')
      if (!['online','offline','playing','room','matching'].includes(status)) fail('invalid')
      const offline = status==='offline'
      const ids = []
      for (const [uid,entry] of state) {
        if (offline ? entry.status!=='offline' : entry.status===status) ids.push(uid)
      }
      filters.push('uid '+(offline ? 'NOT ' : '')+'IN (SELECT value FROM json_each(?))')
      args.push(JSON.stringify(ids))
    }
    if (query.has('ban')) {
      const ban = query.get('ban')
      if (!['none','pending','active'].includes(ban)) fail('invalid')
      const starts = ban==='none' ? '' : ban==='pending' ? ' AND starts_at IS NULL' : ' AND starts_at IS NOT NULL'
      filters.push('uid '+(ban==='none' ? 'NOT ' : '')+'IN (SELECT uid FROM admin_player_bans WHERE '+live+starts+')')
      args.push(time)
    }
    const source = 'FROM accounts'+(filters.length ? ' WHERE '+filters.join(' AND ') : '')
    return page(db,query,'uid,name,email',source,args,row=>project(row,user,state,time))
  }

  function records({query,user},notes) {
    if (!['super','admin'].includes(user.role)) fail('forbidden')
    const uid = integer(query.get('uid')), time = now()
    if (!find.get(uid)) fail('missing')
    if (notes) return page(db,query,'id,actor,at,text','FROM admin_player_notes WHERE uid=?',[uid])
    return page(db,query,'*','FROM admin_player_bans WHERE uid=?',[uid],row=>record(row,time))
  }

  function detail({query,user}) {
    const uid = integer(query.get('uid'))
    return {player:player(uid,user,now()),stats:stats.get(uid)}
  }

  return {list,detail,player,notes:ctx=>records(ctx,true),bans:ctx=>records(ctx,false)}
}
