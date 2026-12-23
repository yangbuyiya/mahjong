import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { captureSeats, createHistory } from '../server/account/history.js'
import { metricsStore } from '../server/admin/metrics-store.js'
import { act, autoAction, createGame, view } from '../server/game.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { FriendSeries } from '../server/series.js'
import { createWinWindow } from '../server/win-window.js'

function storage(t) {
  const dir = mkdtempSync(join(tmpdir(),'mj-store-'))
  const file = join(dir,'games.sqlite')
  let db
  t.after(()=>{
    db?.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return () => {
    db?.close()
    db = openDatabase(file)
    return db
  }
}

function table(code='123456') {
  const players = [
    {name:'南风',tokenHash:code+'-one',token:'private-seat',ws:{cookie:'private-cookie'}},
    {name:'南风',tokenHash:code+'-two',trustee:true,trusteeAt:1750},
    {name:'北风',tokenHash:code+'-three'},
    {name:'青城',bot:true,filler:true},
  ]
  const series = new FriendSeries()
  for (const p of players) series.join(p)
  series.begin(players)
  return {code,mode:'private',round:1,variant:'sichuan',players,series,host:players[1],
    game:createGame(),handId:'hand-'+code,id:'step-'+code,deadline:5000,botAt:1600}
}

test('磁盘 WAL 重开后恢复私有选择、组内引用和相对计时，只保存座位凭据摘要',t=>{
  const reopen = storage(t)
  const db = reopen()
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal')
  const room = table()
  room.timer = room
  room.players[0].room = room
  room.players[1].nextReady = true
  act(room.game,0,autoAction(room.game,0))
  const store = createRoomStore(db)
  store.save(room,1000)
  assert.doesNotMatch(db.prepare('SELECT seats FROM game_seats').get().seats,/private-|cookie|"ws"|"token"/)
  const [back] = createRoomStore(reopen()).load(90000)
  assert.equal(back.deadline,94000)
  assert.equal(back.botAt,90600)
  assert.equal(back.host,back.players[1])
  assert.equal(back.host.trusteeAt,90750)
  assert.ok(back.host.trustee && back.host.nextReady)
  assert.equal(back.players[0].room,back)
  assert.equal(back.players[0].tokenHash,room.players[0].tokenHash)
  assert.equal(back.players[3].filler,true)
  assert.deepEqual(back.game,room.game)
  assert.equal(view(back.game,0).options,null)
  for (let i=1;i<4;i++) act(back.game,i,autoAction(back.game,i))
  assert.equal(back.game.phase,'lack')
})

test('恢复定缺、抢杠选择和胡牌窗口时不重复处理选择与支付',t=>{
  const db = storage(t)()
  const store = createRoomStore(db)
  const room = table()
  const g = room.game
  for (let i=0;i<4;i++) act(g,i,autoAction(g,i))
  act(g,0,{type:'lack',suit:2})
  store.save(room,1000)
  assert.deepEqual(store.load(2000)[0].game,g)
  g.phase='claim'
  g.robKong=true
  g.last={seat:3,tile:0}
  g.players[1].choice={type:'hu'}
  store.save(room,1100)
  assert.deepEqual(store.load(2000)[0].game,g)
  g.phase='win'
  g.step++
  g.call={seq:19,type:'qiangganghu'}
  g.win={seq:19,type:'qiangganghu',from:3,tile:0,winners:[1],deltas:[0,2,0,-2]}
  g.players[1].score=2
  g.players[3].score=-2
  room.winWindow=createWinWindow(room.round,g.step,2500)
  room.deadline=room.botAt=null
  store.save(room,4100)
  const [back]=store.load(15000)
  assert.deepEqual(back.game,g)
  assert.equal(back.deadline,null)
  assert.equal(back.winWindow.remaining(15000),400)
  assert.ok(back.winWindow.matches(back.round,back.game))
})

test('终局事务失败保留旧局，重试与重启不重复计分或战绩，销房级联清除快照',t=>{
  const reopen = storage(t)
  const db = reopen()
  db.exec('CREATE TABLE accounts(uid INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(8),(9)')
  const history = createHistory(db)
  const store = createRoomStore(db,history)
  const metrics = metricsStore(db,100)
  store.onSettlement = metrics.settlement
  const room = table()
  room.players[0].uid=8
  room.players[1].uid=9
  room.roster=captureSeats(room)
  room.players[0]={bot:true,name:'南风',memberId:1}
  store.save(room,1000)
  const g=room.game
  g.phase='over'
  g.players[0].score=2
  g.players[1].score=-2
  room.series.settle(1,g)
  db.exec("CREATE TRIGGER full BEFORE UPDATE ON game_snapshots BEGIN SELECT RAISE(ABORT,'full'); END")
  assert.throws(()=>store.save(room,2000),/full/)
  assert.equal(store.load()[0].game.phase,'exchange')
  assert.equal(history.list(8).stats.count,0)
  assert.equal(metrics.state().totalGames,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM game_settlements').get().n,0)
  db.exec('DROP TRIGGER full')
  store.save(room,3000)
  const again = reopen()
  const records = createHistory(again)
  const restarted = createRoomStore(again,records)
  const restoredMetrics = metricsStore(again,4000)
  restarted.onSettlement = restoredMetrics.settlement
  const [back]=restarted.load()
  back.series.settle(back.round,back.game)
  const report=back.series.view(back.players,true)
  assert.equal(report.history.length,1)
  assert.deepEqual(report.members.map(m=>m.total),[2,-2,0,0])
  restarted.save(back,5000,true)
  assert.equal(restoredMetrics.state().totalGames,1)
  assert.equal(restoredMetrics.games(0,0)[0].duration_samples,0)
  assert.deepEqual(restarted.load(),[])
  for (const uid of [8,9]) {
    const result=records.list(uid)
    assert.equal(result.stats.count,1)
    assert.equal(result.items[0].endedAt,3000)
  }
  for (const name of ['game_rooms','game_seats','game_snapshots','game_series']) {
    assert.equal(again.prepare('SELECT count(*) AS n FROM '+name).get().n,0)
  }
})

test('开局时长从快照累计，停机和结算后等待均不计入，旧快照不推算',t=>{
  const db=storage(t)()
  const store=createRoomStore(db)
  const room=table()
  room.playedMs=0
  room.playingSince=1000
  store.save(room,1500)
  store.save(room,1800)
  const [restored]=store.load(100000)
  assert.equal(restored.playedMs,800)
  restored.game.phase='over'
  store.save(restored,100900)
  store.save(restored,108000)
  const [finished]=store.load(200000)
  assert.equal(finished.playedMs,1700)
  assert.equal(finished.playingSince,undefined)
  store.remove(room.code)
  store.save(table(),3000)
  const [old]=store.load(5000)
  assert.equal(old.playedMs,undefined)
  old.game.phase='over'
  store.save(old,8000)
  assert.equal(store.load(9000)[0].playedMs,undefined)
})

test('原房后继房主、等朋友和下一组约定保留，换人后不继承原成员累计',t=>{
  const store=createRoomStore(storage(t)())
  const room=table()
  room.series.length=1
  room.host=null
  room.successors=new Set(room.players.slice(0,2))
  room.game.phase='over'
  room.series.settle(1,room.game)
  assert.ok(room.series.configure({length:8,seconds:30},room))
  room.waitFriends=true
  store.save(room)
  const [back]=store.load()
  assert.equal(back.host,null)
  assert.ok(back.successors.has(back.players[1]))
  assert.ok(back.waitFriends)
  back.series.advance()
  back.players.pop()
  back.game=null
  back.round++
  store.save(back)
  const [waiting]=store.load()
  assert.ok(!waiting.game && !waiting.handId)
  assert.equal(waiting.series.length,8)
  assert.equal(waiting.series.seconds,30)
  const player={name:'新人'}
  waiting.series.join(player)
  assert.equal(player.memberId,5)
  store.remove(room.code)
  assert.deepEqual(store.load(),[])
})

test('损坏或未知快照拒绝恢复且不输出私有内容',t=>{
  const db=storage(t)()
  const store=createRoomStore(db)
  store.save(table())
  db.exec('DELETE FROM game_snapshots')
  assert.throws(()=>store.load(),/无法读取/)
  store.save(table())
  for (const info of ['private-data','{"version":999}']) {
    db.prepare('UPDATE game_rooms SET info=?').run(info)
    assert.throws(()=>store.load(),{message:'无法读取已保存的牌局，请保留数据库并检查版本及备份'})
  }
})

test('多桌轮流更新后仍各有一份最新快照',async t=>{
  const store=createRoomStore(storage(t)())
  const rooms=Array.from({length:16},(_,i)=>table(String(100000+i)))
  const loop=monitorEventLoopDelay({resolution:1})
  loop.enable()
  t.after(()=>loop.disable())
  const samples=[]
  for(let round=0;round<20;round++) {
    for(const room of rooms) {
      room.game.step++
      const start=performance.now()
      store.save(room)
      samples.push(performance.now()-start)
      await setImmediate()
    }
  }
  const restored=store.load()
  assert.equal(restored.length,16)
  assert.ok(restored.every(r=>r.game.step===21))
  samples.sort((a,b)=>a-b)
  const avg=samples.reduce((a,b)=>a+b,0)/samples.length
  t.diagnostic('16 桌 320 次独立磁盘事务，单次平均 '+avg.toFixed(2)+' ms，P95 '+samples[303].toFixed(2)+
    ' ms，事件循环延迟 P95 '+(loop.percentile(95)/1e6).toFixed(2)+' ms')
})
