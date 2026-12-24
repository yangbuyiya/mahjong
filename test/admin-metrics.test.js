import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { createAuth } from '../server/account/auth.js'
import { captureSeats, createHistory } from '../server/account/history.js'
import { createGame } from '../server/game.js'
import { createMetrics } from '../server/admin/metrics.js'
import { createAdmin } from '../server/admin/index.js'
import { digest, random } from '../server/admin/store.js'
import { dayMs } from '../server/admin/metrics-store.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { Rooms } from '../server/rooms.js'

const midnight = Date.parse('2026-12-22T00:00:00+08:00')

function fixture(t,seed) {
  const db = openDatabase(':memory:')
  const hub = {clients:new Set()}
  let metrics, revoked=0
  const accounts = {db,auth:createAuth({db,onRevoke:()=>revoked++})}
  const rooms = new Rooms(null,accounts,createRoomStore(db,createHistory(db)))
  seed?.(db)
  function restart() {
    metrics?.close()
    metrics = createMetrics({db,rooms,hub,accounts})
    return metrics
  }
  t.after(()=>{
    metrics?.close()
    rooms.dispose()
    accounts.auth.close()
    db.close()
  })
  function join(uid,accountKey,token) {
    const ws = Object.assign(new EventEmitter(),{readyState:1,accountKey})
    hub.clients.add(ws)
    ws.close=()=>{ws.readyState=3; ws.emit('close'); hub.clients.delete(ws)}
    ws.send=payload=>{
      const msg=JSON.parse(payload)
      if (msg.type==='welcome') ws.token=msg.token
    }
    ws.post=(type,fields)=>ws.emit('message',JSON.stringify({type,...fields}))
    rooms.attach(ws,null,true,uid ? {uid,name:'甲'} : null)
    ws.post('hello',{token})
    return ws
  }
  return {db,rooms,hub,metrics:restart(),restart,join,revoked:()=>revoked}
}

test('存量数据库只带入当天的可核实结算，重启不重复，缺失与零值分开',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight+100})
  const {restart,db}=fixture(t,db=>{
    db.exec("INSERT INTO accounts VALUES(1,'原用户','old@example.com',X'00',X'00',1)")
    const add = db.prepare('INSERT INTO game_settlements VALUES(?,?)')
    for (const time of [midnight-1,midnight,midnight+5]) add.run(String(time),time)
  })
  const metrics = restart()
  const view = metrics.overview()
  assert.equal(view.registered,1)
  assert.equal(view.todayGames,2)
  assert.equal(view.todayBaseline,2)
  assert.equal(view.totalGames,0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ops_account_activity').get().n,0)
  t.mock.timers.tick(dayMs)
  t.mock.timers.tick(dayMs)
  const trend = metrics.trends(7)
  assert.equal(trend.timezone,'Asia/Shanghai')
  assert.equal(trend.startedAt,midnight+100)
  assert.equal(trend.classifiedGames,0)
  assert.equal(trend.avgDurationMs,null)
  assert.equal(trend.from,'2026-12-18')
  assert.equal(trend.to,'2026-12-24')
  assert.deepEqual(trend.series.slice(-4).map(d=>[d.coverage,d.games,d.registered,d.active]),[
    ['missing',null,null,null],['partial',2,0,0],['complete',0,0,0],['partial',0,0,0],
  ])
  assert.equal(metrics.trends(30).series.length,30)
  const after = restart().trends(30)
  assert.equal(after.startedAt,midnight+100)
  assert.equal(after.hasGaps,true)
  assert.equal(after.series.at(-3).games,2)
})

