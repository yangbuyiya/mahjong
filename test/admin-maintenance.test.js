import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { openAccounts } from '../server/account/index.js'
import { createAdmin } from '../server/admin/index.js'
import { maintenance,siteOperations } from '../server/admin/operations.js'
import { createAnnouncements } from '../server/admin/announcements.js'
import { initialize, transaction } from '../server/admin/store.js'
import { jobAudit } from '../server/admin/job-audit.js'

async function fixture(t,settings={}) {
  const accounts=openAccounts({dbPath:':memory:',sendCode:async()=>{}})
  const {db}=accounts
  initialize(db,true)
  for (const [uid,role] of [[1,'super'],[2,'admin'],[3,'viewer'],[4,'super']]) {
    db.prepare("INSERT INTO accounts VALUES(?, '测试', ?,x'01',x'02',1)").run(uid,uid+'@example.test')
    db.prepare('INSERT INTO admin_roles VALUES(?,?,1)').run(uid,role)
  }
  accounts.auth.verifyPassword=async email=>({uid:Number(email[0]),revision:1})
  db.exec('CREATE TABLE effects(id TEXT PRIMARY KEY)')
  let service
  const queued=[]
  const accept=ctx=>{
    const jobId=randomUUID()
    return ctx.mutate({jobId},()=>{
      db.prepare('INSERT INTO effects VALUES(?)').run(jobId)
      return {result:{jobId},after:()=>queued.push(ctx.authorized)}
    })
  }
  const list=()=>({total:23})
  const factories={
    database:()=>({list,jobs:list,schedule:accept,check:accept,backup:accept,alert:()=>({jobId:'private'})}),
    mail:()=>({list,events:list,check:accept,test:accept,confirm:accept}),
  }
  function start(mode='enabled') {
    service?.close()
    service=createAdmin({db,accounts:mode==='guest'?null:accounts,factories,metrics:{overview:()=>({registered:4})},...settings})
  }
  const server=createServer((req,res)=>service.handle(req,res))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  t.after(async()=>{
    await new Promise(r=>server.close(r))
    service.close()
    accounts.close()
  })
  async function call(status,path,body,session={},extra={}) {
    const headers={origin,'content-type':'application/json','x-admin-request':'1',...session,...extra}
    const res=await fetch(origin+'/api/admin/'+path,{method:body?'POST':'GET',headers,body:JSON.stringify(body)})
    const data=await res.json()
    assert.equal(res.status,status,path+' '+JSON.stringify(data))
    assert.equal(res.headers.get('cache-control'),'no-store')
    if (status>=400) assert.deepEqual(Object.keys(data),['error'])
    if (path==='login') return {cookie:res.headers.get('set-cookie').split(';')[0],'x-csrf-token':data.csrf}
    return data
  }
  const login=uid=>call(200,'login',{email:uid+'@example.test',password:'test-maintenance'})
  const enable=()=>{db.exec('UPDATE admin_state SET initialized=1,version=1');start()}
  return {start,enable,db,factories,login,call,queued}
}

const body=route=>route.fields && Object.fromEntries(route.fields.map(k=>[k,k==='requestId'?randomUUID():'x']))

test('四期管理接口使用精确字段和独立会话，普通管理员不可切换维护，只读不可操作',async t=>{
  let writes=0
  const fake=()=>({bind(){},...Object.fromEntries(siteOperations.map(([,route])=>[route.method,()=>{
    if (route.fields) writes++
    return {total:5}
  }]))})
  const {start,enable,db,call,login}=await fixture(t,{factories:{announcements:fake},serviceMode:fake()})
  assert.equal(siteOperations.length,12)
  start('guest')
  for (const [key,r] of siteOperations) await call(503,key,body(r))
  start()
  for (const [key,r] of siteOperations) await call(401,key,body(r))
  enable()
  const [owner,admin,viewer,other]=await Promise.all([1,2,3,4].map(login))
  db.exec('DELETE FROM admin_roles WHERE uid=4')
  for(const [key,r] of siteOperations) {
    const payload=body(r)
    for (const session of [{},{cookie:'mj_session=game'},other]) await call(401,key,payload,session)
    await call(403,key,payload,owner,{origin:'https://other.example'})
    if (r.fields) {
      await call(403,key,payload,viewer)
      await call(403,key,payload,owner,{'x-csrf-token':''})
      await call(403,key,payload,owner,{'x-admin-request':''})
      await call(400,key,{...payload,operator:'1'},owner)
      if (r.service==='serviceMode') await call(403,key,payload,admin)
    } else {
      await call(400,key+'?role=super',undefined,owner)
      for (const session of [viewer,admin,owner]) assert.equal((await call(200,key,undefined,session)).total,5)
    }
    assert.equal(writes,0)
  }
})

