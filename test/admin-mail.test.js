import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { createChallenges } from '../server/account/challenges.js'
import { readJson } from '../server/account/requests.js'
import { initialize, random } from '../server/admin/store.js'
import { initJobAudit } from '../server/admin/job-audit.js'
import { maintenance, operationContext } from '../server/admin/operations.js'
import { createMail } from '../server/admin/mail.js'

const day=86400000
const start=Date.parse('2026-12-01T00:00:00+08:00')
const self={target:'self',email:''}
const custom={target:'custom',email:'outside+alias@example.test'}
const normal={mode:'normal'}

function setup(t) {
  const db=new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE accounts(uid INTEGER PRIMARY KEY,email TEXT,name TEXT);
    INSERT INTO accounts VALUES(1,'first@example.test','A'),(2,'second@example.test','B'),
      (3,'third@example.test','C'),(4,'fourth@example.test','D');`)
  initialize(db,true)
  initJobAudit(db)
  db.exec(`UPDATE admin_state SET initialized=1;
    INSERT INTO admin_roles VALUES(1,'super',1),(2,'super',1),(3,'super',1),(4,'admin',1)`)
  let at=start,active=true,service,challenges
  const now=()=>at
  const sent=[],codes=[]
  const config={mail:{
    config:{mode:'auto',host:'smtp.example.test',port:465,tls:'TLS',from:'a***@example.test'},
    async test(email) {sent.push(email);return {source:'doh'}},
    async alert(email) {sent.push(email);return {source:'system'}},
    async check(mode) {sent.push(mode);return {source:'fallback'}}
  }}
  config.sendCode=async mail=>{codes.push(mail);return {source:'system'}}
  function restart(delay=0) {
    service?.close()
    at+=delay
    challenges=createChallenges(now,mail=>config.sendCode(mail))
    service=createMail({db,accounts:{auth:{setMailObserver:challenges.observe}},now,config})
  }
  restart()
  t.after(()=>{service.close();db.close()})
  const call=(method,input,uid=1,requestId=random(12))=>{
    const user={uid,role:'super'}
    const route=new Map(maintenance).get('mail/'+method)
    const access={identify:()=>active?user:null,touch(){}}
    const context=operationContext(route,{user,db,body:{...input,requestId},event:{},now,access})
    return service[method](context)
  }
  const get=(method,params,uid)=>service[method]({query:new URLSearchParams(params),user:{uid}})
  return {db,call,config,sent,codes,restart,now,advance:ms=>{at+=ms},logout:()=>{active=false},
    list:(days=1,uid=1)=>get('list',{days},uid),events:(params={},uid=1)=>get('events',params,uid),
    issue:(email,purpose='register',exists=false,peer='test-peer')=>challenges.issue(email,purpose,exists,peer),
    consume:({email,purpose,code})=>challenges.consume(email,purpose,code),
    alert:jobId=>service.alert({jobId,at,reason:'space'}),delivery:jobId=>service.delivery(jobId)}
}

test('巡检状态读取不连接，串行上限和每人三次窗口跨重启保留，禁止非自动无缓存检查',async t=>{
  const {config,call,sent,list,restart,advance}=setup(t)
  assert.deepEqual(list().latest,{normal:null,fresh:null,test:null})
  assert.equal(sent.length,0)
  config.mail.config.mode='system'
  assert.throws(()=>call('check',{mode:'fresh'}),{reason:'invalid'})
  config.mail.config.mode='auto'
  call('check',normal)
  assert.throws(()=>call('check',normal,2),{reason:'mail_busy'})
  await tick()
  assert.equal(list().latest.normal.source,'fallback')
  config.mail.check=async()=>{throw {reason:'dns',source:'private server response'}}
  call('check',{mode:'fresh'})
  await tick()
  assert.equal(list().latest.normal.status,'verified')
  assert.equal(list().latest.fresh.reason,'dns')
  assert.equal(list().latest.fresh.source,null)
  call('check',normal)
  await tick()
  restart(1000)
  assert.throws(()=>call('check',normal),{reason:'rate_limit',retryAfter:59})
  assert.equal(list().limits.check,59)
  advance(59000)
  call('check',normal)
  await tick()
  delete config.mail
  restart()
  assert.equal(list().config,null)
  for (const [key,input] of [['check',normal],['test',self]]) assert.throws(()=>call(key,input),{reason:'unavailable'})
})

test('投递前拒绝列表、显示名、附加字段和邮件头，受理、去重、本人实收和审核仅使用脱敏记录',async t=>{
  const {db,call,sent,events,list,restart,advance}=setup(t)
  for (const email of ['', '  ',custom.email+'\r\nBcc:evil@example.test','xxx <'+custom.email+'>',
    custom.email+',a@example.test',custom.email+';a@example.test']) {
    assert.throws(()=>call('test',{...custom,email}),{reason:'invalid'})
  }
  assert.throws(()=>call('test',{...self,email:custom.email}),{reason:'invalid'})
  for (const field of ['cc','bcc','headers','subject','text','attachments','host']) {
    const req=Readable.from([Buffer.from(JSON.stringify({...custom,requestId:random(),[field]:'x'}))])
    req.headers={'content-type':'application/json'}
    await assert.rejects(readJson(req,new Map(maintenance).get('mail/test').fields),{cause:400})
  }
  assert.equal(events().total,0)
  const requestId=random(12)
  const {jobId:id}=call('test',custom,1,requestId)
  assert.throws(()=>call('test',self,1,requestId),{reason:'duplicate'})
  assert.throws(()=>call('test',self),{reason:'rate_limit',retryAfter:60})
  assert.throws(()=>call('confirm',{eventId:id}),{reason:'mail_confirmed'})
  await tick()
  assert.deepEqual(sent,[custom.email])
  assert.equal(events({id}).items[0].canConfirm,true)
  assert.equal(events({id},2).items[0].canConfirm,false)
  assert.throws(()=>call('confirm',{eventId:id},2),{reason:'forbidden'})
  call('confirm',{eventId:id})
  assert.throws(()=>call('confirm',{eventId:id}),{reason:'mail_confirmed'})
  const row=list().latest.test
  assert.equal(row.status,'accepted')
  assert.equal(row.confirmedBy,1)
  assert.equal(row.confirmedAt,start)
  assert.equal(row.target,'o***@example.test')
  restart(500)
  assert.throws(()=>call('test',self),{retryAfter:60})
  advance(59500)
  call('test',self)
  await tick()
  assert.deepEqual(sent,[custom.email,'first@example.test'])
  assert.equal(list().stats.register.total,null)
  for (const table of ['admin_mail_events','admin_audit','admin_job_audit','admin_operations']) {
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM '+table).all()),/outside|first@example/)
  }
  assert.equal(db.prepare('SELECT count(*) n FROM admin_job_audit').get().n,5)
})

test('测试发信每人每小时五封，全站十封，拒收也占额度，撤权后不派发',async t=>{
  const {call,config,advance,logout,sent,events}=setup(t)
  config.mail.test=async email=>{sent.push(email);throw {reason:'rejected'}}
  for(let i=0;i<5;i++) {
    call('test',custom)
    call('test',self,2)
    await tick()
    advance(60000)
  }
  assert.equal(events({status:'failed'}).total,10)
  for (const uid of [1,3]) assert.throws(()=>call('test',self,uid),{reason:'rate_limit',retryAfter:3300})
  advance(3300000)
  const {jobId}=call('test',self,3)
  logout()
  await tick()
  assert.equal(sent.length,10)
  assert.equal(events({id:jobId}).items[0].reason,'revoked')
})

test('断线和重启不重投，受理失败不发信，完成审计失败只补账',async t=>{
  const {db,call,sent,events,config,restart,advance}=setup(t)
  db.exec(`CREATE TRIGGER fault BEFORE INSERT ON admin_job_audit BEGIN SELECT RAISE(ABORT,'offline'); END`)
  assert.throws(()=>call('test',custom))
  await tick()
  assert.equal(sent.length,0)
  assert.equal(events().total,0)
  db.exec('DROP TRIGGER fault')
  config.mail.test=async email=>{sent.push(email);throw {reason:'unknown'}}
  call('test',custom)
  await tick()
  assert.equal(events().items[0].status,'unknown')
  advance(60000)
  config.mail.test=async email=>{sent.push(email)}
  db.exec(`CREATE TRIGGER fault BEFORE INSERT ON admin_job_audit WHEN NEW.phase='completed'
    BEGIN SELECT RAISE(ABORT,'offline'); END`)
  call('test',custom)
  await tick()
  assert.equal(events().items[0].status,'running')
  db.exec('DROP TRIGGER fault')
  restart(60000)
  assert.equal(events().items[0].status,'accepted')
  let release
  config.mail.test=email=>{sent.push(email);return new Promise(resolve=>{release=resolve})}
  call('test',self)
  await tick()
  restart()
  release()
  await tick()
  assert.equal(events().items[0].status,'unknown')
  assert.equal(sent.length,3)
})

test('验证码统计只计实际发信，监测故障不会改变验证码有效性和限流',async t=>{
  const {db,issue,consume,codes,config,list,events,advance}=setup(t)
  await issue('silent@example.test','register',true)
  await issue('absent@example.test','reset',false)
  await assert.rejects(issue('silent@example.test','register',true),{cause:429})
  assert.equal(list().hits.cooldown,1)
  assert.equal(list().stats.register.total,0)
  await issue('player@example.test')
  consume(codes.at(-1))
  await issue('registered@example.test','reset',true)
  consume(codes.at(-1))
  config.sendCode=async mail=>{codes.push(mail);throw {reason:mail.purpose==='reset'?'auth':'unknown'}}
  for (const purpose of ['register','reset']) {
    await assert.rejects(issue('other@example.test',purpose,purpose==='reset'),{cause:503,message:'邮件发送失败，请稍后再试'})
    assert.throws(()=>consume(codes.at(-1)),{cause:400})
  }
  const {stats}=list()
  assert.deepEqual({...stats.register},{total:2,accepted:1,unknown:1,failed:0,pending:0,duration:0})
  assert.deepEqual({...stats.reset},{total:2,accepted:1,unknown:0,failed:1,pending:0,duration:0})
  assert.equal(events().total,4)
  assert.doesNotMatch(JSON.stringify(events()),/other@example|player@example|registered@example|test-peer/)
  db.exec(`CREATE TRIGGER fault BEFORE INSERT ON admin_mail_events BEGIN SELECT RAISE(ABORT,'offline'); END`)
  advance(1000)
  await assert.rejects(issue('lost@example.test'),{cause:503})
  assert.throws(()=>consume(codes.at(-1)),{cause:400})
  config.sendCode=async mail=>{codes.push(mail)}
  await issue('valid@example.test')
  consume(codes.at(-1))
  await assert.rejects(issue('valid@example.test'),{cause:429})
  assert.equal(codes.length,6)
  assert.equal(list().coverage.complete,false)
  assert.equal(events().total,4)
})

test('健康采集显示查询时刻，写结果中断保留最近有效时间，恢复后仅补记结果',async t=>{
  const {db,issue,consume,codes,list,advance,restart}=setup(t)
  advance(15000)
  assert.equal(list().coverage.last,start+15000)
  db.exec(`CREATE TRIGGER fault BEFORE UPDATE ON admin_mail_events BEGIN SELECT RAISE(ABORT,'offline'); END`)
  await issue('player@example.test')
  consume(codes[0])
  advance(10000)
  assert.equal(list().coverage.complete,false)
  assert.ok(list().coverage.last<start+25000)
  db.exec('DROP TRIGGER fault')
  restart()
  assert.equal(list().stats.register.accepted,1)
  assert.equal(list().coverage.gaps.length,1)
  assert.equal(codes.length,1)
})

test('测试开始前复核权限，已提交后撤权不抹去真实 SMTP 结果',async t=>{
  const {db,config,call,events,sent}=setup(t)
  let release
  config.mail.test=email=>{sent.push(email);return new Promise(resolve=>{release=resolve})}
  const a=call('test',self,1)
  const b=call('test',custom,2)
  db.exec("UPDATE admin_roles SET role='viewer' WHERE uid=2")
  await tick()
  assert.deepEqual(sent,['first@example.test'])
  assert.equal(events({id:b.jobId},3).items[0].reason,'revoked')
  db.exec("UPDATE admin_roles SET role='viewer' WHERE uid=1")
  release({source:'system'})
  await tick()
  assert.equal(events({id:a.jobId},3).items[0].status,'accepted')
  assert.equal(events({id:a.jobId},3).items[0].canConfirm,false)
})

test('北京自然日和快照分页，滚动覆盖缺口和过期批次不抹掉管理历史',async t=>{
  const {db,issue,events,advance,restart,list,call}=setup(t)
  call('check',normal)
  call('test',custom)
  await tick()
  advance(day-1)
  for (let i=0;i<256;i++) await issue('day'+i+'@example.test','register',false,'test-'+i)
  const first=events({purpose:'register'})
  assert.equal(first.items.length,20)
  advance(1)
  await issue('new@example.test')
  const next=events({purpose:'register',page:'2',snapshot:first.snapshot})
  assert.equal(next.total,256)
  assert.equal(new Set([...first.items,...next.items].map(r=>r.id)).size,40)
  assert.equal(events({from:'2026-12-01',to:'2026-12-01',purpose:'register'}).total,256)
  assert.equal(list().stats.register.total,1)
  assert.equal(list(7).stats.register.total,257)
  assert.equal(list(30).coverage.complete,false)
  for(const input of [{page:'0'},{purpose:'auth'},{status:'success'},{from:'2026-02-29'},{to:'x'},{snapshot:'1.5'}]) {
    assert.throws(()=>events(input),{reason:'invalid'})
  }
  restart(1000)
  assert.equal(list().coverage.gaps.length,1)
  assert.equal(list().stats.register.total,1)
  advance(day*30)
  restart()
  const remaining=()=>db.prepare("SELECT COUNT(*) n FROM admin_mail_events WHERE purpose='register'").get().n
  assert.equal(remaining(),7)
  assert.equal(events().total,2)
  restart()
  assert.equal(remaining(),0)
  assert.equal(events({from:'2026-12-01',to:'2026-12-01'}).coverage.complete,false)
})

test('三种验证码限流分别汇总，不显示邮箱和来源',async t=>{
  const {issue,advance,list}=setup(t)
  for(let i=0;i<6;i++) {
    await issue('quiet@example.test','reset',false)
    advance(60000)
  }
  await assert.rejects(issue('quiet@example.test','reset',false),{cause:429})
  await assert.rejects(issue('quiet@example.test','reset',false),{cause:429})
  for(let i=0;i<114;i++) await issue('skip'+i+'@example.test','reset',false)
  await assert.rejects(issue('last@example.test','reset',false),{cause:429})
  assert.deepEqual(list().hits,{cooldown:1,mail:1,outbox:1})
  assert.equal(list().stats.reset.total,0)
})

test('备份告警按收件人分别登记并复核权限，存储故障可补登记，故障和未知不递归或重投',async t=>{
  const {db,config,sent,alert,delivery,restart,call,events}=setup(t)
  call('test',custom)
  await tick()
  db.exec(`CREATE TRIGGER full BEFORE INSERT ON admin_mail_events WHEN NEW.recipient=2
    BEGIN SELECT RAISE(ABORT,'disk full'); END`)
  await assert.rejects(alert('b1'))
  await tick()
  assert.equal(delivery('b1').total,0)
  assert.deepEqual(sent,[custom.email])
  db.exec('DROP TRIGGER full')
  config.mail.alert=async email=>{
    sent.push(email)
    if(email.startsWith('first')) throw {reason:'unknown'}
    if(email.startsWith('third')) throw {reason:'auth'}
  }
  await alert('b1')
  await alert('b1')
  db.exec("UPDATE admin_roles SET role='viewer' WHERE uid=2")
  await tick()
  assert.deepEqual(sent,[custom.email,'first@example.test','third@example.test'])
  assert.deepEqual(delivery('b1'),{total:3,failed:2,accepted:0,unknown:1,pending:0})
  assert.equal(events({purpose:'alert'}).items.find(row=>row.reason==='revoked').target,null)
  restart()
  await alert('b1')
  db.exec("UPDATE admin_roles SET role='super' WHERE uid=2")
  await alert('b2')
  await tick()
  assert.deepEqual(delivery('b2'),{total:3,failed:1,accepted:1,unknown:1,pending:0})
  assert.equal(sent.length,6)
  await alert('b3')
  restart()
  await tick()
  assert.equal(sent.length,6)
  assert.equal(delivery('b3').failed,3)
})
