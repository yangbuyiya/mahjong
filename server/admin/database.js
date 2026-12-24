import { Worker } from 'node:worker_threads'
import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setImmediate as defer } from 'node:timers/promises'
import { dateOf, dayOf } from './metrics-store.js'
import { jobAudit } from './job-audit.js'
import { random, transaction } from './store.js'
import { fail } from './errors.js'
import { available, changePolicy, history, installDatabase, live, nextRun, policy } from './database-store.js'

const emptySample={at:null,mainBytes:null,walBytes:null,backupBytes:null,freeBytes:null,tables:[],
  checkError:null,backupError:null}
const failed=['interrupted','failed']

// Work on the actual database_list entry, never a path supplied by an HTTP
// request. Only the owner thread writes task metadata or accepts a job.
export function createDatabase({db,now=Date.now,mail,initialized=()=>true,
  allowBackup=typeof process.getBuiltinModule('node:sqlite')?.backup==='function',
  timeoutMs=5*60000,reserve=64*1024*1024}) {
  installDatabase(db)
  const {file}=db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get()
  const {identity}=db.prepare('SELECT identity FROM admin_state WHERE id=1').get()
  const get=db.prepare('SELECT * FROM admin_db_jobs WHERE id=?')
  const active=db.prepare('SELECT * FROM admin_db_jobs WHERE '+live)
  const attempt=db.prepare("SELECT 1 FROM sqlite_master WHERE name='admin_service_attempts'").get()
    && db.prepare('SELECT 1 FROM admin_service_attempts WHERE job_id=?')
  const last=db.prepare(`SELECT * FROM admin_db_jobs WHERE ${available} ORDER BY seq DESC LIMIT 1`)
  const checking=db.prepare("SELECT * FROM admin_db_jobs WHERE type='check' ORDER BY seq DESC LIMIT 1")
  const resolved=db.prepare(`SELECT * FROM admin_db_jobs WHERE type='backup'
    AND status IN ('success','interrupted','failed') ORDER BY seq DESC LIMIT 1`)
  const awaiting=db.prepare("SELECT job_id AS jobId,at,reason FROM admin_db_alerts WHERE registered=0 ORDER BY at LIMIT 50")
  const register=db.prepare(`INSERT INTO admin_db_alerts(job_id,at,reason)
    SELECT j.id,j.ended_at,j.reason FROM admin_db_jobs j
    LEFT JOIN admin_db_alerts a ON j.id=a.job_id
    WHERE j.type='backup' AND j.status IN ('failed','interrupted') AND a.job_id IS NULL LIMIT 50`)
  let closed=false, recovering=true, running=false, sampled, sample={...emptySample}, refreshed=0
  let pending, warning, notifying=false, needsRegistration=true
  const workers=new Set()

  function delivery(id) {
    try { return mail?.delivery(id) ?? null } catch { return null }
  }
  function project(r) {
    if (!r) return null
    const {id,type,actor,day,created_at:createdAt,started_at:startedAt,ended_at:endedAt,
      status,reason,bytes,verified,removed}=r
    const source=actor===null?'auto':type==='backup' && attempt?.get(id)?'maintenance':'manual'
    return {id,type,actor,source,day:day===null?null:dateOf(day),
      createdAt,startedAt,endedAt,durationMs:startedAt===null || endedAt===null ? null : Math.max(0,endedAt-startedAt),
      status,reason,bytes,verified:verified===null?null:!!verified,removed,
      file:recovering && r.file==='available'?'unverified':r.file,
      delivery:type==='backup' && failed.includes(status) ? delivery(id) : null}
  }
  const latest=()=>recovering ? null : project(last.get())
  function alert() {
    try {
      const r=resolved.get()
      const current=warning ?? (r && failed.includes(r.status) ? {jobId:r.id,at:r.ended_at,reason:r.reason} : null)
      return current ? {...current,lastBackup:latest(),delivery:delivery(current.jobId)} : null
    } catch { return warning ? {...warning,lastBackup:null,delivery:null} : null }
  }
  function list() {
    const at=now()
    return {now:at,sample,policy:policy(db,at),active:project(active.get()),lastCheck:project(checking.get()),
      lastBackup:latest(),alert:alert(),recovering:recovering || sample.at===null && !sample.checkError}
  }

  function checkpoint(id,phase,data) {
    if (phase==='stage') {
      const {changes}=db.prepare("UPDATE admin_db_jobs SET stage=?,identity=? WHERE id=? AND status='running' AND stage IS NULL")
        .run(data.stage,data.identity,id)
      if (changes!==1) throw Error()
    } else if (phase==='verified') {
      const {changes}=db.prepare(`UPDATE admin_db_jobs SET fingerprint=?,bytes=?,modified=?,verified=1,file='unverified'
        WHERE id=? AND status='running' AND stage IS NOT NULL`).run(data.fingerprint,data.bytes,data.modified,id)
      if (changes!==1) throw Error()
    } else if (phase==='cleaned') {
      transaction(db,()=>{
        db.prepare(`UPDATE admin_db_jobs SET file=? WHERE id=? AND ${available} AND day IS NOT NULL`).run(data.file,data.id)
        if (data.file==='removed') db.prepare('UPDATE admin_db_jobs SET removed=removed+1 WHERE id=?').run(id)
      })
    } else throw Error()
  }
  function execute(kind,row) {
    if (closed) return Promise.resolve({reason:'interrupted'})
    return new Promise(resolve=>{
      const workerData={kind,row,file,identity,allowBackup,reserve}
      const w=new Worker(new URL('./database-worker.js',import.meta.url),{workerData})
      workers.add(w)
      let outcome
      const timer=setTimeout(()=>{
        outcome={reason:'timeout'}
        void w.terminate()
      },timeoutMs).unref()
      w.on('message',({phase,data})=>{
        if (outcome || closed) return
        if (!phase) { outcome=data; return }
        try { checkpoint(row.id,phase,data); w.postMessage(true) }
        catch { w.postMessage(false) }
      })
      w.on('error',()=>{ outcome ??= {reason:'io'} })
      w.on('exit',()=>{
        clearTimeout(timer)
        workers.delete(w)
        resolve(outcome ?? {reason:'interrupted'})
      })
    })
  }
  function refresh() {
    if (sampled) return sampled
    const at=now()
    sampled=execute('sample').then(({reason,changes,...data})=>{
      if (closed) return
      if (reason) sample={...sample,checkError:reason,backupError:reason}
      else {
        if (changes.length) transaction(db,()=>{
          const update=db.prepare(`UPDATE admin_db_jobs SET file=? WHERE id=? AND ${available}`)
          for (const item of changes) update.run(item.file,item.id)
        })
        sample={...data,at}
      }
      refreshed=at
    }).catch(()=>{
      sample={...sample,checkError:'unavailable',backupError:'unavailable'}
    }).finally(()=>{ sampled=null })
    return sampled
  }
  async function notify() {
    if (closed || notifying) return
    notifying=true
    try {
      // Alert registration is independent of the final backup transaction.
      // A failed INSERT must not roll back the job or its completion audit.
      if (needsRegistration) needsRegistration=register.run().changes===50
      if (!mail?.alert) return
      for (const data of awaiting.all()) {
        if (closed || !initialized()) return
        try {
          // The mail service deduplicates per administrator. A failed
          // registration is retried, an ambiguous SMTP submission is not.
          await mail.alert(data)
          if (!closed) db.prepare('UPDATE admin_db_alerts SET registered=1 WHERE job_id=?').run(data.jobId)
        } catch { /* Keep registration pending independently of the backup result. */ }
      }
    } catch { /* Storage may be temporarily unavailable. */ }
    finally { notifying=false }
  }
  function insert(id,type,actor,day=null,parent=null) {
    const at=now()
    db.prepare(`INSERT INTO admin_db_jobs(id,type,actor,day,parent,created_at,status,removed)
      VALUES(?,?,?,?,?,?,'pending',?)`).run(id,type,actor,day,parent,at,type==='cleanup'?0:null)
    if (actor===null) jobAudit(db,at,{action:'db_'+type,phase:'accepted',jobId:id})
    return id
  }
  function complete(row,reason) {
    const {id,type,actor}=row
    const status=reason==='ok' ? 'success' : reason==='forbidden' ? 'cancelled'
      : reason==='interrupted' ? 'interrupted' : 'failed'
    const success=status==='success'
    const verify=type==='cleanup'?null : success?1 : ['integrity','foreign_key','schema','replaced'].includes(reason)?0:null
    const at=now()
    const fileState=type!=='backup'?null : success?'available' : reason==='missing'?'missing':row.file
    transaction(db,()=>{
      if (!db.prepare(`UPDATE admin_db_jobs SET ended_at=?,status=?,reason=?,file=?,verified=?
        WHERE id=? AND ${live}`).run(at,status,reason,fileState,verify,id).changes) return
      jobAudit(db,at,{action:'db_'+type,jobId:id,phase:'completed',actor,reason,
        result:success?'success':status==='cancelled'?'denied':'failure'})
    })
    warning=pending=null
    if (type==='backup' && failed.includes(status)) {
      needsRegistration=true
      void notify()
    }
  }
  function cleanupFor(row) {
    const today=dayOf(now())
    const plan=db.prepare('SELECT enabled,retention FROM admin_backup_policy WHERE id=1').get()
    if (!plan.enabled || !db.prepare(`SELECT 1 FROM admin_db_jobs WHERE ${available} AND day<? AND seq<? LIMIT 1`)
      .get(today-plan.retention+1,row.seq)) return
    return transaction(db,()=>insert(random(16),'cleanup',null,today,row.id))
  }
  async function run(id,authorized) {
    const row=get.get(id)
    let reason='interrupted',copy
    if (row.status==='pending' && authorized) {
      if (!authorized()) reason='forbidden'
      else {
        db.prepare("UPDATE admin_db_jobs SET status='running',started_at=? WHERE id=?").run(now(),id)
        const result=await execute(row.type,get.get(id))
        reason=result.reason
        copy=result.copy
      }
    }
    if (closed) return
    const final=get.get(id)
    // A recovered publication counts in backup history, but must never
    // automatically authorize a maintenance transition after interruption.
    if (row.type==='backup' && reason!=='ok' && (final.stage || !authorized)) {
      // A timeout or process exit may have happened after the atomic link.
      const recovered=await execute('recover',final)
      if (closed) return
      if (recovered.reason==='ok') reason='ok'
      else if (!authorized && final.fingerprint && recovered.reason!=='missing') reason=recovered.reason
    }
    pending={id,reason}
    complete(final,reason)
    if (row.type==='backup' && reason==='ok' && row.day!==null) {
      const cleanup=cleanupFor(row)
      if (cleanup) await run(cleanup,()=>true)
    }
    if (!closed) void refresh()
    return copy
  }
  async function reconcile() {
    const rows=db.prepare(`SELECT * FROM admin_db_jobs WHERE type='backup' AND status='success'
      AND file IN ('available','unverified','missing') ORDER BY seq DESC`).all()
    for (const row of rows) {
      const {reason}=await execute('recover',row)
      if (closed) return
      const status=reason==='ok'?'available':reason==='missing'?'missing':'unverified'
      if (row.file!==status) db.prepare('UPDATE admin_db_jobs SET file=? WHERE id=?').run(status,row.id)
    }
    if (active.get()) await run(active.get().id)
    recovering=false
  }
  function due(at) {
    const {nextAt}=nextRun(db,at)
    return nextAt!==null && nextAt<=at
  }
  async function tick(id,authorized,finished) {
    if (closed || running) return
    running=true
    try {
      if (!initialized()) return
      if (pending) {
        const {id,reason}=pending
        if (reason==='ok' && get.get(id).type==='backup') await run(id)
        else complete(get.get(id),reason)
      }
      if (recovering) await reconcile()
      if (closed) return
      void notify()
      if (id) {
        await defer()
        if (!closed) {
          const proof=await run(id,authorized)
          if (!closed && finished) {
            const report=finished
            finished=null
            report(proof)
          }
        }
      } else if (active.get()) await run(active.get().id)
      if (closed) return
      if (due(now())) {
        const auto=transaction(db,()=>{
          const at=now()
          if (due(at)) return insert(random(16),'backup',null,dayOf(at))
        })
        if (auto) await run(auto,()=>true)
      }
      if (!closed && (sample.at===null || now()-refreshed>=60000 || now()<refreshed)) await refresh()
    } catch {
      if (closed) return
      // If the final transaction fails (notably SQLITE_FULL), retain the
      // unresolved job and a visible warning until storage has recovered.
      try {
        const r=active.get()
        if (r?.type==='backup') warning={jobId:r.id,at:now(),reason:pending?.reason==='ok'?'unavailable':pending?.reason ?? 'unavailable'}
      } catch { /* Do not make gameplay depend on this optional service. */ }
      console.error('数据库维护结果暂未核实，将在存储恢复后重查')
    } finally {
      running=false
      if (!closed) finished?.()
    }
  }
  function blocker(type='backup') {
    if (closed || !initialized() || !file || type==='backup' && !allowBackup) return 'unavailable'
    if (recovering) return 'recovering'
    return running || active.get() || due(now()) ? 'db_busy' : null
  }
  // Both entry points run in their caller's request/audit transaction.
  // The worker is launched only from the caller's post-commit hook.
  function accept(type,ctx,finished) {
    const reason=blocker(type)
    if (reason) fail(reason==='unavailable'?reason:'db_busy')
    const jobId=insert(random(16),type,ctx.user.uid)
    if (finished) jobAudit(db,now(),{jobId,action:'db_backup',phase:'accepted',actor:ctx.user.uid})
    return {result:{jobId,status:'pending'},after:()=>void tick(jobId,ctx.authorized,finished)}
  }
  function manual(type,ctx) {
    return ctx.mutate({},()=>accept(type,ctx))
  }
  // The worker checked the independent copy and fingerprint, then verified
  // the published inode and digest. Recheck that exact file at commit time.
  function verifyCopy(proof,jobId,actor) {
    if (closed || recovering || !proof || proof.id!==jobId) return 'interrupted'
    const row=get.get(jobId)
    if (!row || row.status!=='success' || row.verified!==1 || row.file!=='available' ||
        row.type!=='backup' || row.actor!==actor || row.day!==null || !row.fingerprint ||
        !['identity','bytes','modified','fingerprint'].every(k=>row[k]===proof[k])) return 'replaced'
    const path=join(dirname(file),'backups',jobId+'.sqlite')
    try {
      const s=lstatSync(path,{bigint:true})
      const same=s.isFile() && s.nlink===1n && s.dev+':'+s.ino===row.identity &&
        String(s.mtimeNs)===row.modified && Number(s.size)===row.bytes &&
        !['-wal','-shm','-journal'].some(suffix=>lstatSync(path+suffix,{throwIfNoEntry:false}))
      return same ? null : 'replaced'
    } catch (error) { return error.code==='ENOENT'?'missing':'replaced' }
  }
  const timer=setInterval(()=>void tick(),5000).unref()
  const ready=tick()
  return {
    ready,tick,refresh,list,alert,jobs:({query})=>history(db,query,project),
    blocker,verifyCopy,acceptBackup:(ctx,finished)=>accept('backup',ctx,finished),
    recovering:()=>recovering,
    backup:ctx=>manual('backup',ctx),check:ctx=>manual('check',ctx),
    schedule(ctx) {
      if (closed || !initialized() || ctx.body.enabled==='1' && (!file || !allowBackup)) fail('unavailable')
      return changePolicy(db,now(),ctx)
    },
    close() {
      closed=true
      clearInterval(timer)
      return Promise.all([...workers].map(w=>w.terminate()))
    },
  }
}
