import { mailbox, maskedAddress } from '../account/mail.js'
import { fail } from './errors.js'
import { jobAudit } from './job-audit.js'
import { mailStore, outcome } from './mail-store.js'
import { random, transaction } from './store.js'

const actions = {check:'mail_check',test:'mail_test',alert:'backup_alert'}
const minute = 60000
const hour = 60*minute

export function createMail({db,accounts,now=Date.now,config,initialized=()=>true}) {
  const mail = config?.mail
  const store = mailStore(db,now)
  const unresolved = new Map()
  let closed = false
  const current = db.prepare(`SELECT email FROM accounts JOIN admin_roles USING(uid)
    WHERE uid=? AND role='super'`)

  // Count accepted operations, including failures, against sliding windows
  // spanning process restarts. A new address never resets the sender's quota.
  const recent = db.prepare(`SELECT at FROM admin_mail_events WHERE purpose=? AND actor=? AND at>?
    ORDER BY at DESC LIMIT ?`)
  const site = db.prepare(`SELECT at FROM admin_mail_events WHERE purpose='test' AND at>?
    ORDER BY at DESC LIMIT 10`)
  function limits(uid) {
    const at = now()
    const check = recent.all('check',uid,at-minute,3)
    const test = recent.all('test',uid,at-hour,5)
    const all = site.all(at-hour)
    const wait = (item,ms)=>item ? Math.max(0,Math.ceil((item.at+ms-at)/1000)) : 0
    return {check:wait(check[2],minute),test:Math.max(wait(test[0],minute),wait(test[4],hour),wait(all[9],hour))}
  }

  function list({query,user}) {
    const days = query.get('days') ?? '1'
    if (!['1','7','30'].includes(days)) fail('invalid')
    const uid = user.uid
    return {config:mail?.config ?? null,self:maskedAddress(current.get(uid).email),
      latest:store.latest(uid),limits:limits(uid),...store.summary(+days)}
  }

  function record(event,result,end) {
    transaction(db,()=>{
      store.finish(event,result,end)
      jobAudit(db,end??now(),{action:actions[event.purpose],jobId:event.id,phase:'completed',
        actor:event.actor??null,target:event.recipient??null,
        result:result.reason ? 'failure':'success',reason:result.reason??'ok'})
    })
  }

  // Never re-enter the SMTP call on a storage failure. Retry only the
  // sanitized terminal write, or reconcile conservatively on restart.
  function complete(event,result,end=now()) {
    if (closed) return
    try {
      record(event,result,end)
      unresolved.delete(event.id)
    } catch {
      if (!unresolved.has(event.id)) console.error('邮件任务结果暂未登记，等待核对')
      unresolved.set(event.id,{event,result,end})
    }
  }
  const pending = db.prepare(`SELECT id,purpose,at,actor,recipient,status FROM admin_mail_events
    WHERE status IN ('queued','running') AND purpose IN ('check','test','alert')`).all()
  for (const event of pending) {
    const status = event.purpose==='check' || event.status==='queued' ? 'interrupted' : 'unknown'
    record(event,{status,reason:status},null)
  }

  async function dispatch(event,authorized,custom,backup) {
    if (closed) return
    const {id,actor,purpose,mode,recipient} = event
    let email
    try {
      if (!initialized() || authorized && !authorized()) return complete(event,outcome(purpose,false,{reason:'revoked'}))
      const account = current.get(actor??recipient)
      if (!account) return complete(event,outcome(purpose,false,{reason:'revoked'}))
      if (purpose!=='check') email = custom ?? account.email
      if (!mail || purpose!=='check' && !mailbox(email)) return complete(event,outcome(purpose,false,{reason:'unavailable'}))
      const claimed = db.prepare(`UPDATE admin_mail_events SET status='running',target=?
        WHERE id=? AND status='queued'`).run(email ? maskedAddress(email) : null,id)
      if (!claimed.changes) return
    } catch {
      return complete(event,outcome(purpose,false,{reason:'unavailable'}))
    }
    try {
      const result = purpose==='check' ? await mail.check(mode) :
        purpose==='test' ? await mail.test(email) : await mail.alert(email,backup)
      complete(event,outcome(purpose,true,result))
    } catch (error) {
      complete(event,outcome(purpose,false,error))
    }
  }

  function enqueue({user,mutate,authorized},purpose,mode,custom) {
    if (!mail || closed || unresolved.size) fail('unavailable')
    const actor = user.uid, id = random(12)
    return mutate({jobId:id},()=>{
      if (purpose==='check' && db.prepare(`SELECT 1 FROM admin_mail_events
        WHERE purpose='check' AND status IN ('queued','running') LIMIT 1`).get()) fail('mail_busy')
      const seconds = limits(actor)[purpose]
      if (seconds) fail('rate_limit',429,seconds)
      const event = {id,actor,purpose,mode,at:now()}
      if (purpose==='test') event.target = maskedAddress(custom ?? current.get(actor).email)
      store.add(event)
      return {result:{jobId:id,status:'queued'},after:()=>setImmediate(dispatch,event,authorized,custom)}
    })
  }

  function check(ctx) {
    const {mode} = ctx.body
    if (!['normal','fresh'].includes(mode) || mode==='fresh' && mail && mail.config.mode!=='auto') fail('invalid')
    return enqueue(ctx,'check',mode)
  }
  function test(ctx) {
    const {target,email} = ctx.body
    if (target==='self' ? email!=='' : target!=='custom' || !mailbox(email)) fail('invalid')
    return enqueue(ctx,'test',target,target==='custom' ? email : undefined)
  }
  function confirm({body,user,mutate}) {
    const id = body.eventId
    if (!/^[a-f0-9]{24}$/.test(id)) fail('invalid')
    if (closed || unresolved.size) fail('unavailable')
    return mutate({jobId:id},()=>{
      const row = db.prepare("SELECT actor FROM admin_mail_events WHERE id=? AND purpose='test'").get(id)
      if (!row) fail('missing')
      if (row.actor!==user.uid) fail('forbidden')
      const changed = db.prepare(`UPDATE admin_mail_events SET confirmedAt=?,confirmedBy=?
        WHERE id=? AND status='accepted' AND confirmedAt IS NULL`).run(now(),user.uid,id)
      if (!changed.changes) fail('mail_confirmed')
      return {result:{jobId:id,status:'accepted'}}
    })
  }

  // All recipients and their acceptance audits commit together. The caller
  // may retry registration after disk failure, never the delivery itself.
  async function alert({jobId,at,reason}) {
    if (closed || !initialized()) fail('unavailable')
    const jobs = transaction(db,()=>{
      if (db.prepare('SELECT 1 FROM admin_mail_events WHERE jobId=? LIMIT 1').get(jobId)) return []
      const users = db.prepare("SELECT uid FROM admin_roles JOIN accounts USING(uid) WHERE role='super'").all()
      if (!users.length) fail('unavailable')
      return users.map(({uid})=>{
        const event = {id:random(12),purpose:'alert',at:now(),jobId,recipient:uid}
        store.add(event)
        jobAudit(db,event.at,{action:'backup_alert',jobId:event.id,target:uid,phase:'accepted'})
        return event
      })
    })
    for (const event of jobs) setImmediate(dispatch,event,null,null,{jobId,at,reason})
  }
  function delivery(jobId) {
    const result = {total:0,accepted:0,failed:0,unknown:0,pending:0}
    for (const {status,count} of db.prepare(`SELECT status,COUNT(*) count FROM admin_mail_events
      WHERE jobId=? AND purpose='alert' GROUP BY status`).all(jobId)) {
      result.total+=count
      if (['queued','running'].includes(status)) result.pending+=count
      else if (status==='interrupted') result.failed+=count
      else result[status]+=count
    }
    return result
  }

  function sample() {
    for (const {event,result,end} of unresolved.values()) complete(event,result,end)
    store.sample()
  }
  accounts.auth.setMailObserver?.(store.observer)
  const timer = setInterval(sample,minute).unref()
  function close() {
    if (closed) return
    clearInterval(timer)
    accounts.auth.setMailObserver?.(null)
    sample()
    closed=true
  }
  return {list,events:store.events,check,test,confirm,alert,delivery,close}
}
