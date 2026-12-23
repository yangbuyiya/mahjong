import { transaction } from './store.js'
import { fail } from './errors.js'

export const initialMode={phase:'open',version:0,cycle:0,message:'',expectedAt:null,jobId:null}

export function validMessage(text) {
  return typeof text==='string' && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) &&
    !!text.trim() && [...text.trim()].length<=120
}

// Initialize only an actual legacy database. Replacing a missing singleton
// with an open row would bypass a maintenance cycle after storage damage.
export function installMode(db) {
  transaction(db,()=>{
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    const tables=['admin_service_mode','admin_service_cycles','admin_service_attempts']
    if (tables.every(name=>exists.get(name))) return
    if (tables.some(name=>exists.get(name)) || exists.get('admin_site_audit') &&
        db.prepare('SELECT 1 FROM admin_site_audit WHERE cycle IS NOT NULL LIMIT 1').get()) fail('unavailable')
    db.exec(`
      CREATE TABLE admin_service_mode (
        id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, cycle INTEGER NOT NULL,
        phase TEXT NOT NULL CHECK(phase IN ('open','preparing','maintenance')),
        message TEXT NOT NULL, expected_at INTEGER, updated_at INTEGER, job_id TEXT
      ) STRICT;
      INSERT INTO admin_service_mode VALUES(1,0,0,'open','',NULL,NULL,NULL);
      CREATE TABLE admin_service_cycles (
        cycle INTEGER PRIMARY KEY, actor INTEGER NOT NULL, created_at INTEGER NOT NULL,
        entered_at INTEGER, ended_at INTEGER, ended_by INTEGER
      ) STRICT;
      CREATE UNIQUE INDEX current_cycle ON admin_service_cycles((1)) WHERE ended_at IS NULL;
      CREATE TABLE admin_service_attempts (
        job_id TEXT PRIMARY KEY REFERENCES admin_db_jobs(id),
        cycle INTEGER NOT NULL REFERENCES admin_service_cycles(cycle),
        actor INTEGER NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER,
        outcome TEXT CHECK(outcome IN ('entered','cancelled','failed')), reason TEXT
      ) STRICT;
      CREATE INDEX service_attempts ON admin_service_attempts(cycle,created_at);
      CREATE UNIQUE INDEX current_attempt ON admin_service_attempts(cycle) WHERE ended_at IS NULL;
    `)
  })
  return modeReader(db)
}

export function modeReader(db) {
  const query=db.prepare(`SELECT m.phase,m.version,m.cycle,m.message,m.expected_at AS expectedAt,
      m.job_id AS jobId,a.outcome,a.actor,c.entered_at AS entered,c.ended_at AS ended,
      a.job_id AS associated,(SELECT COALESCE(MAX(cycle),0) FROM admin_service_cycles) AS latest
    FROM admin_service_mode m LEFT JOIN admin_service_cycles c ON c.cycle=m.cycle
    LEFT JOIN admin_service_attempts a ON a.job_id=m.job_id AND a.cycle=m.cycle WHERE m.id=1`)
  return ()=>{
    const r=query.get()
    if (!r || !Number.isSafeInteger(r.version) || r.version<0 || r.cycle!==r.latest ||
        r.version<r.cycle || r.cycle<0 || r.associated!==r.jobId) fail('unavailable')
    if (r.phase==='open') {
      if (r.jobId || r.message!=='' || r.expectedAt!==null || (r.cycle && r.ended===null)) fail('unavailable')
    } else if (!['preparing','maintenance'].includes(r.phase) || !validMessage(r.message) ||
        !Number.isSafeInteger(r.expectedAt) || r.expectedAt<=0 || !r.cycle || r.ended!==null ||
        (r.phase==='maintenance')!==(r.entered!==null) ||
        (r.phase==='maintenance')!==(r.outcome==='entered')) fail('unavailable')
    return r
  }
}

export function writeMode(db,prior,changes,at) {
  const {phase,cycle,message,expectedAt,jobId}={...prior,...changes}
  const updated=db.prepare(`UPDATE admin_service_mode SET version=version+1,phase=?,cycle=?,
    message=?,expected_at=?,updated_at=?,job_id=? WHERE id=1 AND version=? AND cycle=? AND phase=?`)
    .run(phase,cycle,message,expectedAt,at,jobId,prior.version,prior.cycle,prior.phase)
  if (updated.changes!==1) fail('mode_conflict')
  return {version:prior.version+1,cycle,phase,...(jobId && {jobId})}
}

export function endAttempt(db,state,at,outcome,reason) {
  const row=db.prepare(`UPDATE admin_service_attempts SET outcome=?,reason=?,ended_at=?
    WHERE cycle=? AND job_id=? AND ended_at IS NULL`).run(outcome,reason,at,state.cycle,state.jobId)
  if (row.changes!==1) fail('mode_conflict')
}
