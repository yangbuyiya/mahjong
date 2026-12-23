import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter,once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { link,mkdtemp,rm,symlink,unlink,writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'
import { storageFault } from '../server/persistence/recovery.js'
import { createRuntimeSettings,verifyRuntime } from '../server/admin/runtime-store.js'
import { createMonitor } from '../server/admin/monitor.js'
import { hostSampler,readSnapshot } from '../server/admin/host-snapshot.js'
import { initialize } from '../server/admin/store.js'
import { openAccounts } from '../server/account/index.js'
import { createServiceMode } from '../server/admin/service-mode.js'

const start=1798000000000
async function folder(t) {
  const dir=await mkdtemp(join(tmpdir(),'mahjong-monitor-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}))
  return dir
}

test('无库、游客和旧版库可重复初始化，已生效的限制及原维护数据不被改写',()=>{
  const baseline=createRuntimeSettings(null)
  const db=new DatabaseSync(':memory:')
  try {
    verifyRuntime(db)
    const first=createRuntimeSettings(db)
    assert.deepEqual(first.read(),baseline.read())
    assert.equal(first.voice().enabled,true)
    assert.deepEqual(createRuntimeSettings(db).read(),first.read())
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='admin_state'").get().n,0)
    db.exec("UPDATE admin_runtime_settings SET revision=2,data='{\"enabled\":false}' WHERE scope='voice'")
    assert.deepEqual(createRuntimeSettings(db).voice(),{enabled:false,version:2,available:true})
    verifyRuntime(db)
    db.exec("DELETE FROM admin_runtime_settings WHERE scope='settings'")
    const corrupt=createRuntimeSettings(db)
    assert.equal(corrupt.read().available,false)
    assert.equal(corrupt.read().matchEnabled,false)
    assert.equal(corrupt.voice().available,true)
    assert.equal(corrupt.voice().enabled,false)
    assert.throws(()=>verifyRuntime(db))
    db.exec("UPDATE admin_runtime_settings SET data='{\"enabled\":1}' WHERE scope='voice'")
    assert.equal(createRuntimeSettings(db).voice().available,false)
    db.exec('DROP TABLE admin_runtime_schema')
    assert.equal(createRuntimeSettings(db).read().available,false)
    assert.equal(createRuntimeSettings(db).voice().enabled,false)
    assert.throws(()=>verifyRuntime(db))
  } finally {db.close()}
})

test('维护模板仅供超级管理员在开放时预填，基于服务器时刻向上取整',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    const mode=createServiceMode({db,now:()=>start+1})
    const runtime=createRuntimeSettings(db)
    const rooms={runtime,rooms:new Map(),queues:[]}
    mode.bind({rooms})
    const list=role=>mode.list({user:{role}})
    assert.deepEqual(list('super').defaults,{message:'',expectedAt:null})
    db.prepare("UPDATE admin_runtime_settings SET data=json_set(data,'$.maintenanceMessage',?,'$.maintenanceMinutes',1) WHERE scope='settings'").run('即将更新')
    rooms.runtime=createRuntimeSettings(db)
    assert.deepEqual(list('super').defaults,{message:'即将更新',expectedAt:Math.ceil((start+1)/60000)*60000+60000})
    assert.equal(list('admin').defaults,undefined)
    assert.equal(mode.publicState().message,'')
    assert.equal(mode.publicState().phase,'open')
  } finally {db.close()}
})

test('可选快照限普通小文件，截断、链接、非法时间、超限和过期不提供伪造读数',async t=>{
  const dir=await folder(t)
  const file=join(dir,'snapshot.json')
  let at=start
  const sampler=hostSampler(()=>at,()=>readSnapshot(file))
  await sampler.poll()
  assert.equal(sampler.host().status,'off')
  const valid={version:1,sampledAt:at,
    host:{cpuPercent:0,cores:4,memoryTotal:100,memoryAvailable:0,load1:2,load5:0,load15:0,
      diskTotal:300,diskAvailable:125,network:'ok',rxBps:0,txBps:20,uptimeSeconds:145,secret:'private'},
    turn:{status:'ok',receivedBytes:0,sentBytes:11,secret:'private'}}
  async function save(obj) {
    await writeFile(file,typeof obj==='string'?obj:JSON.stringify(obj))
    await sampler.poll()
  }
  for(const input of ['{','a'.repeat(16385),{...valid,version:2},{...valid,sampledAt:start+90000}]) {
    await save(input)
    assert.equal(sampler.host().status,'error')
  }
  const other=join(dir,'other')
  await link(file,other)
  await assert.rejects(readSnapshot(file))
  await unlink(other)
  if (process.platform==='win32') await symlink(dir,other,'junction')
  else await symlink(file,other)
  await assert.rejects(readSnapshot(other))
  if (process.platform!=='win32') {
    const fifo=join(dir,'pipe')
    execFileSync('mkfifo',[fifo])
    await assert.rejects(readSnapshot(fifo))
  }
  await save(valid)
  assert.equal(sampler.host().cpuPercent,0)
  assert.equal(sampler.host().rxBps,0)
  assert.equal(sampler.turn().receivedBytes,0)
  assert.doesNotMatch(JSON.stringify([sampler.host(),sampler.turn()]),/private|secret/)
  at+=30000
  assert.equal(sampler.host().status,'ok')
  at++
  assert.equal(sampler.host().status,'stale')
  assert.equal(sampler.turn().status,'stale')
  assert.equal(sampler.turn().receivedBytes,null)
  await save({...valid,sampledAt:at,turn:{status:'reset',receivedBytes:0,sentBytes:0}})
  assert.equal(sampler.turn().status,'reset')
  await save({...valid,sampledAt:at,host:{...valid.host,memoryAvailable:101,rxBps:-1},turn:{status:'ok',sentBytes:2}})
  assert.equal(sampler.host().memoryAvailable,null)
  assert.equal(sampler.host().rxBps,null)
  assert.equal(sampler.host().txBps,20)
  assert.equal(sampler.turn().status,'error')
  await save({...valid,sampledAt:at,turn:{status:'off'}})
  assert.equal(sampler.turn().status,'off')
})

test('游戏进程按单核计算，过期和计数倒退不跨周期，轮询不会重复发起采集',async()=>{
  let at=start,cpu=0,calls=0,finish
  const monitor=createMonitor({now:()=>at,interval:0,sample:()=>({
    elapsedMicros:(at-start)*1000,cpuMicros:cpu,rssBytes:8192,uptimeSeconds:6}),
    read:()=>{calls++;return new Promise(resolve=>{finish=resolve})}})
  assert.equal(monitor.summary().process.cpuPercent,null)
  for (const [delta,percent] of [[5000000,100],[12500000,250],[-500000,null],[0,0]]) {
    at+=5000
    cpu+=delta
    await monitor.poll()
    assert.equal(monitor.summary().process.cpuPercent,percent)
    assert.equal(monitor.summary().process.rssBytes,8192)
  }
  assert.equal(calls,1)
  finish({sampledAt:at,version:1})
  monitor.close()
})

test('连接按结束原因归类，批量存储断线仅一故障，窗口滚动及重启清空',()=>{
  let at=start
  const options={now:()=>at,interval:0,read:async()=>null}
  const m=createMonitor(options)
  function socket(kind='game') {
    const ws=new EventEmitter()
    m.track(ws,kind)
    ws.close=code=>ws.emit('close',code)
    return ws
  }
  const broken=socket()
  broken.emit('error',Error('secret test'))
  broken.close(1006)
  broken.close(1006)
  for (const reason of ['normal','normal','timeout','overflow']) {
    const ws=socket('voice')
    m.mark(ws,reason)
    ws.close(1006)
  }
  const service={monitor:m,sessions:new Map([[1,{ws:socket()}],[2,{ws:socket()}]]),dispose(){}}
  storageFault(service)
  storageFault(service)
  clearTimeout(service.retry)
  m.fault('game')
  const {faults}=m.summary()
  assert.deepEqual(Object.values(faults).map(f=>f.count),[1,2,1,1,2])
  assert.equal(faults.storage.lastAt,start)
  assert.doesNotMatch(JSON.stringify(m.summary()),/secret/)
  at+=3600000
  assert.equal(m.summary().faults.storage.count,0)
  m.fault('game')
  const fresh=createMonitor(options)
  assert.equal(fresh.summary().since,at)
  assert.equal(fresh.summary().faults.game.count,0)
  m.close()
  fresh.close()
})

test('采集停滞时多角色刷新不续期，游戏连接、在线备份、出牌和结算独立进行',{timeout:30000},async t=>{
  const dbPath=join(await folder(t),'mahjong.sqlite')
  let at=start
  const accounts=openAccounts({dbPath,sendCode:async()=>{}})
  initialize(accounts.db,true)
  accounts.db.exec("INSERT INTO accounts VALUES(1,'测试','a@example.test',x'01',x'02',1); INSERT INTO admin_roles VALUES(1,'super',1); UPDATE admin_state SET initialized=1")
  accounts.close()
  let reads=0
  const server=createServer({accounts:{dbPath,now:()=>at,sendCode:async()=>{}},voice:{origin:'http://127.0.0.1'},
    timings:{bot:5,win:5,claim:100},readMonitor:()=>{reads++;return new Promise(()=>{})}})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  const db=new DatabaseSync(dbPath)
  const {digest}=await import('../server/admin/store.js')
  const token='a'.repeat(64)
  let ws
  try {
    db.prepare('INSERT INTO admin_sessions(key,uid,revision,version,issued,active,expires) VALUES(?,1,1,1,?,?,?)').run(digest(token),at,at,at+7200000)
    const staff=[token,'b'.repeat(64),'c'.repeat(64)]
    for(const [uid,role] of [[2,'admin'],[3,'viewer']]) {
      db.prepare("INSERT INTO accounts VALUES(?,'测试',?,x'01',x'02',1)").run(uid,uid+'@example.test')
      db.prepare('INSERT INTO admin_roles VALUES(?,?,1)').run(uid,role)
      db.prepare('INSERT INTO admin_sessions VALUES(?,?,1,1,?,?,?)').run(digest(staff[uid-1]),uid,at,at,at+7200000)
    }
    ws=new WebSocket(url.replace('http','ws')+'/ws',{origin:url})
    const get=async (path,id=token)=>{
      const res=await fetch(url+'/api/admin/'+path,{headers:{origin:url,cookie:'mj_admin_session='+id}})
      assert.equal(res.status,200)
      return res.json()
    }
    await once(ws,'open')
    const welcome=once(ws,'message')
    ws.send(JSON.stringify({type:'hello',name:'游客'}))
    await welcome
    at+=10000
    const poll=()=>Promise.all(staff.flatMap(id=>['voice','monitoring'].map(path=>get(path,id))))
    const [overview,...polls]=await Promise.all([get('overview'),...staff.map(id=>get('monitoring',id))])
    assert.equal(overview.gameConnections,1)
    for (const poll of polls) for (const key of ['onlineAccounts','onlineGuests','gameConnections','voiceConnections']) {
      assert.equal(poll[key],overview[key])
    }
    assert.equal(db.prepare('SELECT active FROM admin_sessions').get().active,start)
    let playing=false,over=false,states=0
    ws.on('message',raw=>{
      const msg=JSON.parse(raw)
      if (msg.type!=='state' || msg.screen!=='game') return
      states++
      if (!playing) ws.send(JSON.stringify({type:'trustee',code:msg.code,round:msg.round,enabled:true}))
      playing=true
      if (msg.game.phase==='over') over=true
    })
    ws.send(JSON.stringify({type:'practice',variant:'hongzhong'}))
    for (let n=0;n<60 && (!playing || (await get('database')).recovering);n++) await wait(25)
    assert.ok(playing)
    const {csrf}=await get('me')
    const res=await fetch(url+'/api/admin/database/backup',{method:'POST',
      headers:{origin:url,cookie:'mj_admin_session='+token,'content-type':'application/json','x-admin-request':'1','x-csrf-token':csrf},
      body:JSON.stringify({requestId:crypto.randomUUID()})})
    assert.equal(res.status,200)
    let backed=false
    for(let n=0;n<120 && (!over || !backed);n++) {
      await poll()
      backed=(await get('database')).lastBackup?.verified
      await wait(60)
    }
    assert.ok(backed && over && states>4)
    assert.equal((await get('overview')).totalGames,1)
    assert.equal(reads,1)
    assert.equal((await fetch(url+'/healthz')).status,200)
    ws.terminate()
    await once(ws,'close')
    let count
    for (let n=0;n<10 && !count;n++) count=(await get('monitoring')).faults.gameConnection.count
    assert.equal(count,1)
  } finally {
    ws?.terminate()
    db.close()
    await new Promise(resolve=>server.close(resolve))
  }
})
