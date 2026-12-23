import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { closeSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { createHistory } from '../server/account/history.js'
import { createFriendStore } from '../server/friends/store.js'
import { createDatabase } from '../server/admin/database.js'
import { dayMs } from '../server/admin/metrics-store.js'
import { initialize, random, transaction } from '../server/admin/store.js'
import { initJobAudit } from '../server/admin/job-audit.js'
import { installPlayers } from '../server/admin/players-store.js'
import { operationContext, maintenance } from '../server/admin/operations.js'

const start=Date.parse('2026-12-23T03:59:00+08:00')
const query=filter=>({query:new URLSearchParams(filter)})
const sqlite=process.getBuiltinModule('node:sqlite')
const needsBackup={skip:!sqlite.backup && '本机 Node 无在线备份接口'}
async function until(test) {
  for (let i=0;i<1000;i++) {
    const ready=test()
    if (ready) return ready
    await wait(10)
  }
  assert.fail('维护任务未结束')
}

async function fixture(t,options={}) {
  const home=mkdtempSync(join(tmpdir(),'mahjong-database-'))
  const dir=join(home,'backups'), file=options.memory?':memory:':join(home,'mahjong.sqlite')
  const db=openDatabase(file)
  db.exec(`CREATE TABLE accounts(uid INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE account_sessions(key TEXT PRIMARY KEY);
    INSERT INTO accounts VALUES (1,'甲'),(2,'乙'),(3,'丙'),(4,'丁');`)
  const history=createHistory(db), store=createRoomStore(db,history)
  createFriendStore(db)
  initialize(db,true)
  initJobAudit(db)
  installPlayers(db)
  db.exec(`UPDATE admin_state SET initialized=1;
    INSERT INTO admin_roles VALUES(1,'super',1);
    INSERT INTO friend_pairs VALUES(1,2,1,'one',1);
    INSERT INTO game_rooms VALUES('123456','{}');
    INSERT INTO game_seats VALUES('123456','[1,2,3,4]');`)
  const ctx={home,dir,file,db,store,at:start,role:'super',calls:[],
    path:id=>join(dir,id+'.sqlite'),
    async open(overrides={}) {
      await ctx.service?.close()
      ctx.service=createDatabase({db,now:()=>ctx.at,mail:{
        alert:async data=>ctx.calls.push(data),
        delivery:()=>({total:2,accepted:1,failed:1,unknown:0,pending:0}),
      },...options,...overrides})
      await ctx.service.ready
    },
    post(method,data={}) {
      const route=new Map(maintenance).get('database/'+method)
      return ctx.service[method](operationContext(route,{
        db,user:{uid:1},now:()=>ctx.at,event:{},body:{requestId:random(16),...data},
        access:{identify:()=>({uid:1,role:ctx.role}),touch(){}},
      }))
    },
    plan(overrides={}) {
      const current=ctx.service.list().policy
      return ctx.post('schedule',{enabled:'1',time:current.time,retentionDays:String(current.retentionDays),
        version:String(current.version),...overrides}).policy
    },
    jobs:filter=>ctx.service.jobs(query(filter)).items,
    async finished(jobId) {
      return until(()=>{
        const job=ctx.jobs({id:jobId})[0]
        return job?.endedAt!==null && job
      })
    },
  }
  t.after(async()=>{
    await ctx.service?.close()
    db.close()
    rmSync(home,{recursive:true,force:true,maxRetries:8})
  })
  await ctx.open()
  return ctx
}

test('只读采样用实际 WAL 路径、固定表和空间，刷新不检查或建目录，降级有原因',async t=>{
  const f=await fixture(t,{allowBackup:false})
  const {sample,lastCheck,lastBackup,policy}=f.service.list()
  assert.equal(sample.at,start)
  assert.equal(sample.mainBytes,statSync(f.file).size)
  assert.equal(sample.walBytes,statSync(f.file+'-wal').size)
  assert.equal(sample.backupBytes,0)
  assert.ok(sample.freeBytes>0)
  assert.equal(sample.tables.find(r=>r.name==='accounts').count,4)
  assert.equal(sample.backupError,'unsupported')
  assert.equal(lastCheck,null)
  assert.equal(lastBackup,null)
  assert.deepEqual(policy,{enabled:false,time:'04:00',retentionDays:7,nextAt:null,version:0,
    ranToday:false,missedDays:0,automaticDays:[]})
  assert.throws(()=>f.post('backup'),{reason:'unavailable'})
  assert.equal(existsSync(f.dir),false)
  assert.equal(f.jobs().length,0)
  const memory=await fixture(t,{memory:true})
  const m=memory.service.list().sample
  assert.equal(m.mainBytes,null)
  assert.equal(m.backupBytes,null)
  assert.equal(m.checkError,'memory')
  assert.throws(()=>memory.post('check'),{reason:'unavailable'})
})

test('检查、备份共用受理事务，去重、撤权和审计失败不启动；外键异常与未完成区分',async t=>{
  const f=await fixture(t)
  const {db}=f
  const requestId=random(16)
  const first=f.post('check',{requestId})
  assert.throws(()=>f.post('check',{requestId}),{reason:'duplicate'})
  assert.throws(()=>f.post('check'),{reason:'db_busy'})
  if (sqlite.backup) assert.throws(()=>f.post('backup'),{reason:'db_busy'})
  f.role='viewer'
  assert.equal((await f.finished(first.jobId)).status,'cancelled')
  f.role='super'
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON admin_job_audit BEGIN SELECT RAISE(ABORT,'fail'); END;")
  assert.throws(()=>f.post(sqlite.backup?'backup':'check'))
  assert.equal(f.jobs().length,1)
  assert.equal(existsSync(f.dir),false)
  db.exec('DROP TRIGGER stop')
  const result=await f.finished(f.post('check').jobId)
  assert.equal(result.reason,'ok')
  assert.equal(result.verified,true)
  assert.equal(f.service.list().lastBackup,null)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_job_audit').get().n,4)
  db.exec("PRAGMA foreign_keys=OFF; INSERT INTO game_seats VALUES('999999','[]'); PRAGMA foreign_keys=ON")
  const invalid=await f.finished(f.post('check').jobId)
  assert.equal(invalid.reason,'foreign_key')
  assert.equal(invalid.verified,false)
  if (sqlite.backup) assert.equal((await f.finished(f.post('backup').jobId)).reason,'foreign_key')
  assert.equal(f.service.list().lastBackup,null)
  await f.open({timeoutMs:1})
  assert.equal((await f.finished(f.post('check').jobId)).reason,'timeout')
  assert.equal(f.service.list().lastCheck.verified,null)
})

test('在线备份保留 WAL 已提交数据，约局结算与多人处罚原子出现，单文件可独立打开',needsBackup,async t=>{
  const f=await fixture(t)
  const {db}=f
  db.exec(`PRAGMA wal_autocheckpoint=0;
    CREATE TABLE bulk(data BLOB); INSERT INTO bulk VALUES(zeroblob(6291456));
    INSERT INTO game_snapshots VALUES('123456','prior','{}');`)
  const {jobId}=f.post('backup')
  await until(()=>db.prepare('SELECT stage FROM admin_db_jobs WHERE id=?').get(jobId).stage)
  transaction(db,()=>{
    for (const uid of [2,3]) db.prepare(`INSERT INTO admin_player_bans(uid,actor,at,reason,duration,starts_at)
      VALUES(?,1,?,'other',1,?)`).run(uid,start,start)
    db.prepare("INSERT INTO game_settlements VALUES('new',?)").run(start)
    for (const uid of [1,2,3,4]) {
      db.prepare("INSERT INTO history VALUES(?,'new',?,'private',?,0,0,'{}')").run(uid,start,uid-1)
    }
  })
  const job=await f.finished(jobId)
  assert.equal(job.reason,'ok')
  assert.equal(job.file,'available')
  assert.equal(job.bytes,statSync(f.path(jobId)).size)
  assert.deepEqual(readdirSync(f.dir),[jobId+'.sqlite'])
  assert.equal(f.service.list().lastBackup.id,jobId)
  assert.doesNotMatch(JSON.stringify(f.service.list()),/sqlite|fingerprint|[\\\/]/)
  const restored=join(f.home,'restored')
  mkdirSync(restored)
  const path=join(restored,'mahjong.sqlite')
  copyFileSync(f.path(jobId),path)
  const copy=new sqlite.DatabaseSync(path,{readOnly:true})
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(copy.prepare('PRAGMA foreign_key_check').get(),undefined)
    for (const table of ['friend_pairs','admin_roles','game_seats','game_snapshots'])
      assert.equal(copy.prepare('SELECT COUNT(*) n FROM '+table).get().n,1)
    assert.equal(copy.prepare('SELECT COUNT(*) n FROM accounts').get().n,4)
    const n=copy.prepare('SELECT COUNT(*) n FROM game_settlements').get().n
    assert.equal(copy.prepare('SELECT COUNT(*) n FROM history').get().n,4*n)
    assert.equal(copy.prepare('SELECT COUNT(*) n FROM admin_player_bans').get().n,2*n)
  } finally { copy.close() }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM history').get().n,4)
  assert.deepEqual(readdirSync(restored),['mahjong.sqlite'])
})

