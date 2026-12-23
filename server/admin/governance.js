import { actions, results, roles, reasons, audit, publicUser, transaction } from './store.js'
import { fail } from './errors.js'
import { runtimeHistory } from './runtime-store.js'

const pageSize = 20
const userColumns = 'a.uid,a.name,a.email,r.role'

function integer(value) {
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) fail('invalid')
  return Number(value)
}

function pagination(query) {
  const page = integer(query.get('page') ?? '1')
  if (page > 1000000) fail('invalid')
  return {page, offset:(page-1)*pageSize}
}

function date(input) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input)) fail('invalid')
  const stamp = Date.parse(input + 'T00:00:00Z')
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10) !== input) fail('invalid')
  return stamp - 8 * 3600000
}

export function createGovernance(db, access, now, players, jobsAvailable=()=>false) {
  const admins = db.prepare(`SELECT ${userColumns} FROM admin_roles r JOIN accounts a USING(uid)
    ORDER BY a.uid LIMIT ? OFFSET ?`)
  const lookup = db.prepare(`SELECT ${userColumns} FROM accounts a LEFT JOIN admin_roles r USING(uid) WHERE a.uid=?`)

  function list(query) {
    const {page, offset} = pagination(query)
    const {total} = db.prepare('SELECT COUNT(*) AS total FROM admin_roles').get()
    return {items:admins.all(pageSize, offset).map(publicUser), total, page, pageSize, version:access.state().version}
  }

  function find(query) {
    const user = lookup.get(integer(query.get('uid')))
    if (!user) fail('missing')
    return {user:publicUser(user), version:access.state().version}
  }

  function change(req, body, event) {
    const target = integer(body.uid)
    const expected = integer(body.version)
    const {role, reason} = body
    if (!(roles.includes(role) || role === 'remove') || !reasons.includes(reason)) fail('invalid')
    return transaction(db, () => {
      const actor = access.identify(req)
      if (actor.role !== 'super') fail('forbidden')
      if (expected !== access.state().version) fail('conflict')
      const user = lookup.get(target)
      if (!user) fail('missing')
      event.target = target
      const before = user.role
      const after = role === 'remove' ? null : role
      if (before === after) fail('invalid')
      if (before === 'super' && !db.prepare("SELECT 1 FROM admin_roles WHERE role='super' AND uid<>?").get(target)) {
        fail('last_super')
      }
      const {version} = db.prepare('UPDATE admin_state SET version=version+1 WHERE id=1 RETURNING version').get()
      if (after) {
        if (players?.restricted(target)) fail('player_banned')
        db.prepare(`INSERT INTO admin_roles(uid,role,version) VALUES(?,?,?)
          ON CONFLICT(uid) DO UPDATE SET role=excluded.role,version=excluded.version`).run(target, after, version)
      } else db.prepare('DELETE FROM admin_roles WHERE uid=?').run(target)
      db.prepare('DELETE FROM admin_sessions WHERE uid=?').run(target)
      if (actor.uid !== target) access.touch(actor)
      audit(db, now(), {action:'change', actor:actor.uid, target, before, after, reason})
      return {version}
    })
  }

  function history(user, query) {
    const {page, offset} = pagination(query)
    const filters = [], params = []
    const condition = (sql, ...values) => { filters.push(sql); params.push(...values) }
    const uid = query.has('uid') ? integer(query.get('uid')) : null
    if (user.role === 'admin') {
      if (uid && user.uid !== uid) fail('forbidden')
      condition('actor=?', user.uid)
    } else if (uid) condition('(actor=? OR target=?)', uid, uid)
    for (const [field, valid] of [['action', actions], ['result', results]]) {
      if (!query.has(field)) continue
      const value = query.get(field)
      if (!valid.includes(value)) fail('invalid')
      condition(field + '=?', value)
    }
    const from = query.has('from') ? date(query.get('from')) : null
    const to = query.has('to') ? date(query.get('to')) : null
    if (from !== null && to !== null && to < from) fail('invalid')
    if (from !== null) condition('at>=?', from)
    if (to !== null) condition('at<?', to + 86400000)
    if (query.has('snapshot')) condition('id<=?', integer(query.get('snapshot')))
    // Filter before counting and paging. Freeze the upper event ID when changing pages.
    const where = filters.length ? ' WHERE ' + filters.join(' AND ') : ''
    const {total, snapshot} = db.prepare('SELECT COUNT(*) AS total,MAX(id) AS snapshot FROM admin_audit' + where).get(...params)
    // Only super admins may correlate audit records with maintenance jobs.
    const jobs = user.role==='super' && jobsAvailable()
    const items = db.prepare(`SELECT a.*,o.room_code AS roomCode,o.round,o.duration,o.rows,
      s.notice_id AS noticeId,s.edition,
      ${user.role==='super'?'s.cycle,s.from_phase AS fromPhase,s.to_phase AS toPhase,':''}
      ${jobs?'COALESCE(j.job_id,s.job_id) AS jobId,j.phase,':''}
      o.from_date AS "from",o.to_date AS "to",o.delivered FROM (
        SELECT id,at,actorType,actor,target,action,result,reason,before,after,count
        FROM admin_audit${where} ORDER BY at DESC,id DESC LIMIT ? OFFSET ?
      ) a LEFT JOIN admin_operations o ON o.audit_id=a.id
      LEFT JOIN admin_site_audit s ON s.audit_id=a.id
      ${jobs?'LEFT JOIN admin_job_audit j ON j.audit_id=a.id':''}
      ORDER BY a.at DESC,a.id DESC`)
      .all(...params, pageSize, offset)
    if (user.role==='super') runtimeHistory(db,items)
    return {items, total, snapshot, page, pageSize}
  }

  return {list, find, change, history}
}
