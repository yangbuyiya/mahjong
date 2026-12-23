import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { setTimeout as wait, setImmediate as tick } from 'node:timers/promises'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { createHistory } from '../server/account/history.js'
import { Rooms } from '../server/rooms.js'
import { installPlayers } from '../server/admin/players-store.js'
import { initialize, random } from '../server/admin/store.js'
import { initJobAudit } from '../server/admin/job-audit.js'
import { createDatabase } from '../server/admin/database.js'
import { createMail } from '../server/admin/mail.js'
import { createServiceMode } from '../server/admin/service-mode.js'
import { maintenance, operationContext, siteOperations } from '../server/admin/operations.js'
import { prepareRestore } from '../server/admin/restore-copy.js'

const sqlite=process.getBuiltinModule('node:sqlite')
const backup={skip:!sqlite.backup && '本机 Node 无在线备份接口'}
const day=86400000
async function until(check) {
  for (let i=0;i<1000;i++) {
    if (check()) return
    await wait(10)
  }
  assert.fail('维护前任务超时')
}

async function fixture(t,options={}) {
  const home=mkdtempSync(join(tmpdir(),'mahjong-mode-'))
  const path=id=>join(home,'backups',id+'.sqlite')
  const db=openDatabase(join(home,'mahjong.sqlite'))
  db.exec(`CREATE TABLE accounts(uid INTEGER PRIMARY KEY,name TEXT,email TEXT);
    CREATE TABLE account_sessions(key TEXT PRIMARY KEY,uid INTEGER);
    INSERT INTO accounts VALUES(1,'甲','first@example.test'),(2,'乙','second@example.test')`)
  const store=createRoomStore(db,createHistory(db))
  initialize(db,true)
  installPlayers(db)
  initJobAudit(db)
  db.exec("UPDATE admin_state SET initialized=1; INSERT INTO admin_roles VALUES(1,'super',1),(2,'super',1)")
  const f={db,home,path,sent:[],role:'super',at:Date.parse('2026-12-23T03:59:00+08:00')}
  const now=()=>f.at
  const accounts={db,auth:{valid:()=>true}}
  const config={mail:{async alert(email,{jobId}) {
    f.sent.push({email,jobId})
    if (email.startsWith('second')) throw {reason:'rejected'}
    return {source:'system'}
  }}}
  async function close() {
    f.mode?.close()
    f.rooms?.dispose()
    await f.jobs?.close()
    f.mail?.close()
  }
  f.restart=async(settings={})=>{
    await close()
    f.mode=createServiceMode({db,now})
    f.rooms=new Rooms({},accounts,store,f.mode)
    f.mail=createMail({db,accounts,config,now})
    f.jobs=createDatabase({db,mail:f.mail,now,...settings})
    f.mode.bind({rooms:f.rooms,database:()=>f.jobs})
    await f.jobs.ready
  }
  t.after(async()=>{
    await close()
    db.close()
    rmSync(home,{recursive:true,force:true,maxRetries:10})
  })
  await f.restart(options)
  const routes=new Map([...siteOperations,...maintenance])
  f.list=()=>f.mode.list({user:{role:'super'}})
  f.post=(action,fields={})=>{
    const route=routes.get(action.includes('/')?action:'serviceMode/'+action)
    const service=route.service==='database'?f.jobs:f.mode
    const user={uid:1,role:'super'}
    const ctx=operationContext(route,{user,db,now,event:{},
      body:{requestId:random(16),version:String(f.list().version),...fields},
      access:{identify:()=>({...user,role:f.role}),touch(){}},
    })
    return service[route.method](ctx)
  }
  f.prepare=()=>f.post('prepare',{message:'升级',expectedAt:String(now()+3600000)})
  f.history=()=>f.jobs.jobs({query:new URLSearchParams()}).items
  f.idle=()=>until(()=>!f.jobs.blocker())
  return f
}

