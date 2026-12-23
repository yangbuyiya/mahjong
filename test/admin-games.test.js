import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { captureSeats, createHistory } from '../server/account/history.js'
import { createGames } from '../server/admin/games.js'
import { metricsStore, dayMs } from '../server/admin/metrics-store.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { FriendSeries } from '../server/series.js'

const midnight=Date.parse('2026-12-22T00:00:00+08:00')
const query=values=>({query:new URLSearchParams(values)})
const list=(games,filter)=>games.list(query(filter))
const read=(games,id,snapshot,filter)=>games.detail(query({...filter,id,snapshot})).game

function fixture(t) {
  const db=openDatabase(':memory:')
  db.exec('CREATE TABLE accounts(uid INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(1),(2),(3),(4),(5)')
  const history=createHistory(db)
  const store=createRoomStore(db,history)
  const metrics=metricsStore(db,midnight-dayMs)
  store.onSettlement=metrics.settlement
  let games
  t.after(()=>{ games?.close(); db.close() })
  return {db,history,store,metrics,start() {
    games?.close()
    return games=createGames({db,rooms:{store}})
  }}
}

function hand(handId,mode='match',uids=[1,2,3,4]) {
  const players=uids.map((uid,i)=>({uid,name:'同名',bot:!uid && i>1,tokenHash:'secret-'+i}))
  const room={handId,round:1,code:'123456',mode,variant:'sichuan',players}
  if (mode==='private') {
    room.series=new FriendSeries()
    players.forEach(p=>room.series.join(p))
    room.series.begin(players)
  }
  room.roster=captureSeats(room)
  room.game={
    phase:'over',variant:'sichuan',reason:'一炮多响',
    players:[8,4,0,-12].map(score=>({score})),
    statement:{
      winners:[{seat:0,type:'hu'},{seat:1,type:'hu'}],
      transfers:[1,2,3].map(from=>({from,seq:7,type:'anGang',to:0})),
    },
  }
  return room
}

test('v2.0.1 个人战绩补录按局去重，中断或回退后续跑，统计与个人战绩不变',async t=>{
  const {db,store,history,metrics,start}=fixture(t)
  // Use the unchanged personal-history writer without the new index hook.
  for (let i=0;i<85;i++) store.save(hand('old'+i,'private'),midnight+i,true)
  const original=history.list(4)
  const stats=metrics.state()
  let games=start()
  assert.deepEqual(list(games).progress,{processed:0,total:340})
  assert.throws(()=>read(games,1,1),{reason:'game_progress'})
  await assert.rejects(games.export({user:{role:'super'}}),{reason:'game_progress'})
  await setImmediate()
  const saved=list(games).progress
  assert.ok(saved.processed>0 && saved.processed<saved.total)
  games=start()
  assert.deepEqual(list(games).progress,saved)
  while (list(games).progress) await setImmediate()
  const {items,total,snapshot}=list(games)
  assert.equal(total,85)
  assert.deepEqual(read(games,items[0].id,snapshot).series,{number:1,index:1,length:4,members:null})
  for (const uid of [1,2,3,4]) assert.equal(list(games,{uid}).total,total)
  assert.equal(list(games,{uid:5}).total,0)
  assert.deepEqual(history.list(4),original)
  assert.equal(history.list(5).stats.count,0)
  assert.deepEqual(metrics.state(),stats)
  assert.deepEqual(list(start()),list(games))
  games.close()
  store.save(hand('rollback'),midnight+100,true)
  games=start()
  assert.equal(list(games).total,86)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM history').get().n,344)
  assert.equal(metrics.state().totalGames,86)
})

test('旧局缺项留空、损坏记录隔离，有冲突的值不推断且不传出私有字段',t=>{
  const {db,store,start}=fixture(t)
  store.save(hand('damaged'),midnight,true)
  store.save(hand('partial','practice',[1,null,null,null]),midnight+1,true)
  store.save(hand('normal'),midnight+2,true)
  db.exec(`
    UPDATE history SET detail='{' WHERE event='damaged' AND seat=0;
    UPDATE history SET detail=json_set(detail,'$.players[0].score',999,
      '$.variant','changsha','$.token','hidden','$.players[3].hand','hidden')
      WHERE event='damaged' AND seat=1;
    UPDATE history SET detail='{}' WHERE event='partial';`)
  const games=start()
  const {items,total,snapshot}=list(games)
  assert.equal(total,3)
  const [normal,partial,damaged]=items.map(item=>read(games,item.id,snapshot))
  assert.equal(normal.anomaly,false)
  assert.equal(normal.players[2].score,0)
  assert.equal(partial.round,null)
  assert.equal(partial.players[0].score,8)
  assert.equal(partial.players[2].score,null)
  assert.equal(partial.players[1].gang,null)
  assert.equal(damaged.anomaly,true)
  assert.equal(damaged.variant,null)
  assert.equal(damaged.players[0].score,null)
  assert.equal(damaged.players[3].score,-12)
  assert.equal(damaged.players[2].uid,3)
  assert.doesNotMatch(JSON.stringify(damaged),/hidden|secret|token|hand|detail|roster|123456/)
  assert.equal(list(games,{variant:'sichuan'}).total,1)
})

