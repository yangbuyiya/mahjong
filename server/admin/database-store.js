import { dayOf, midnight, dateOf } from './metrics-store.js'
import { random, transaction } from './store.js'
import { fail } from './errors.js'

export const live = "status IN ('pending','running')"
export const available = "type='backup' AND status='success' AND file='available'"

export function installDatabase(db) {
  transaction(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS admin_backup_policy (
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 0, minute INTEGER NOT NULL DEFAULT 240,
      retention INTEGER NOT NULL DEFAULT 7, first_day INTEGER, changed_at INTEGER
    ) STRICT;
    INSERT OR IGNORE INTO admin_backup_policy(id) VALUES (1);
    CREATE TABLE IF NOT EXISTS admin_backup_changes (
      job_id TEXT PRIMARY KEY, version INTEGER UNIQUE NOT NULL, actor INTEGER NOT NULL,
      at INTEGER NOT NULL, enabled INTEGER NOT NULL, minute INTEGER NOT NULL,
      retention INTEGER NOT NULL, first_day INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS admin_db_jobs (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, type TEXT NOT NULL,
      actor INTEGER, day INTEGER, parent TEXT UNIQUE, created_at INTEGER NOT NULL,
      started_at INTEGER, ended_at INTEGER, status TEXT NOT NULL, reason TEXT,
      bytes INTEGER, verified INTEGER, file TEXT, removed INTEGER,
      stage TEXT, identity TEXT, fingerprint TEXT, modified TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS db_auto_day ON admin_db_jobs(day) WHERE type='backup';
    CREATE UNIQUE INDEX IF NOT EXISTS db_busy ON admin_db_jobs((1)) WHERE ${live};
    CREATE INDEX IF NOT EXISTS db_time ON admin_db_jobs(created_at,seq);
    CREATE INDEX IF NOT EXISTS db_type ON admin_db_jobs(type,seq);
    CREATE INDEX IF NOT EXISTS db_file ON admin_db_jobs(file,seq);
    CREATE TABLE IF NOT EXISTS admin_db_alerts (
      job_id TEXT PRIMARY KEY REFERENCES admin_db_jobs(id), at INTEGER NOT NULL,
      reason TEXT NOT NULL, registered INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS db_alert_pending ON admin_db_alerts(registered,at);
  `))
}

function integer(value) {
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) fail('invalid')
  return Number(value)
}

export function nextRun(db,at) {
  const today=dayOf(at)
  const row=db.prepare('SELECT * FROM admin_backup_policy WHERE id=1').get()
  const ran=!!db.prepare("SELECT 1 FROM admin_db_jobs WHERE type='backup' AND day=?").get(today)
  let day=Math.max(today+Number(ran),row.first_day)
  // A clock rollback may leave additional claimed days ahead of today.
  while (row.enabled && day>today && db.prepare("SELECT 1 FROM admin_db_jobs WHERE type='backup' AND day=?").get(day)) day++
  const nextAt=row.enabled ? midnight(day)+row.minute*60000 : null
  return {row,today,nextAt,ran}
}

export function policy(db,at) {
  const {row,today,nextAt,ran}=nextRun(db,at)
  const {minute,version,retention,enabled,first_day}=row
  const count=enabled ? db.prepare(`SELECT COUNT(*) AS n FROM admin_db_jobs
    WHERE type='backup' AND day>=? AND day<?`).get(first_day,today).n : 0
  const automaticDays=db.prepare(`SELECT day FROM admin_db_jobs WHERE ${available} AND day IS NOT NULL ORDER BY day`)
    .all().map(r=>dateOf(r.day))
  const time=[Math.floor(minute/60),minute%60].map(n=>String(n).padStart(2,'0')).join(':')
  return {version,enabled:!!enabled,time,retentionDays:retention,nextAt,ranToday:ran,
    missedDays:enabled ? Math.max(0,today-first_day-count) : 0,automaticDays}
}

export function changePolicy(db,at,{body,user,mutate}) {
  const {enabled,time,retentionDays,version}=body
  const days=integer(retentionDays)
  if (!['0','1'].includes(enabled) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || days<1 || days>90) fail('invalid')
  const minute=Number(time.slice(0,2))*60+Number(time.slice(3))
  const jobId=random(16)
  return mutate({jobId},()=>{
    const {row,today,ran}=nextRun(db,at)
    if (integer(version)!==row.version) fail('policy_conflict')
    const first=enabled==='0' ? null : row.enabled && row.minute===minute
      ? row.first_day : today+Number(ran || midnight(today)+minute*60000<=at)
    db.prepare(`UPDATE admin_backup_policy SET version=version+1,enabled=?,minute=?,retention=?,
      first_day=?,changed_at=? WHERE id=1`).run(Number(enabled),minute,days,first,at)
    db.prepare(`INSERT INTO admin_backup_changes(job_id,version,actor,at,enabled,minute,retention,first_day)
      VALUES(?,?,?,?,?,?,?,?)`).run(jobId,row.version+1,user.uid,at,Number(enabled),minute,days,first)
    return {result:{policy:policy(db,at)}}
  })
}

export function history(db,query,project) {
  const pageSize=20, page=integer(query.get('page') ?? '1')
  if (page<1 || page>1000000 || page>1 && !query.has('snapshot')) fail('invalid')
  const latest=db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM admin_db_jobs').get().seq
  const snapshot=query.has('snapshot') ? integer(query.get('snapshot')) : latest
  if (snapshot>latest) fail('invalid')
  const conditions=['seq<=?'], args=[snapshot]
  for (const [key,valid] of [
    ['id',/^[0-9a-f]{32}$/],
    ['type',/^(check|backup|cleanup)$/],
    ['status',/^(pending|running|success|failed|interrupted|cancelled)$/],
  ]) {
    if (!query.has(key)) continue
    if (!valid.test(query.get(key))) fail('invalid')
    conditions.push(key+'=?')
    args.push(query.get(key))
  }
  const from='FROM admin_db_jobs WHERE '+conditions.join(' AND ')
  const total=db.prepare('SELECT COUNT(*) AS n '+from).get(...args).n
  const items=db.prepare(`SELECT * ${from} ORDER BY created_at DESC,seq DESC LIMIT ? OFFSET ?`)
    .all(...args,pageSize,(page-1)*pageSize).map(project)
  return {items,total,page,pageSize,snapshot}
}