test('北京时间到点后启用不追补，版本冲突、非法值及单调保留期调整不改动计划日',needsBackup,async t=>{
  const f=await fixture(t)
  f.at+=60000
  const plan=f.plan()
  assert.equal(plan.nextAt,f.at+dayMs)
  assert.equal(plan.version,1)
  assert.throws(()=>f.plan({version:'0'}),{reason:'policy_conflict'})
  for (const change of [{time:'24:00'},{time:'8:00'},{enabled:'true'},{retentionDays:'0'},
    {retentionDays:'91'},{retentionDays:'7.5'},{retentionDays:'07'}]) assert.throws(()=>f.plan(change),{reason:'invalid'})
  assert.deepEqual(f.service.list().policy,plan)
  assert.equal(f.plan({time:'04:01'}).nextAt,f.at+60000)
  f.at+=65000
  assert.equal(f.plan({retentionDays:'90'}).nextAt,f.at-5000)
  await f.service.tick()
  assert.equal(f.jobs({type:'backup'}).length,1)
  assert.equal(f.plan({time:'04:05'}).nextAt,start+6*60000+dayMs)
  await f.open()
  assert.equal(f.jobs().length,1)
  f.at-=65000
  await f.service.tick()
  assert.equal(f.jobs().length,1)
  assert.equal(f.plan({enabled:'0'}).nextAt,null)
  f.at+=2*dayMs
  await f.open()
  assert.equal(f.jobs().length,1)
  assert.ok(existsSync(f.path(f.jobs()[0].id)))
})