const notice=(fields={})=>({id:'',version:'0',kind:'general',title:'更新',body:'<测试> 只显示文本',
  lobby:'1',table:'1',popup:'1',requestId:randomUUID(),...fields})
const edit=(data,fields={})=>({id:data.id,version:String(data.version),requestId:randomUUID(),...fields})
const publish=(data,fields={})=>edit(data,{startAt:'',endAt:'',...fields})
test('公告草稿和修订脱敏、撤回、并发、重复提交、审计失败均与展示隔离',async t=>{
  const changes=[]
  const {enable,login,call,db}=await fixture(t,{factories:{announcements:createAnnouncements},changed:()=>changes.push(1)})
  enable()
  const [owner,admin,viewer]=await Promise.all([1,2,3].map(login))
  const save=(fields,status=200)=>call(status,'announcements/save',notice(fields),admin)
  for (const fields of [{body:' '},{title:'x'.repeat(41)},{body:'牌'.repeat(301)},
    {body:'x\u0000'},{title:'bad\nline'},{title:'\ud810'},{kind:'admin'},{lobby:'0',popup:'0',table:'0'}]) {
    await save(fields,400)
  }
  const first=notice({title:'🀄'.repeat(40),body:'牌'.repeat(300)})
  const draft=await save(first)
  await save(first,409)
  const detail='announcements/detail?id='+draft.id
  const list=()=>call(200,'announcements',undefined,viewer)
  assert.equal((await list()).total,0)
  await call(403,'announcements?status=draft',undefined,viewer)
  await call(404,detail,undefined,viewer)
  for (const fields of [{startAt:'1'},{endAt:'0'},{startAt:'2010-01-01'}])
    await call(400,'announcements/publish',publish(draft,fields),admin)
  db.exec("CREATE TRIGGER deny BEFORE INSERT ON admin_site_audit BEGIN SELECT RAISE(ABORT,'fail'); END")
  await call(503,'announcements/publish',publish(draft),admin)
  assert.equal(changes.length,0)
  db.exec('DROP TRIGGER deny')
  const current=await call(200,'announcements/publish',publish(draft),owner)
  await call(409,'announcements/publish',publish(draft),admin)
  assert.equal(changes.length,1)
  const revised=await save(edit(current))
  assert.equal((await list()).items[0].body,first.body)
  const limited=await call(200,detail,undefined,viewer)
  assert.equal(limited.draft,null)
  assert.equal(limited.item.hasDraft,false)
  assert.deepEqual(limited.history,[])
  const live=await call(200,'announcements/publish',publish(revised),admin)
  assert.equal((await list()).items[0].edition,2)
  assert.equal((await list()).items[0].body,notice().body)
  assert.equal((await call(200,detail,undefined,owner)).history[0].status,'withdrawn')
  await call(200,'announcements/withdraw',edit(live),admin)
  assert.equal((await list()).total,0)
  assert.equal(changes.length,3)
  const audit=await call(200,'audit?action=notice_publish',undefined,admin)
  assert.ok(audit.items.every(r=>r.actor===2))
  assert.ok(audit.items.some(r=>r.edition===2&&r.noticeId===draft.id))
  assert.ok(!JSON.stringify(audit).includes(notice().body))
})