test('真实注册、密码登录与重置共用事务，后台验证不记游戏登录，写入失败回滚',async t=>{
  let clock=midnight+100, code
  const db=openDatabase(':memory:')
  const now=()=>clock
  const email='metrics@example.com',password='testing-login-42'
  const auth=createAuth({db,now,sendCode:async mail=>{code=mail.code},onActivity:(...args)=>metrics.accountActivity(...args)})
  const rooms=new Rooms(null,null,createRoomStore(db))
  const metrics=createMetrics({db,rooms,now})
  t.after(()=>{metrics.close();rooms.dispose();auth.close();db.close()})
  async function request(action,fields,status=200) {
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({email,...fields}))]),{
      method:'POST',url:'/api/account/'+action,socket:{remoteAddress:'127.0.0.1'},
      headers:{host:'localhost',origin:'http://localhost','content-type':'application/json'},
    })
    const res={statusCode:200,setHeader(){},end(body){this.body=body}}
    await auth.handle(req,res)
    assert.equal(res.statusCode,status,res.body)
  }
  await request('code',{purpose:'register'})
  await request('register',{name:'测试',code,password})
  const today=()=>metrics.trends(7).series.at(-1)
  assert.equal(today().registered,1)
  assert.equal(today().logins,0)
  await auth.verifyPassword(email,password)
  assert.equal(today().logins,0)
  await request('login',{password})
  clock+=100
  await request('login',{password})
  assert.equal(today().logins,1)
  assert.equal(db.prepare('SELECT last_login_at AS t FROM ops_account_activity').get().t,clock)
  clock+=dayMs
  await request('code',{purpose:'reset'})
  const changed=password+'xyz'
  await request('reset',{code,password:changed})
  db.exec("CREATE TRIGGER full BEFORE UPDATE OF logins ON ops_days BEGIN SELECT RAISE(ABORT,'full'); END")
  await request('login',{password:changed},503)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_sessions').get().n,0)
  assert.equal(db.prepare('SELECT last_login_at AS t FROM ops_account_activity').get().t,clock-dayMs)
  db.exec('DROP TRIGGER full')
  await request('login',{password:changed})
  assert.equal(today().logins,1)
  assert.equal(today().registered,0)
  assert.equal(today().active,0)
})

test('独立观察游戏连接、多端在线、排队、游客保座和重连，查询不撤销游戏会话',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight})
  const {db,rooms,metrics,join,revoked}=fixture(t,db=>{
    db.exec("INSERT INTO accounts VALUES(3,'甲','a@example.com',X'01',X'02',1)")
    for (const key of ['a','b']) db.prepare('INSERT INTO account_sessions VALUES(?,3,?)').run(key,midnight+100)
  })
  const first=join(3,'a'), second=join(3,'b'), guest=join()
  rooms.voice={hub:{clients:new Set([{readyState:1},{readyState:3}])},reset(){},revoke(){}}
  const counts=()=>{
    const v=metrics.overview()
    return [v.onlineAccounts,v.onlineGuests,v.gameConnections,v.voiceConnections,v.queued,v.activeRooms]
  }
  assert.deepEqual(counts(),[1,1,3,1,0,0])
  first.post('match',{variant:'sichuan'})
  assert.deepEqual(counts(),[1,1,3,1,1,0])
  first.close()
  guest.post('practice',{variant:'sichuan'})
  assert.deepEqual(counts(),[1,1,2,1,0,1])
  const newer=join(null,null,guest.token)
  assert.equal(guest.readyState,3)
  assert.deepEqual(counts(),[1,1,2,1,0,1])
  newer.close()
  assert.equal(rooms.rooms.size,1)
  assert.deepEqual(counts(),[1,0,1,1,0,0])
  t.mock.timers.tick(101)
  assert.deepEqual(counts(),[0,0,1,1,0,0])
  assert.equal(second.readyState,1)
  assert.equal(revoked(),0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_sessions').get().n,2)
  const row=metrics.trends(7).series.at(-1)
  assert.deepEqual([row.peak,row.active],[2,1])
})