test('忙时空闲补跑、停机只补当日、七天保留与一天缩期，手动和外部产物保留',needsBackup,async t=>{
  const f=await fixture(t)
  const manual=await f.finished(f.post('backup').jobId)
  const foreign=join(f.dir,'migration.tar.gz')
  writeFileSync(foreign,'do not remove')
  f.plan()
  const pending=f.post('check')
  f.at+=60000
  await f.finished(pending.jobId)
  const day1=await until(()=>f.jobs({type:'backup'}).find(r=>r.status==='success' && r.source==='auto'))
  assert.equal(day1.day,'2026-12-23')
  f.at+=6*dayMs
  await f.open()
  assert.equal(f.service.list().policy.missedDays,5)
  assert.equal(f.jobs({type:'backup'}).length,3)
  assert.equal(f.jobs({type:'cleanup'}).length,0)
  assert.equal(existsSync(f.path(day1.id)),true)
  f.at+=dayMs
  await f.service.tick()
  const clean=f.jobs({type:'cleanup'})[0]
  assert.equal(clean.reason,'ok')
  assert.equal(clean.removed,1)
  assert.equal(existsSync(f.path(day1.id)),false)
  assert.equal(f.jobs({id:day1.id})[0].file,'removed')
  assert.equal(f.service.list().policy.automaticDays.length,2)
  f.plan({retentionDays:'1'})
  assert.equal(f.service.list().policy.automaticDays.length,2)
  f.at+=dayMs
  await f.service.tick()
  assert.equal(f.jobs({type:'cleanup'})[0].removed,2)
  assert.equal(f.service.list().policy.automaticDays.length,1)
  assert.equal(existsSync(f.path(manual.id)),true)
  assert.equal(readFileSync(foreign,'utf8'),'do not remove')
  assert.equal(f.service.list().lastBackup.day,'2026-12-31')
})

