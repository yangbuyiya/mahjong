import { maskedAddress } from '../account/mail.js'
import { dayOf, midnight, dayMs } from './metrics-store.js'
import { fail } from './errors.js'
import { random, transaction } from './store.js'

const business = ['register','reset']
const purposes = [...business,'check','test','alert']
const statuses = ['queued','running','verified','accepted','failed','unknown','interrupted']
const fields = 'id,jobId,actor,purpose,mode,target,at,status,source,reason,duration,confirmedBy,confirmedAt'
const retained = at => midnight(dayOf(at)-29)
const pageSize = 20

function date(input) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) fail('invalid')
  const value = Date.parse(input + 'T00:00:00Z')
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0,10)!==input) fail('invalid')
  return value - 8*3600000
}

function visible(row,uid) {
  if (!row) return null
  return {...row,canConfirm:row.purpose==='test' && row.status==='accepted' && row.confirmedAt===null && row.actor===uid}
}

export function outcome(purpose,ok,value) {
  const source = ['doh','fallback','system','fixed'].includes(value?.source) ? value.source : null
  if (ok) return {source,status:purpose==='check'?'verified':'accepted',reason:null}
  const reason = ['auth','connect','timeout','dns','tls','rejected','unavailable','revoked','interrupted','unknown']
    .includes(value?.reason) ? value.reason : purpose==='check'?'connect':'unknown'
  return {source,status:reason==='unknown'?'unknown':'failed',reason}
}