test('后台无人访问仍记录峰值，跨午夜归日并清理近期去重标识',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight+dayMs-10})
  const {db,join,metrics}=fixture(t,db=>{
    db.exec("INSERT INTO accounts VALUES(3,'甲','a@example.com',X'01',X'02',1)")
    for (const key of ['a','b']) db.prepare('INSERT INTO account_sessions VALUES(?,3,?)').run(key,midnight+5*dayMs)
  })
  join(3,'a')
  join(3,'b')
  join()
  t.mock.timers.tick(10)
  const guest=join()
  guest.close()
  t.mock.timers.tick(dayMs)
  const days=metrics.trends(7).series.slice(-3)
  assert.deepEqual(days.map(d=>[d.active,d.logins,d.peak]),[[1,0,2],[1,0,3],[1,0,2]])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ops_daily_accounts').get().n,2)
})

test('非关键在线采集故障不打断真人游戏，恢复后可见统计缺口',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight})
  const {db,join,metrics}=fixture(t)
  const log=t.mock.method(console,'error',()=>{})
  db.exec("CREATE TRIGGER full BEFORE UPDATE OF peak ON ops_days BEGIN SELECT RAISE(ABORT,'full'); END")
  const a=join()
  assert.equal(metrics.overview().onlineGuests,1)
  assert.equal(metrics.overview().hasGaps,true)
  assert.equal(log.mock.calls.length,1)
  db.exec('DROP TRIGGER full')
  a.post('create',{variant:'sichuan'})
  t.mock.timers.tick(60000)
  assert.equal(metrics.overview().activeRooms,1)
  assert.equal(metrics.trends(7).series.at(-1).peak,1)
  assert.equal(metrics.trends(7).hasGaps,true)
})

function hand(id,variant,mode,started,registered=false) {
  const game=createGame(variant)
  game.phase='over'
  const players=Array.from({length:4},(_,i)=>({name:'玩家'+i,uid:registered?i+1:undefined}))
  const room={code:'123456',handId:id,game,players,mode,round:1}
  if (started!=null) Object.assign(room,{playedMs:0,playingSince:started})
  return {...room,roster:captureSeats(room)}
}

test('四家战绩、纯游客、未完成对局和练习按单局计，清理短期标记不影响累计',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight})
  const {rooms:{store},metrics,db}=fixture(t,db=>{
    const add=db.prepare("INSERT INTO accounts VALUES(?,? ,?,X'00',X'00',1)")
    for (let i=1;i<=4;i++) add.run(i,'甲'+i,i+'@example.com')
  })
  const a=hand('1','sichuan','private',midnight-1000,true)
  const b=hand('2','hongzhong','match',midnight-3000)
  const unfinished=hand('3','sichuan','match',midnight)
  unfinished.game.phase='turn'
  store.save(a,Date.now(),true)
  store.save(a,Date.now(),true)
  store.save(b,Date.now(),true)
  store.save(unfinished,Date.now(),true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM history').get().n,4)
  assert.equal(metrics.overview().todayGames,2)
  const first=metrics.trends(7)
  assert.equal(first.avgDurationMs,2000)
  assert.equal(first.variants.sichuan/first.classifiedGames,0.5)
  assert.equal(first.variants.hongzhong/first.classifiedGames,0.5)
  for (let i=0;i<8;i++) t.mock.timers.tick(dayMs)
  store.save(hand('4','changsha','practice',Date.now()-8000),Date.now(),true)
  store.save(hand('5','changsha','practice'),Date.now(),true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_settlements').get().n,2)
  const week=metrics.trends(7), month=metrics.trends(30)
  assert.equal(week.classifiedGames,2)
  assert.equal(week.durationSamples,1)
  assert.equal(week.avgDurationMs,8000)
  assert.equal(month.classifiedGames,4)
  assert.equal(month.totalGames,4)
  assert.equal(month.durationSamples,3)
  assert.equal(month.avgDurationMs,4000)
  assert.equal(month.series.at(-9).avgDurationMs,2000)
  assert.equal(month.series.at(-1).games,2)
  assert.equal(month.series.at(-1).avgDurationMs,8000)
})