test('空桌、旧成功和普通备份均不放行，确认需独占受理，计划和清理不占维护前副本',backup,async t=>{
  const f=await fixture(t)
  const {db}=f
  const manual=f.post('database/backup')
  await f.idle()
  f.prepare()
  assert.equal(f.list().attempt,null)
  assert.equal(f.list().phase,'preparing')
  f.post('database/check')
  assert.throws(()=>f.post('confirm'),{reason:'db_busy'})
  await f.idle()
  db.prepare("INSERT INTO admin_db_jobs(id,type,created_at,status) VALUES(?,'cleanup',?,'pending')").run(random(16),f.at)
  assert.throws(()=>f.post('confirm'),{reason:'db_busy'})
  db.exec("UPDATE admin_db_jobs SET status='cancelled' WHERE type='cleanup'")
  f.post('database/schedule',{enabled:'1',time:'04:00',retentionDays:'1',version:'0'})
  f.at+=60000
  assert.throws(()=>f.post('confirm'),{reason:'db_busy'})
  await f.jobs.tick()
  assert.equal(f.list().phase,'preparing')
  assert.equal(f.list().attempt,null)
  for (const target of ['admin_site_audit','admin_job_audit']) {
    db.exec(`CREATE TRIGGER broken BEFORE INSERT ON ${target} BEGIN SELECT RAISE(ABORT,'error'); END`)
    assert.throws(()=>f.post('confirm'))
    db.exec('DROP TRIGGER broken')
    assert.equal(f.list().attempt,null)
    assert.equal(f.history().filter(r=>r.source==='maintenance').length,0)
  }
  db.exec("INSERT INTO game_settlements VALUES('final',1); INSERT INTO history VALUES(1,'final',1,'private',0,12,1,'{}')")
  const requestId=random(16)
  const {jobId}=f.post('confirm',{requestId})
  assert.throws(()=>f.post('confirm',{requestId}),{reason:'duplicate'})
  assert.throws(()=>f.post('confirm'),{reason:'mode_job'})
  f.post('update',{message:'稍后恢复',expectedAt:String(f.at+7200000)})
  await f.idle()
  assert.equal(f.list().phase,'maintenance')
  assert.equal(f.list().message,'稍后恢复')
  assert.equal(f.list().attempt.verified,true)
  assert.equal(f.list().attempt.error,null)
  assert.equal(f.list().attempt.jobId,jobId)
  assert.notEqual(jobId,manual.jobId)
  assert.equal(f.history().filter(r=>r.source==='maintenance').length,1)
  const copy=new sqlite.DatabaseSync(f.path(jobId),{readOnly:true})
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(copy.prepare('PRAGMA foreign_key_check').get(),undefined)
    assert.equal(copy.prepare("SELECT score FROM history WHERE event='final'").get().score,12)
    assert.equal(copy.prepare('SELECT COUNT(*) n FROM game_rooms').get().n,0)
    assert.equal(copy.prepare('SELECT phase FROM admin_service_mode').get().phase,'preparing')
    assert.equal(copy.prepare('SELECT job_id FROM admin_service_attempts').get().job_id,jobId)
  } finally { copy.close() }
  f.at+=2*day
  await f.jobs.tick()
  assert.ok(f.history().some(r=>r.type==='cleanup' && r.removed===1))
  assert.equal(existsSync(f.path(jobId)),true)
  await f.restart()
  assert.equal(f.list().phase,'maintenance')
  f.rooms.failed=true
  assert.throws(()=>f.post('reopen'),{reason:'mode_busy'})
  f.rooms.failed=false
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON admin_site_audit BEGIN SELECT RAISE(ABORT,'fail'); END")
  assert.throws(()=>f.post('reopen'))
  assert.equal(f.list().phase,'maintenance')
  db.exec('DROP TRIGGER broken')
  f.post('reopen')
  assert.equal(f.list().phase,'open')
  assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_audit WHERE action='mode_enter'").get().n,1)
})

