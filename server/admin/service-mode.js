import { active } from '../persistence/recovery.js'
import { fail } from './errors.js'
import { transaction } from './store.js'
import { siteAudit } from './site-audit.js'
import { initialMode, installMode, validMessage, endAttempt, writeMode } from './service-mode-store.js'

const unavailable={phase:'maintenance',version:0,message:'服务状态暂时无法核实，请稍后重试',expectedAt:null}
const problems={
  interrupted:'上次确认已中断，请重新核对并确认',
  forbidden:'确认人的权限或会话已失效，请重新确认',
  mode_busy:'清桌状态已变化，请检查房间后重新确认',
  unavailable:'正式切换未能提交，请检查存储和审计后重新确认',
  missing:'维护前副本丢失，请检查存储后重新确认',
  replaced:'副本身份或指纹校验失败，请重新确认',
  integrity:'副本完整性校验失败，请排查存储',
  foreign_key:'副本外键校验失败，请检查数据库',
  schema:'备份结构检查失败，请核对数据库版本',
  space:'备份空间不足，释放空间后请重新确认',
  timeout:'备份超时，请检查存储后重新确认',
}

function prompt({message,expectedAt},at) {
  if (!validMessage(message)) fail('mode_message')
  if (!/^[1-9]\d{0,14}$/.test(expectedAt) || Number(expectedAt)<=at) fail('mode_time')
  return {message:message.trim(),expectedAt:Number(expectedAt)}
}

function currentAttempt(state) {
  return state.phase==='preparing' && !!state.jobId && !state.outcome
}

// A backup can be valid in its own right, yet ineligible to advance this
// cycle. Preserve both results, including in copies restored offline.
export function interruptConfirmation(db,state,at,reason='interrupted') {
  endAttempt(db,state,at,'failed',reason)
  writeMode(db,state,{},at)
  siteAudit(db,at,{action:'mode_enter',cycle:state.cycle,jobId:state.jobId,
    fromPhase:'preparing',toPhase:'preparing',reason,result:'failure'})
}