test('跨北京时间午夜只计结算日，统计写失败不能提交半局',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight-1000})
  const {rooms:{store},metrics,db}=fixture(t)
  const a=hand('跨日','hongzhong','private',Date.now())
  t.mock.timers.tick(2000)
  db.exec("CREATE TRIGGER failed BEFORE UPDATE OF total_games ON ops_state BEGIN SELECT RAISE(ABORT,'failed'); END")
  assert.throws(()=>store.save(a,Date.now(),true),/failed/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_settlements').get().n,0)
  assert.equal(metrics.overview().todayGames,0)
  db.exec('DROP TRIGGER failed')
  store.save(a,Date.now(),true)
  const {series}=metrics.trends(7)
  assert.equal(series.at(-2).games,0)
  assert.equal(series.at(-1).games,1)
  assert.equal(series.at(-1).avgDurationMs,2000)
})

test('非法区间、服务降级和查询故障都不得伪装成零数据',t=>{
  const {rooms,metrics,db}=fixture(t)
  for (const days of [0,8,31,'7',NaN,null,undefined]) assert.throws(()=>metrics.trends(days),RangeError)
  rooms.failed=true
  assert.equal(metrics.overview().service,'unavailable')
  db.exec('DROP TABLE ops_daily_games')
  assert.throws(()=>metrics.trends(7))
  assert.throws(()=>metrics.overview())
})

test('统计初始化异常不遗留采集回调，账号库仍可写入且游戏能结算',t=>{
  const db=openDatabase(':memory:')
  const auth=createAuth({db})
  const rooms=new Rooms(null,null,createRoomStore(db))
  t.after(()=>{rooms.dispose();auth.close();db.close()})
  db.exec('CREATE TABLE ops_state(id INTEGER PRIMARY KEY)')
  assert.throws(()=>createMetrics({db,rooms}))
  assert.equal(rooms.onMetricsJoin,undefined)
  assert.equal(rooms.store.onSettlement,undefined)
  db.exec("INSERT INTO accounts VALUES(1,'甲','a@example.com',X'00',X'00',1)")
  rooms.store.save(hand('1','sichuan','practice',Date.now()),Date.now(),true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_settlements').get().n,1)
})

test('后台概览与趋势 HTTP 只读查询，非法范围返回 400，查询故障只返回 503 提示',async t=>{
  const {rooms,metrics,db}=fixture(t,db=>{
    db.exec("INSERT INTO accounts VALUES(1,'甲','private@example.com',X'01',X'02',1)")
  })
  const admin=createAdmin({accounts:rooms.accounts,db,metrics})
  const token=random(), time=Date.now()
  db.exec("UPDATE admin_state SET initialized=1; INSERT INTO admin_roles VALUES(1,'viewer',1)")
  db.prepare('INSERT INTO admin_sessions VALUES(?,1,1,1,?,?,?)').run(digest(token),time,time,time+60000)
  const server=createServer(admin.handle)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  async function query(path,status) {
    const res=await fetch(origin+'/api/admin/'+path,{headers:{origin,cookie:'mj_admin_session='+token}})
    assert.equal(res.status,status)
    assert.equal(res.headers.get('cache-control'),'no-store')
    const data=await res.json()
    assert.doesNotMatch(JSON.stringify(data),/private@example|ops_daily|sqlite|SELECT/i)
    if (!res.ok) assert.deepEqual(Object.keys(data),['error'])
    return data
  }
  try {
    const now=await query('overview',200)
    assert.equal(now.registered,1)
    assert.equal(now.onlineAccounts,0)
    assert.equal(now.database,'ok')
    for (const days of [7,30]) assert.equal((await query('trends?days='+days,200)).series.length,days)
    for (const param of ['','?days=8','?days=07','?days=7&days=30','?days=7&from=0']) await query('trends'+param,400)
    db.exec('DROP TABLE ops_daily_games')
    await query('overview',503)
    await query('trends?days=7',503)
  } finally {
    await new Promise(resolve=>server.close(resolve))
    admin.close()
  }
})