test('任务完成前撤权或清桌条件改变，正式切换审计失败和取消后的成功不影响下一周期',backup,async t=>{
  const f=await fixture(t)
  f.prepare()
  const none=f.post('confirm')
  f.role='viewer'
  await f.idle()
  assert.equal(existsSync(f.path(none.jobId)),false)
  assert.match(f.list().attempt.error,/权限/)
  f.role='super'
  for (const fault of ['forbidden','room','audit','cancel']) {
    const {jobId}=f.post('confirm')
    await tick()
    assert.equal(f.list().attempt.status,'running')
    if (fault==='forbidden') f.role='admin'
    if (fault==='room') f.db.exec("INSERT INTO game_rooms VALUES('234567','{}')")
    if (fault==='audit') f.db.exec("CREATE TRIGGER stop BEFORE INSERT ON admin_site_audit BEGIN SELECT RAISE(ABORT,'fail'); END")
    if (fault==='cancel') {
      f.post('cancel')
      f.prepare()
      assert.equal(f.list().cycle,2)
    }
    await f.idle()
    assert.equal(f.history().find(r=>r.id===jobId).status,'success')
    assert.equal(f.list().phase,'preparing')
    if (fault==='forbidden') {
      assert.match(f.list().attempt.error,/权限/)
      f.role='super'
    } else if (fault==='room') {
      assert.match(f.list().attempt.error,/清桌/)
      f.db.exec("DELETE FROM game_rooms WHERE code='234567'")
    } else if (fault==='audit') {
      assert.match(f.list().attempt.error,/审计/)
      f.db.exec('DROP TRIGGER stop')
    } else assert.equal(f.list().attempt,null)
  }
  const current=f.post('confirm')
  await f.idle()
  assert.equal(f.list().phase,'maintenance')
  assert.equal(f.list().attempt.jobId,current.jobId)
  assert.equal(f.sent.length,0)
})

test('发布至切换之间缺失或替换文件，不引用其他有效备份',backup,async t=>{
  const f=await fixture(t)
  f.prepare()
  const verify=f.jobs.verifyCopy
  for (const fault of ['missing','replaced']) {
    f.jobs.verifyCopy=(proof,id,actor)=>{
      const path=f.path(id)
      if (fault==='missing') unlinkSync(path)
      else {
        renameSync(path,path+'.other')
        copyFileSync(path+'.other',path)
      }
      return verify(proof,id,actor)
    }
    f.post('confirm')
    await f.idle()
    assert.equal(f.list().phase,'preparing')
    assert.equal(f.list().attempt.file,fault==='missing'?'missing':'unverified')
    assert.ok(f.list().attempt.error)
  }
  f.jobs.verifyCopy=verify
  f.post('confirm')
  await f.idle()
  assert.equal(f.list().phase,'maintenance')
})

test('发布后、登记前子进程异常退出，重启核实已发布文件但要求重新确认',backup,async t=>{
  const f=await fixture(t)
  f.prepare()
  f.mode.close()
  await f.jobs.close()
  const child=spawnSync(process.execPath,['-e',`
    (async()=>{
      const {openDatabase}=await import('./server/persistence/database.js')
      const {createRoomStore}=await import('./server/persistence/room-store.js')
      const {Rooms}=await import('./server/rooms.js')
      const {createServiceMode}=await import('./server/admin/service-mode.js')
      const {createDatabase}=await import('./server/admin/database.js')
      const {operationContext,siteOperations}=await import('./server/admin/operations.js')
      const db=openDatabase(process.argv[1])
      const mode=createServiceMode({db})
      const rooms=new Rooms({},null,createRoomStore(db),mode)
      const jobs=createDatabase({db})
      mode.bind({rooms,database:()=>jobs})
      await jobs.ready
      db.function('simulate_crash',()=>process.exit(87))
      db.exec("CREATE TEMP TRIGGER crash BEFORE UPDATE OF status ON admin_db_jobs WHEN NEW.status='success' BEGIN SELECT simulate_crash(); END")
      const route=new Map(siteOperations).get('serviceMode/confirm')
      const user={uid:1,role:'super'}
      const body={requestId:'process_crash_123456',version:String(mode.publicState().version)}
      mode.confirm(operationContext(route,{db,user,body,event:{},now:Date.now,access:{identify:()=>user,touch(){}}}))
    })()
  `,join(f.home,'mahjong.sqlite')],{cwd:new URL('../',import.meta.url),windowsHide:true,timeout:20000})
  assert.equal(child.status,87,child.stderr?.toString())
  const job=f.history()[0]
  assert.equal(job.status,'running')
  assert.equal(existsSync(f.path(job.id)),true)
  await f.restart()
  assert.equal(f.history().length,1)
  assert.equal(f.list().attempt.jobId,job.id)
  assert.equal(f.list().attempt.status,'success')
  assert.equal(f.list().attempt.file,'available')
  assert.match(f.list().attempt.error,/中断/)
  assert.equal(f.list().phase,'preparing')
})

