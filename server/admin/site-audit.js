import { audit } from './store.js'

// All callers write the business change and this association in the same transaction.
export function siteAudit(db,at,{action,actor=null,reason='ok',result='success',
  noticeId=null,edition=null,cycle=null,jobId=null,fromPhase=null,toPhase=null}) {
  const id=audit(db,at,{action,actor,reason,result,system:actor===null})
  db.prepare(`INSERT INTO admin_site_audit
    (audit_id,notice_id,edition,cycle,job_id,from_phase,to_phase) VALUES(?,?,?,?,?,?,?)`)
    .run(id,noticeId,edition,cycle,jobId,fromPhase,toPhase)
  return id
}