test('开局名单冻结，纯游客只有概览，练习与混合桌计入明细，未结算和作废不计',t=>{
  const {store,start,metrics,history}=fixture(t)
  const games=start()
  const room=hand('aborted')
  for (const phase of ['turn','win']) {
    room.game.phase=phase
    store.save(room,midnight)
    assert.equal(list(games).total,0)
  }
  store.remove(room.code)
  assert.equal(metrics.state().totalGames,0)
  const guest=hand('guest','private',[null,null,null,null])
  store.save(guest,midnight,true)
  assert.equal(list(games).total,0)
  assert.throws(()=>read(games,1,0),{reason:'missing'})
  const mixed=hand('mixed','private',[1,null,null,null])
  mixed.players[0]={uid:5,name:'代打',bot:true}
  mixed.series.settle(mixed.round,mixed.game)
  store.save(mixed,midnight+1,true)
  store.save(mixed,midnight+2,true)
  const {items,snapshot}=list(games)
  assert.equal(items.length,1)
  const {players,series}=read(games,items[0].id,snapshot)
  assert.deepEqual(players[0],{uid:1,name:'同名',bot:false,score:8,won:true,hu:'hu',gang:1})
  assert.equal(players[1].hu,'hu')
  assert.equal(players[1].uid,null)
  assert.equal(players[2].bot,true)
  assert.equal(series.members[0].gang,1)
  assert.equal(history.list(1).stats.count,1)
  assert.equal(list(games,{uid:5}).total,0)
  assert.equal(metrics.state().totalGames,2)
  store.save(hand('practice','practice',[5,null,null,null]),midnight+3,true)
  assert.equal(list(games,{mode:'practice',uid:5}).total,1)
  assert.equal(metrics.state().totalGames,3)
})

test('原成员、同名替补及换座互不串分，销房和后续组次不改写早期累计',t=>{
  const {store,start}=fixture(t)
  const games=start(), room=hand('group1','private')
  const series=room.series
  const play=()=>{
    series.settle(room.round,room.game)
    store.save(room,midnight+room.round,true)
    const {items,snapshot}=list(games)
    return read(games,items[0].id,snapshot)
  }
  const next=()=>{
    series.advance()
    room.round++
    room.handId='group'+room.round
    series.begin(room.players)
    room.roster=captureSeats(room)
    return play()
  }
  const first=play()
  const replacement={uid:5,name:'同名',bot:false}
  series.join(replacement)
  room.players[0]=room.players[1]
  room.players[1]=replacement
  const second=next()
  assert.equal(second.series.index,2)
  assert.deepEqual(second.series.members.map(m=>[m.id,m.total]),[[1,8],[2,12],[3,0],[4,-24],[5,4]])
  next()
  next()
  const fifth=next()
  assert.equal(fifth.series.number,2)
  assert.equal(fifth.series.index,1)
  assert.deepEqual(fifth.series.members.map(m=>[m.id,m.total]),[[2,8],[5,4],[3,0],[4,-12]])
  assert.deepEqual(read(games,first.id,fifth.id),first)
  assert.deepEqual(read(games,second.id,fifth.id),second)
})

test('索引或后续统计写入失败，整笔结算与补录游标回滚，重试仅入账一次',t=>{
  const {db,store,start,metrics,history}=fixture(t)
  const games=start()
  const room=hand('retry')
  for (const table of ['admin_game_index','ops_daily_games']) {
    db.exec(`CREATE TRIGGER fault BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'test'); END`)
    assert.throws(()=>store.save(room,midnight,true),/test/)
    db.exec('DROP TRIGGER fault')
    assert.equal(history.list(1).stats.count,0)
    assert.equal(db.prepare('SELECT through FROM admin_game_progress').get().through,0)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM game_settlements').get().n,0)
    assert.equal(list(games).total,0)
    assert.equal(metrics.state().totalGames,0)
  }
  store.save(room,midnight+1,true)
  store.save(room,midnight+2,true)
  assert.equal(list(games).total,1)
  assert.equal(metrics.state().totalGames,1)
  assert.equal(db.prepare('SELECT through FROM admin_game_progress').get().through,4)
})

test('筛选按北京午夜闭开区间，翻页和详情沿用快照，四个座位都能匹配',t=>{
  const {store,start}=fixture(t)
  const games=start()
  const filter={mode:'match',variant:'sichuan',uid:4,from:'2026-12-22',to:'2026-12-22'}
  store.save(hand('before'),midnight-1,true)
  for (let i=0;i<22;i++) store.save(hand('same'+i),midnight,true)
  store.save(hand('last'),midnight+dayMs-1,true)
  store.save(hand('after'),midnight+dayMs,true)
  const {items,snapshot,total}=list(games,filter)
  assert.equal(items[0].endedAt,midnight+dayMs-1)
  assert.equal(items.length,20)
  assert.equal(total,23)
  store.save(hand('during'),midnight+1,true)
  const next=list(games,{...filter,snapshot,page:2})
  assert.equal(next.total,total)
  assert.deepEqual([...items,...next.items].map(i=>i.id),Array.from({length:23},(_,i)=>24-i))
  assert.equal(list(games,filter).total,24)
  for (const uid of [1,2,3,4]) assert.equal(read(games,2,snapshot,{...filter,uid}).id,2)
  assert.throws(()=>read(games,1,snapshot,filter),{reason:'missing'})
  assert.throws(()=>read(games,2,snapshot,{uid:5}),{reason:'missing'})
  assert.throws(()=>read(games,snapshot+1,snapshot),{reason:'missing'})
  for (const invalid of [{page:2},{uid:0},{uid:'1.5'},{variant:'__proto__'},{mode:'not-supported'},
    {from:'2026-02-29'},{from:'2026-12-31',to:'2026-01-01'},{to:''},{snapshot:-1}]) {
    assert.throws(()=>list(games,invalid),{reason:'invalid'})
  }
  assert.throws(()=>list(games,{snapshot:100}),{reason:'game_conflict'})
})