test('执行前、登记后中断与隔离恢复都废止旧确认，不重复执行',backup,async t=>{
  const f=await fixture(t)
  f.prepare()
  const {jobId}=f.post('confirm')
  // No permission survives a stop before the worker starts.
  f.mode.close()
  await f.idle()
  assert.equal(f.list().phase,'preparing')
  assert.equal(f.list().attempt.status,'cancelled')
  await f.restart()
  assert.equal(f.list().phase,'preparing')
  assert.match(f.list().attempt.error,/中断/)
  // Allow publication, lose the callback before entering maintenance.
  const {jobId:published}=f.post('confirm')
  await tick()
  f.mode.close()
  await f.idle()
  assert.equal(f.list().attempt.status,'success')
  await f.restart()
  assert.equal(f.list().phase,'preparing')
  assert.equal(f.list().attempt.file,'available')
  assert.match(f.list().attempt.error,/中断/)
  assert.deepEqual(f.history().map(job=>job.id),[published,jobId])
  const input=join(f.home,'input'),output=join(f.home,'output')
  mkdirSync(input)
  mkdirSync(output)
  copyFileSync(f.path(published),join(input,'mahjong.sqlite'))
  const file=prepareRestore(input,output)
  const restored=new sqlite.DatabaseSync(file,{readOnly:true})
  try {
    const state=restored.prepare('SELECT * FROM admin_service_mode').get()
    assert.equal(state.phase,'preparing')
    assert.equal(state.job_id,published)
    assert.equal(restored.prepare("SELECT COUNT(*) n FROM admin_service_attempts WHERE ended_at IS NULL").get().n,0)
    assert.equal(restored.prepare('SELECT status FROM admin_db_jobs WHERE id=?').get(published).status,'cancelled')
    assert.equal(restored.prepare('SELECT COUNT(*) n FROM admin_db_alerts WHERE registered=0').get().n,0)
    assert.equal(restored.prepare('PRAGMA foreign_key_check').get(),undefined)
  } finally { restored.close() }
  f.post('confirm')
  await f.idle()
  assert.equal(f.list().phase,'maintenance')
  assert.notEqual(f.list().attempt.jobId,published)
})

test('空间不足、外键校验失败均保持准备，邮件失败后每次每人最多提交一次',backup,async t=>{
  const f=await fixture(t,{reserve:Number.MAX_SAFE_INTEGER})
  f.prepare()
  const ids=[]
  for (const reason of ['space','foreign_key']) {
    if (reason==='foreign_key') {
      await f.restart()
      f.db.exec("PRAGMA foreign_keys=OFF; INSERT INTO history VALUES(99,'bad',1,'private',0,1,1,'{}'); PRAGMA foreign_keys=ON")
    }
    const {jobId}=f.post('confirm')
    ids.push(jobId)
    await f.idle()
    await until(()=>f.sent.length===ids.length*2)
    assert.equal(f.list().phase,'preparing')
    assert.equal(f.list().attempt.reason,reason)
    assert.equal(f.jobs.alert().jobId,jobId)
    assert.deepEqual(f.mail.delivery(jobId),{total:2,accepted:1,failed:1,pending:0,unknown:0})
    if (reason==='foreign_key') f.db.exec("DELETE FROM history WHERE event='bad'")
    await f.jobs.tick()
  }
  await f.restart()
  assert.equal(f.sent.length,4)
  for (const id of ids) assert.equal(new Set(f.sent.filter(s=>s.jobId===id).map(s=>s.email)).size,2)
  f.post('confirm')
  await f.idle()
  assert.equal(f.list().phase,'maintenance')
  assert.equal(f.jobs.alert(),null)
})