test('空间不足和失败通知分开登记，邮件通道故障、重启、连续失败与下次成功',needsBackup,async t=>{
  let failed=true
  const sent=[]
  const f=await fixture(t,{reserve:Number.MAX_SAFE_INTEGER,mail:{
    async alert(data) {
      if (failed) throw Error('smtp private')
      sent.push({...data})
    },
    delivery:()=>({total:2,accepted:1,failed:0,unknown:1,pending:0}),
  }})
  const first=await f.finished(f.post('backup').jobId)
  assert.equal(first.reason,'space')
  assert.equal(f.service.list().alert.jobId,first.id)
  assert.equal(f.service.alert().lastBackup,null)
  assert.equal(f.service.alert().delivery.unknown,1)
  assert.equal(f.db.prepare('SELECT registered FROM admin_db_alerts').get().registered,0)
  failed=false
  await f.open()
  assert.deepEqual(sent,[{jobId:first.id,at:start,reason:'space'}])
  const second=await f.finished(f.post('backup').jobId)
  assert.equal(f.service.alert().jobId,second.id)
  assert.equal(sent.length,2)
  await f.open({reserve:0})
  assert.equal(sent.length,2)
  assert.equal((await f.finished(f.post('backup').jobId)).reason,'ok')
  assert.equal(f.service.alert(),null)
  assert.equal(f.jobs({status:'failed'}).length,2)
})

test('重启区分发布后未登记、文件替换和缺失，无法保存完成审计时保留警示',needsBackup,async t=>{
  const f=await fixture(t)
  const {db}=f
  db.exec(`CREATE TRIGGER fail_complete BEFORE INSERT ON admin_job_audit
    WHEN NEW.phase='completed' BEGIN SELECT RAISE(ABORT,'private failure'); END;`)
  const {jobId}=f.post('backup')
  await until(()=>f.service.alert()?.reason==='unavailable')
  assert.equal(f.service.list().lastBackup,null)
  assert.equal(f.jobs()[0].status,'running')
  assert.equal(f.jobs()[0].file,'unverified')
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_job_audit').get().n,1)
  db.exec('DROP TRIGGER fail_complete')
  await f.open()
  assert.equal(f.service.list().lastBackup.id,jobId)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_job_audit').get().n,2)
  assert.equal(f.calls.length,0)
  const path=f.path(jobId), saved=join(f.home,'saved')
  const hash=createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.equal(db.prepare('SELECT fingerprint FROM admin_db_jobs').get().fingerprint,hash)
  renameSync(path,saved)
  copyFileSync(saved,path)
  await f.open()
  assert.equal(f.jobs()[0].file,'unverified')
  assert.equal(f.service.list().lastBackup,null)
  unlinkSync(path)
  await f.open()
  assert.equal(f.jobs()[0].file,'missing')
  renameSync(saved,path)
  await f.open()
  assert.equal(f.jobs()[0].file,'available')
  assert.equal(f.calls.length,0)
})