test('定时公告按服务器时刻发布下架，取消、重启错过窗口、时间回拨不重复',async t=>{
  let at=Date.parse('2026-12-22T15:59:55Z')
  const {enable,start,login,call,db}=await fixture(t,{now:()=>at,factories:{announcements:createAnnouncements}})
  enable()
  let owner=await login(1)
  const live=async()=>(await call(200,'announcements?status=live',undefined,owner)).total
  const draft=await call(200,'announcements/save',notice({kind:'update'}),owner)
  const schedule=row=>call(200,'announcements/publish',publish(row,{startAt:String(at+5000),endAt:String(at+11000)}),owner)
  const planned=await schedule(draft)
  const cancelled=await call(200,'announcements/unschedule',edit(planned),owner)
  at+=12000
  assert.equal(await live(),0)
  await schedule(cancelled)
  at+=4999
  assert.equal(await live(),0)
  at++
  assert.equal(await live(),1)
  at-=200
  assert.equal(await live(),0)
  at+=200
  assert.equal(await live(),1)
  at+=6000
  assert.equal(await live(),0)
  at-=100
  assert.equal(await live(),0)
  const later=await call(200,'announcements/save',notice(),owner)
  await schedule(later)
  at+=13000
  start()
  owner=await login(1)
  assert.equal(await live(),0)
  const totals=db.prepare("SELECT action,count(*) n FROM admin_audit WHERE actorType='system' GROUP BY action").all()
  assert.deepEqual(Object.fromEntries(totals.map(r=>[r.action,r.n])),{notice_start:1,notice_expire:2})
  for (let i=0;i<21;i++) await call(200,'announcements/save',notice(),owner)
  const page=await call(200,'announcements?status=draft&page=2',undefined,owner)
  assert.equal(page.total,21)
  assert.equal(page.items.length,1)
})
test('维护权限覆盖全部十个接口，含首次向导、游客、普通管理员和撤权后的会话',async t=>{
  const {start,enable,call,login,db,queued}=await fixture(t)
  assert.equal(maintenance.length,10)
  start('guest')
  for(const [path,route] of maintenance) await call(503,path,body(route))
  start()
  for(const [path,route] of maintenance) await call(401,path,body(route))
  enable()
  const [owner,admin,viewer,other]=await Promise.all([1,2,3,4].map(login))
  db.exec('DELETE FROM admin_roles WHERE uid=4')
  for (const [path,route] of maintenance) {
    const data=body(route)
    for(const session of [admin,viewer]) await call(403,path,data,session)
    for(const session of [{},{cookie:'mj_session=game'},other]) await call(401,path,data,session)
    await call(403,path,data,owner,{origin:'https://unrelated.example'})
    if (data) {
      await call(403,path,data,owner,{'x-csrf-token':''})
      await call(403,path,data,owner,{'x-admin-request':''})
      await call(400,path,{...data,body:'secret'},owner)
    } else {
      await call(400,path+'?email=user@example.test',undefined,owner)
      assert.equal((await call(200,path,undefined,owner)).total,23)
    }
  }
  assert.equal(queued.length,0)
  assert.equal((await call(200,'overview',undefined,admin)).backupAlert,undefined)
  assert.equal((await call(200,'overview',undefined,owner)).backupAlert.jobId,'private')
})

test('维护请求去重，受理与终态可追溯，执行前复核授权，降级隐藏任务详情',async t=>{
  const {enable,start,db,call,login,queued}=await fixture(t)
  enable()
  let owner=await login(1)
  const input={target:'custom',email:'private@example.test',requestId:randomUUID()}
  const {jobId}=await call(200,'mail/test',input,owner)
  assert.equal(queued[0](),true)
  await call(409,'mail/test',{...input,email:'another@example.test'},owner)
  await call(409,'database/backup',{requestId:input.requestId},owner)
  assert.equal(queued.length,1)
  const complete=()=>transaction(db,()=>jobAudit(db,Date.now(),{action:'mail_test',jobId,
    actor:1,phase:'completed',result:'failure',reason:'unknown'}))
  assert.equal(complete(),complete())
  const events=await call(200,'audit?action=mail_test',undefined,owner)
  assert.deepEqual(events.items.filter(e=>e.jobId===jobId).map(e=>e.phase),['completed','accepted'])
  assert.ok(!JSON.stringify(events).includes(input.email))
  assert.ok(!JSON.stringify(events).includes(input.requestId))
  db.exec("UPDATE admin_roles SET role='admin',version=2 WHERE uid=1")
  assert.equal(queued[0](),false)
  const after=await call(200,'audit?action=mail_test',undefined,await login(1))
  assert.ok(after.items.every(e=>e.actor===1 && !('jobId' in e) && !('phase' in e)))
  db.exec("UPDATE admin_roles SET role='super',version=3 WHERE uid=1")
  start()
  owner=await login(1)
  await call(409,'mail/test',input,owner)
  db.exec("CREATE TRIGGER stop_audit BEFORE INSERT ON admin_job_audit BEGIN SELECT RAISE(ABORT,'broken'); END")
  for(const [path,route] of maintenance) if(route.fields) await call(503,path,body(route),owner)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM effects').get().n,1)
  assert.equal(queued.length,1)
})

test('三期模块启动故障隔离，自动任务记录为系统，未验证请求不冒充系统',async t=>{
  const {enable,db,factories,call,login,start}=await fixture(t)
  factories.mail=()=>{ throw Error('simulate mail store failure') }
  enable()
  let owner=await login(1)
  await call(503,'mail',undefined,owner)
  await call(200,'database',undefined,owner)
  const jobId=randomUUID()
  transaction(db,()=>jobAudit(db,Date.now(),{action:'db_backup',phase:'accepted',jobId}))
  await call(401,'database/backup',{requestId:randomUUID()})
  const {items}=await call(200,'audit?action=db_backup',undefined,owner)
  assert.deepEqual(items.map(e=>e.actorType),['anonymous','system'])
  db.exec('DROP TABLE admin_job_audit; CREATE TABLE admin_job_audit(id INTEGER)')
  start()
  owner=await login(1)
  await call(503,'database',undefined,owner)
  await call(200,'admins',undefined,owner)
  await call(200,'overview',undefined,owner)
  await call(200,'audit',undefined,owner)
})
