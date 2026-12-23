import { audit, jobActions } from './store.js'

// Separate from the core schema: unavailable maintenance tables must not disable
// admin login or existing account protections.
export function initJobAudit(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_job_audit (
    audit_id INTEGER PRIMARY KEY REFERENCES admin_audit(id),
    action TEXT NOT NULL, job_id TEXT NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('accepted','completed')),
    UNIQUE(action,job_id,phase)
  ) STRICT`)
  db.prepare('SELECT audit_id,action,job_id,phase FROM admin_job_audit LIMIT 0')
}

// The owner of the job holds the write transaction. A recovery pass may
// observe a previously committed terminal event, but must never emit it twice.
export function jobAudit(db,at,{jobId,action,phase,actor=null,target=null,result='success',reason='ok'}) {
  if (!jobActions.includes(action) || !['accepted','completed'].includes(phase) ||
      !/^[a-zA-Z0-9_:-]{1,100}$/.test(String(jobId ?? ''))) throw Error('无效的维护任务')
  const key=String(jobId)
  const prior=db.prepare(`SELECT a.id,a.actor,a.target,a.result,a.reason FROM admin_job_audit j
    JOIN admin_audit a ON a.id=j.audit_id WHERE j.action=? AND j.job_id=? AND j.phase=?`).get(action,key,phase)
  if (prior) {
    if (prior.actor!==actor || prior.target!==target || prior.result!==result || prior.reason!==reason)
      throw Error('维护任务记录冲突')
    return prior.id
  }
  const id=audit(db,at,{action,actor,target,result,reason,system:actor===null})
  db.prepare('INSERT INTO admin_job_audit(audit_id,action,job_id,phase) VALUES(?,?,?,?)')
    .run(id,action,key,phase)
  return id
}