export function createServiceMode({db,now=Date.now}) {
  let rooms,database=()=>null,changed=()=>{},closed=false
  let read=()=>initialMode
  if (db) {
    read=()=>fail('unavailable')
    try {
      read=installMode(db)
      read()
    } catch { console.error('无法核实维护状态，已停止游戏准入，请检查数据库和备份') }
  }
  function publicState() {
    try {
      const {phase,version,message,expectedAt}=read()
      return {phase,version,message,expectedAt}
    } catch { return {...unavailable} }
  }

  function counts() {
    let queued=0,playing=0,waiting=0
    for (const queue of rooms.queues) queued+=queue.waiting.size
    for (const room of rooms.rooms.values()) {
      if (active(room)) playing++
      else waiting++
    }
    return {queued,playing,waiting}
  }

  function obstruction({queued,playing,waiting}=counts()) {
    if (rooms.failed || rooms.recovering) return 'recovering'
    if (queued || playing || waiting) return 'rooms'
    // Never infer a committed final settlement from an empty in-memory map.
    if (!rooms.store || db.prepare(`SELECT 1 FROM game_rooms UNION ALL SELECT 1 FROM game_snapshots
      UNION ALL SELECT 1 FROM game_series UNION ALL SELECT 1 FROM game_seats LIMIT 1`).get()) return 'storage'
    return null
  }

  function backup(state) {
    if (!state.jobId) return null
    const job=db.prepare(`SELECT j.id AS jobId,COALESCE(j.started_at,j.created_at) AS startedAt,
      j.status,j.verified,j.file,j.reason,CASE WHEN a.outcome='failed' THEN a.reason END AS failure
      FROM admin_service_attempts a
      JOIN admin_db_jobs j ON j.id=a.job_id WHERE a.cycle=? AND a.job_id=?`).get(state.cycle,state.jobId)
    if (!job) fail('unavailable')
    const {failure,verified,...details}=job
    if (database()?.recovering() && details.file==='available') details.file='unverified'
    return {...details,verified:verified===null?null:!!verified,
      error:failure ? problems[failure] ?? '维护前备份失败，请检查任务记录后重新确认' : null}
  }

  function list({user}) {
    const state=read()
    const summary=counts()
    const data={now:now(),...publicState(),...summary}
    if (user.role!=='super') return data
    const preset=rooms.runtime?.read()
    if (state.phase==='open' && preset?.available) {
      const minutes=preset.maintenanceMinutes
      data.defaults={message:preset.maintenanceMessage,
        expectedAt:minutes===null?null:(Math.ceil(data.now/60000)+minutes)*60000}
    }
    const blocked=obstruction(summary)
    const jobs=database()
    const blocker=blocked || (currentAttempt(state)?'mode_job':!jobs?'unavailable':jobs.blocker())
    return {...data,cycle:state.cycle,clear:!blocked,blocker,attempt:backup(state)}
  }

  // Nothing outside this process holds permission to auto-enter. A previous
  // running job is reconciled by the normal backup worker, then invalidated.
  function failed(jobId,reason) {
    if (closed) return
    function record(audit) {
      transaction(db,()=>{
        const state=read()
        if (!currentAttempt(state) || state.jobId!==jobId) return
        if (audit) interruptConfirmation(db,state,now(),reason)
        else {
          endAttempt(db,state,now(),'failed','unavailable')
          writeMode(db,state,{},now())
        }
      })
    }
    try { record(true) }
    catch {
      // Even a broken site audit table must not keep a live authorization.
      // The failed attempt remains visible, and the phase cannot advance.
      try { record(false) }
      catch { console.error('维护前确认已失效，请检查数据库后重启核对') }
    }
  }

  function finish(jobId,ctx,proof) {
    if (closed) return
    try {
      const entered=transaction(db,()=>{
        const state=read()
        if (!currentAttempt(state) || state.jobId!==jobId) return
        const job=db.prepare('SELECT reason,status FROM admin_db_jobs WHERE id=?').get(jobId)
        if (!job || job.status!=='success') return interruptConfirmation(db,state,now(),job?.reason || 'interrupted')
        if (state.actor!==ctx.user.uid || !ctx.authorized()) fail('forbidden')
        if (obstruction()) fail('mode_busy')
        const invalid=database().verifyCopy(proof,jobId,ctx.user.uid)
        if (invalid) {
          if (invalid!=='interrupted') db.prepare("UPDATE admin_db_jobs SET file=? WHERE id=?")
            .run(invalid==='missing'?'missing':'unverified',jobId)
          return interruptConfirmation(db,state,now(),invalid)
        }
        const at=now()
        endAttempt(db,state,at,'entered','ok')
        db.prepare('UPDATE admin_service_cycles SET entered_at=? WHERE cycle=?').run(at,state.cycle)
        writeMode(db,state,{phase:'maintenance'},at)
        siteAudit(db,at,{action:'mode_enter',cycle:state.cycle,jobId,
          fromPhase:'preparing',toPhase:'maintenance'})
        return true
      })
      if (entered) changed()
    } catch (error) { failed(jobId,error.reason ?? 'unavailable') }
  }

  function change(action,ctx) {
    return ctx.mutate({},()=>{
      const state=read()
      if (String(state.version)!==ctx.body.version) fail('mode_conflict')
      const {phase,jobId}=state
      const at=now(),actor=ctx.user.uid
      let fields,start
      if (action==='prepare') {
        if (phase!=='open') fail('mode_conflict')
        if (!rooms.store || rooms.failed || rooms.recovering) fail('mode_busy')
        fields={...prompt(ctx.body,at),phase:'preparing',cycle:state.cycle+1}
        db.prepare('INSERT INTO admin_service_cycles(cycle,actor,created_at) VALUES(?,?,?)')
          .run(fields.cycle,actor,at)
        for (const room of rooms.rooms.values()) {
          if (!active(room)) rooms.store.removeWaitingInTransaction(room)
        }
      } else if (action==='update') {
        if (phase==='open') fail('mode_conflict')
        fields=prompt(ctx.body,at)
      } else if (action==='confirm') {
        if (phase!=='preparing') fail('mode_conflict')
        if (currentAttempt(state)) fail('mode_job')
        if (obstruction()) fail('mode_busy')
        const jobs=database()
        if (!jobs) fail('unavailable')
        const authorized=()=>{
          const current=read()
          return !closed && currentAttempt(current) && current.actor===actor && current.jobId===fields.jobId &&
            current.cycle===state.cycle && ctx.authorized() && !obstruction()
        }
        const accepted=jobs.acceptBackup({user:ctx.user,authorized},proof=>finish(fields.jobId,ctx,proof))
        fields={jobId:accepted.result.jobId}
        start=accepted.after
        db.prepare('INSERT INTO admin_service_attempts(job_id,cycle,actor,created_at) VALUES(?,?,?,?)')
          .run(fields.jobId,state.cycle,actor,at)
      } else {
        if (phase!==(action==='cancel'?'preparing':'maintenance')) fail('mode_conflict')
        if (action==='reopen' && (obstruction() || !database() || database().blocker())) fail('mode_busy')
        if (currentAttempt(state)) endAttempt(db,state,at,'cancelled','requested')
        db.prepare('UPDATE admin_service_cycles SET ended_at=?,ended_by=? WHERE cycle=?').run(at,actor,state.cycle)
        fields={phase:'open',message:'',expectedAt:null,jobId:null}
      }
      const result=writeMode(db,state,fields,at)
      return {result,site:{cycle:result.cycle,jobId:result.jobId ?? jobId,fromPhase:phase,toPhase:result.phase},
        after() {
          if (action==='prepare') rooms.drainForMaintenance()
          if (action==='cancel') rooms.friends?.sync([...rooms.friends.presence.devices.keys()])
          if (start) start()
          else changed()
        }}
    })
  }

  return {
    list,publicState,
    healthy() { try { read(); return true } catch { return false } },
    prepare:ctx=>change('prepare',ctx),update:ctx=>change('update',ctx),confirm:ctx=>change('confirm',ctx),
    cancel:ctx=>change('cancel',ctx),reopen:ctx=>change('reopen',ctx),
    bind(options) {
      rooms=options.rooms
      database=options.database ?? database
      changed=options.changed ?? changed
      if (!this.healthy()) return
      const state=read()
      if (currentAttempt(state)) database()?.ready.then(()=>failed(state.jobId,'interrupted'))
    },
    close() { closed=true },
  }
}