test('链接、未知同名文件和非私有目录不得用于发布，保留旧副本与被替换自动文件',needsBackup,async t=>{
  const f=await fixture(t)
  const outside=join(f.home,'unknown')
  mkdirSync(outside)
  symlinkSync(outside,f.dir,process.platform==='win32'?'junction':'dir')
  assert.equal((await f.finished(f.post('backup').jobId)).reason,'path')
  assert.deepEqual(readdirSync(outside),[])
  if (process.platform==='win32') rmSync(f.dir,{recursive:true})
  else unlinkSync(f.dir)
  mkdirSync(f.dir,{mode:0o700})
  const {jobId}=f.post('backup')
  writeFileSync(f.path(jobId),'unknown')
  assert.equal((await f.finished(jobId)).reason,'path')
  assert.equal(readFileSync(f.path(jobId),'utf8'),'unknown')
  f.plan({retentionDays:'1'})
  f.at+=60000
  await f.service.tick()
  const first=f.service.list().lastBackup
  const copy=join(outside,'linked')
  linkSync(f.path(first.id),copy)
  f.at+=dayMs
  await f.service.tick()
  assert.equal(f.jobs({type:'cleanup'})[0].reason,'replaced')
  assert.equal(f.jobs({id:first.id})[0].file,'unverified')
  assert.equal(existsSync(f.path(first.id)),true)
  assert.equal(existsSync(copy),true)
  assert.equal(f.service.alert(),null)
  assert.equal(f.service.list().lastBackup.day,'2026-12-24')
})

test('未发布的计划任务在启动时标为中断并提醒，当日不重跑，快照分页稳定',needsBackup,async t=>{
  const f=await fixture(t)
  f.plan()
  f.at+=60000
  const id=random(16),day=Math.floor((f.at+28800000)/dayMs)
  f.db.prepare(`INSERT INTO admin_db_jobs(id,type,day,created_at,status)
    VALUES(?,'backup',?,?,'running')`).run(id,day,f.at)
  await f.open()
  assert.equal(f.jobs()[0].reason,'interrupted')
  assert.equal(f.service.alert().jobId,id)
  assert.equal(f.calls.length,1)
  await f.open()
  assert.equal(f.jobs().length,1)
  assert.equal(f.calls.length,1)
  const insert=f.db.prepare("INSERT INTO admin_db_jobs(id,type,created_at,status) VALUES(?,'check',?,'failed')")
  for (let n=1;n<=25;n++) insert.run(random(16),f.at+n)
  const first=f.service.jobs(query())
  assert.equal(first.total,26)
  assert.equal(first.items.length,20)
  insert.run(random(16),f.at+500)
  const second=f.service.jobs(query({page:2,snapshot:first.snapshot}))
  assert.equal(second.total,26)
  assert.equal(second.items.length,6)
  assert.equal(second.items.at(-1).id,id)
  assert.throws(()=>f.jobs({page:2}),{reason:'invalid'})
  assert.throws(()=>f.jobs({id:'../'}),{reason:'invalid'})
  assert.throws(()=>f.jobs({type:'select'}),{reason:'invalid'})
})

test('独立检查发现损坏的测试页，未自动重写该页',async t=>{
  const f=await fixture(t)
  f.db.exec('CREATE TABLE broken(n INTEGER); INSERT INTO broken VALUES(123); PRAGMA wal_checkpoint(TRUNCATE)')
  const page=f.db.prepare("SELECT rootpage FROM sqlite_master WHERE name='broken'").get().rootpage
  const offset=(page-1)*f.db.prepare('PRAGMA page_size').get().page_size
  // Corrupt only the disposable fixture's extra table, leaving the schema,
  // admin metadata and all business pages available for fault reporting.
  const fd=openSync(f.file,'r+')
  try { writeSync(fd,Buffer.of(0xff),0,1,offset) } finally { closeSync(fd) }
  const bad=await f.finished(f.post('check').jobId)
  assert.equal(bad.reason,'integrity')
  assert.equal(readFileSync(f.file)[offset],0xff)
})

test('结构和源路径异常有不同提示，旧库缺少的表记录数为未知',async t=>{
  const f=await fixture(t)
  f.db.exec('DROP TABLE friend_pairs')
  await f.open()
  const state=f.service.list()
  assert.equal(state.sample.checkError,'schema')
  assert.equal(state.sample.tables.find(item=>item.name==='friend_pairs').count,null)
  assert.equal((await f.finished(f.post('check').jobId)).reason,'schema')
  f.db.exec("UPDATE admin_state SET identity='stale'")
  await f.open()
  assert.equal(f.service.list().sample.checkError,'path')
  assert.equal((await f.finished(f.post('check').jobId)).reason,'path')
  assert.equal(existsSync(f.dir),false)
})