export function mailStore(db,now) {
  const start = now()
  const delayed = new Map()
  let gap, lastHealthy=start
  function markMissing() { gap ??= now() }
  function recordGap(from,to) {
    db.prepare('INSERT INTO admin_mail_gaps(start,finish) VALUES(?,?)').run(from,to)
  }
  transaction(db,()=>{
    db.exec(`
      CREATE TABLE IF NOT EXISTS admin_mail_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        jobId TEXT, recipient INTEGER, actor INTEGER, purpose TEXT NOT NULL,
        mode TEXT, target TEXT, at INTEGER NOT NULL, status TEXT NOT NULL,
        source TEXT, reason TEXT, duration INTEGER, confirmedBy INTEGER, confirmedAt INTEGER,
        UNIQUE(jobId,recipient)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS admin_mail_time ON admin_mail_events(at,seq);
      CREATE INDEX IF NOT EXISTS admin_mail_kind ON admin_mail_events(purpose,at,seq);
      CREATE INDEX IF NOT EXISTS admin_mail_status ON admin_mail_events(status,at,seq);
      CREATE INDEX IF NOT EXISTS admin_mail_quota ON admin_mail_events(purpose,actor,at);
      CREATE INDEX IF NOT EXISTS admin_mail_mode ON admin_mail_events(purpose,mode,at,seq);
      CREATE TABLE IF NOT EXISTS admin_mail_coverage (
        id INTEGER PRIMARY KEY CHECK(id=1), start INTEGER NOT NULL, last INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS admin_mail_gaps (start INTEGER NOT NULL, finish INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS admin_mail_hits (
        day INTEGER NOT NULL, rule TEXT NOT NULL, hits INTEGER NOT NULL, PRIMARY KEY(day,rule)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS admin_mail_daily (
        day INTEGER NOT NULL, purpose TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0,
        accepted INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
        unknown INTEGER NOT NULL DEFAULT 0, duration INTEGER NOT NULL DEFAULT 0,
        samples INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,purpose)
      ) STRICT;
    `)
    const old = db.prepare('SELECT last FROM admin_mail_coverage WHERE id=1').get()
    if (old && old.last!==start) recordGap(Math.min(old.last,start),Math.max(old.last,start))
    db.prepare('INSERT OR REPLACE INTO admin_mail_coverage SELECT 1,COALESCE((SELECT start FROM admin_mail_coverage),?),?')
      .run(start,start)
    // A previous process may have submitted an OTP before stopping.
    db.exec(`UPDATE admin_mail_events SET status='unknown',reason='unknown'
      WHERE purpose IN ('register','reset') AND status='running';
      UPDATE admin_mail_daily SET unknown=total-accepted-failed;`)
  })

  const insert = db.prepare(`INSERT INTO admin_mail_events(id,jobId,recipient,actor,purpose,mode,target,at,status)
    VALUES(?,?,?,?,?,?,?,?,?)`)
  const update = db.prepare(`UPDATE admin_mail_events SET status=?,reason=?,source=?,duration=?
    WHERE id=? AND status IN ('queued','running')`)
  const increment = db.prepare(`INSERT INTO admin_mail_daily(day,purpose,total) VALUES(?,?,1)
    ON CONFLICT(day,purpose) DO UPDATE SET total=total+1`)
  const summarize = db.prepare(`UPDATE admin_mail_daily SET accepted=accepted+?,failed=failed+?,
    unknown=unknown+?,duration=duration+?,samples=samples+1 WHERE day=? AND purpose=?`)
  const hit = db.prepare(`INSERT INTO admin_mail_hits VALUES(?,?,1)
    ON CONFLICT(day,rule) DO UPDATE SET hits=hits+1`)

  function add({id,jobId=null,recipient=null,actor=null,purpose,mode=null,target=null,at,status='queued'}) {
    insert.run(id,jobId,recipient,actor,purpose,mode,target,at,status)
  }
  function finish({id,at},{status,reason,source=null},end) {
    const duration = end===null ? null : Math.max(0,end-at)
    if (!update.run(status,reason,source,duration,id).changes) throw Error('邮件状态已变化')
    return duration
  }

  function collect(fn) {
    try { return fn() } catch { markMissing() }
  }
  function recordBusiness(event,result,end) {
    transaction(db,()=>{
      const duration = finish(event,result,end)
      const {status} = result
      summarize.run(+(status==='accepted'),+(status==='failed'),+(status==='unknown'),duration,dayOf(event.at),event.purpose)
    })
  }
  const observer = {
    hit(rule) { collect(()=>hit.run(dayOf(now()),rule)) },
    start(purpose,email) {
      // Do not grow an unbounded queue if only terminal writes are failing.
      if (delayed.size>=250) return markMissing()
      return collect(()=>transaction(db,()=>{
        const event = {id:random(12),at:now(),purpose}
        add({...event,target:maskedAddress(email),status:'running'})
        increment.run(dayOf(event.at),purpose)
        return event
      }))
    },
    finish(event,ok,value) {
      const end=now(), result=outcome(event.purpose,ok,value)
      try { recordBusiness(event,result,end) }
      catch {
        // Keep no address, code or raw error while waiting for storage.
        delayed.set(event.id,{event,result,end})
        markMissing()
      }
    }
  }

  // One bounded batch per pass. Administrative history is independent of
  // the 30-day retention window for OTP telemetry.
  function sample() {
    const at = now(), first = retained(at)
    collect(()=>{
      for (const {event,result,end} of delayed.values()) {
        recordBusiness(event,result,end)
        delayed.delete(event.id)
      }
      transaction(db,()=>{
        if (gap!==undefined) recordGap(gap,at)
        db.prepare('UPDATE admin_mail_coverage SET last=? WHERE id=1').run(at)
        db.prepare(`DELETE FROM admin_mail_events WHERE seq IN (
          SELECT seq FROM admin_mail_events WHERE purpose IN ('register','reset') AND at<? LIMIT 250)`).run(first)
        for (const table of ['admin_mail_daily','admin_mail_hits']) {
          db.prepare('DELETE FROM '+table+' WHERE day<?').run(dayOf(first))
        }
        db.prepare('DELETE FROM admin_mail_gaps WHERE finish<?').run(first)
      })
      gap = undefined
    })
  }
  function coverage(from,to) {
    const {start,last} = db.prepare('SELECT start,last FROM admin_mail_coverage').get()
    const floor = Math.max(start,retained(now()))
    const gaps = db.prepare(`SELECT start AS "from",finish AS "to" FROM admin_mail_gaps
      WHERE finish>=? AND start<=? ORDER BY start DESC LIMIT 30`).all(from,to)
    if (gap!==undefined && to>=gap) gaps.unshift({from:gap,to:now()})
    // The on-disk heartbeat bounds a possible outage after a crash. While
    // healthy, the live observer also covers the time since that heartbeat.
    if (gap===undefined) lastHealthy=now()
    return {start:floor,last:gap===undefined ? lastHealthy : Math.max(lastHealthy,last),
      complete:from>=floor && from<=to && !gaps.length && to<=now(),gaps}
  }

  function summary(days) {
    const at = now(), end = dayOf(at), begin = end-days+1
    const range = coverage(midnight(begin),at)
    const empty = range.complete ? 0 : null
    const stats = {}
    for (const purpose of business) {
      const row = db.prepare(`SELECT SUM(total) total,SUM(accepted) accepted,SUM(failed) failed,
        SUM(unknown) unknown,SUM(total-accepted-failed-unknown) pending,
        ROUND(1.0*SUM(duration)/NULLIF(SUM(samples),0)) duration
        FROM admin_mail_daily WHERE day BETWEEN ? AND ? AND purpose=?`).get(begin,end,purpose)
      for (const key of ['total','accepted','failed','unknown','pending']) row[key] ||= empty
      stats[purpose] = row
    }
    const hits = {cooldown:empty,mail:empty,outbox:empty}
    for (const row of db.prepare(`SELECT rule,SUM(hits) hits FROM admin_mail_hits
      WHERE day BETWEEN ? AND ? GROUP BY rule`).all(begin,end)) hits[row.rule]=row.hits
    return {stats,hits,coverage:range,days}
  }
  function latest(uid) {
    const check = db.prepare(`SELECT ${fields} FROM admin_mail_events
      WHERE purpose='check' AND mode=? ORDER BY at DESC,seq DESC LIMIT 1`)
    const test = db.prepare(`SELECT ${fields} FROM admin_mail_events
      WHERE purpose='test' ORDER BY at DESC,seq DESC LIMIT 1`).get()
    return {normal:visible(check.get('normal'),uid),fresh:visible(check.get('fresh'),uid),test:visible(test,uid)}
  }

  function events({query,user}) {
    const clauses = [], values = []
    function where(sql,...params) { clauses.push(sql); values.push(...params) }
    for (const [key,allow] of [['purpose',purposes],['status',statuses]]) {
      if (!query.has(key)) continue
      if (!allow.includes(query.get(key))) fail('invalid')
      where(key+'=?',query.get(key))
    }
    if (query.has('id')) {
      if (!/^[a-f0-9]{24}$/.test(query.get('id'))) fail('invalid')
      where('id=?',query.get('id'))
    }
    const at = now(), first = retained(at)
    const from = query.has('from') ? date(query.get('from')) : null
    const to = query.has('to') ? date(query.get('to'))+dayMs : null
    if (from!==null && to!==null && to<=from) fail('invalid')
    if (from!==null) where('at>=?',from)
    if (to!==null) where('at<?',to)
    if (from===null || from<first) where("(at>=? OR purpose NOT IN ('register','reset'))",first)
    const page = query.get('page') ?? '1'
    if (!/^[1-9]\d{0,5}$/.test(page)) fail('invalid')
    if (query.has('snapshot')) {
      const stamp = query.get('snapshot')
      if (!/^[1-9]\d*$/.test(stamp) || !Number.isSafeInteger(Number(stamp))) fail('invalid')
      where('seq<=?',Number(stamp))
    }
    const filter = clauses.length ? ' WHERE '+clauses.join(' AND ') : ''
    // The default first page refreshes during polling. SQLite can count the
    // whole table and find its high-water mark without walking every event.
    const {total,snapshot} = !query.size || query.size===1 && query.has('page')
      ? db.prepare(`SELECT (SELECT COUNT(*) FROM admin_mail_events) -
        (SELECT COUNT(*) FROM admin_mail_events WHERE purpose IN ('register','reset') AND at<?) total,
        (SELECT MAX(seq) FROM admin_mail_events) snapshot`).get(first)
      : db.prepare('SELECT COUNT(*) total,MAX(seq) snapshot FROM admin_mail_events'+filter).get(...values)
    const rows = db.prepare(`SELECT ${fields} FROM admin_mail_events${filter}
      ORDER BY at DESC,seq DESC LIMIT ? OFFSET ?`).all(...values,pageSize,(+page-1)*pageSize)
    const range = coverage(from??first,to===null ? at : Math.min(to-1,at))
    return {items:rows.map(row=>visible(row,user.uid)),total,snapshot,page:+page,pageSize,coverage:range}
  }

  return {add,finish,events,summary,latest,sample,observer}
}