test('登记指纹失败不得发布，提醒表写满不覆盖完成状态，存储恢复只登记一次',needsBackup,async t=>{
  const f=await fixture(t)
  const first=await f.finished(f.post('backup').jobId)
  assert.equal(first.file,'available')
  f.db.exec(`CREATE TRIGGER refuse_publication BEFORE UPDATE OF fingerprint ON admin_db_jobs
    BEGIN SELECT RAISE(ABORT,'full'); END;
    CREATE TRIGGER refuse_notice BEFORE INSERT ON admin_db_alerts
    BEGIN SELECT RAISE(ABORT,'full'); END;`)
  const bad=await f.finished(f.post('backup').jobId)
  assert.equal(bad.status,'failed')
  assert.equal(bad.reason,'unavailable')
  assert.equal(f.service.alert().jobId,bad.id)
  assert.equal(f.service.alert().lastBackup.id,first.id)
  assert.deepEqual(readdirSync(f.dir),[first.id+'.sqlite'])
  assert.equal(f.calls.length,0)
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM admin_job_audit WHERE phase='completed'").get().n,2)
  f.db.exec('DROP TRIGGER refuse_publication; DROP TRIGGER refuse_notice')
  await f.service.tick()
  await f.open()
  assert.equal(f.calls.length,1)
  assert.equal(f.calls[0].jobId,bad.id)
  assert.equal(f.service.list().lastBackup.id,first.id)
})

test('90 天保留边界、禁用与失败期间不清理，跨午夜重新领取',needsBackup,async t=>{
  const f=await fixture(t)
  f.plan({retentionDays:'90'})
  f.at+=60000
  await f.service.tick()
  const first=f.service.list().lastBackup
  f.at+=89*dayMs
  await f.service.tick()
  assert.equal(f.jobs({type:'cleanup'}).length,0)
  assert.equal(f.jobs({id:first.id})[0].file,'available')
  f.at+=dayMs
  await f.open({reserve:Number.MAX_SAFE_INTEGER})
  assert.equal(f.service.alert().reason,'space')
  assert.equal(f.jobs({id:first.id})[0].file,'available')
  assert.equal(f.jobs({type:'cleanup'}).length,0)
  f.plan({enabled:'0'})
  f.at+=dayMs
  await f.open()
  assert.equal(f.jobs({id:first.id})[0].file,'available')
  const next=f.plan({time:'00:00'}).nextAt
  f.at=next-1
  await f.service.tick()
  assert.equal(f.jobs({type:'backup'}).length,3)
  f.at=next
  await f.service.tick()
  assert.equal(f.jobs({type:'backup'}).length,4)
  assert.equal(f.jobs({id:first.id})[0].file,'removed')
  assert.equal(f.service.alert(),null)
})

test('中途停服保留任务，自身私有半成品在重启放弃，异物不处理',needsBackup,async t=>{
  const f=await fixture(t)
  const {db}=f
  db.exec('CREATE TABLE load(data BLOB); INSERT INTO load VALUES(zeroblob(16777216))')
  const {jobId}=f.post('backup')
  await until(()=>db.prepare('SELECT stage FROM admin_db_jobs WHERE id=?').get(jobId).stage)
  await f.service.close()
  const tmp=join(f.dir,'.stage-'+jobId)
  assert.equal(existsSync(tmp),true)
  const foreign=join(tmp,'unknown.txt')
  writeFileSync(foreign,'keep')
  await f.open()
  assert.equal(f.jobs({id:jobId})[0].status,'interrupted')
  assert.equal(existsSync(join(tmp,'snapshot')),false)
  assert.equal(readFileSync(foreign,'utf8'),'keep')
  assert.equal(f.service.list().lastBackup,null)
  assert.equal(f.calls.length,1)
})
