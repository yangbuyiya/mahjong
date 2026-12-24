import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { createHistory } from '../server/account/history.js'
import { createAccess } from '../server/admin/access.js'
import { createGames } from '../server/admin/games.js'
import { operationContext, operations } from '../server/admin/operations.js'
import { digest, initialize, random, transaction } from '../server/admin/store.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'

const end=Date.parse('2026-12-31T23:59:59+08:00')
const route=new Map(operations).get('games/export')

async function fixture(t,count=1) {
  const db=openDatabase(':memory:')
  db.exec(`CREATE TABLE accounts(uid INTEGER PRIMARY KEY,name TEXT,email TEXT,revision INTEGER);
    INSERT INTO accounts VALUES(123456,'玩家','owner@example.test',1),(234567,'访客','other@example.test',1)`)
  const history=createHistory(db),store=createRoomStore(db,history)
  const generation=initialize(db,true)
  const now=()=>end+1000
  const access=createAccess({db,generation,now})
  const token=random()
  db.exec("INSERT INTO admin_roles VALUES(123456,'super',1)")
  db.prepare('INSERT INTO admin_sessions VALUES(?,123456,1,1,?,?,?)').run(digest(token),end,end,end+100000)
  const req={method:'GET',headers:{cookie:'mj_admin_session='+token}}
  const user=access.identify(req)
  req.headers['x-csrf-token']=access.me(req,user).csrf
  req.method='POST'
  const roster={mode:'match',round:2,seats:[
    {uid:234567,name:'=HYPERLINK(1)'},{name:'+foo'},{name:'-formula'},{uid:123456,name:'@bar'},
  ]}
  const game={phase:'over',variant:'hongzhong',reason:'胡牌结算',
    players:[0,4,-2,-2].map(score=>({score})),
    statement:{winners:[{seat:1,type:'zimo',label:'owner@example.test'}],transfers:[]}}
  function save(id,time=end) {
    store.save({roster,game,handId:'event'+id,code:'112233'},time,true)
  }
  transaction(db,()=>{
    for (let i=0;i<count;i++) history.save(roster,game,'event'+i,end)
  })
  const games=createGames({db,rooms:{store}})
  t.after(()=>{ games.close(); db.close() })
  function query() { return games.list({query:new URLSearchParams({uid:123456,mode:'match',variant:'hongzhong'})}) }
  while (query().progress) await setImmediate()
  const {snapshot,total}=query()
  const body={from:'2026-12-01',to:'2026-12-31',uid:'123456',mode:'match',
    variant:'hongzhong',snapshot:String(snapshot),total:String(total)}
  const res=new EventEmitter()
  async function download(overrides={},who=user) {
    return games.export(operationContext(route,{db,access,req,res,user:who,event:{},now,
      body:{...body,requestId:random(),...overrides}}))
  }
  return {db,download,res,save,query}
}

test('超级管理员导出复用快照、组合筛选和数量，逐局脱敏且生成与交付分开审计',async t=>{
  const {db,save,download,res,query}=await fixture(t)
  save(1)
  save(2,end+1000)
  assert.equal(query().total,3)
  const requestId=random()
  const {csv,filename}=await download({requestId})
  assert.equal(filename,'mahjong-2026-12-01-2026-12-31.csv')
  assert.ok(csv.startsWith('\uFEFF结算时间'))
  assert.deepEqual(csv.split('\r\n').slice(1),[
    '"2026-12-31 23:59:59","全球匹配","红中麻将",2,0,"未胡",0,4,"自摸",0,-2,"未胡",0,-2,"未胡",0','',
  ])
  assert.doesNotMatch(csv,/123456|234567|112233|event|example|HYPERLINK|foo|formula|bar/)
  const audit=db.prepare(`SELECT actor,action,result,rows,from_date,to_date,delivered
    FROM admin_audit JOIN admin_operations ON id=audit_id`)
  assert.deepEqual({...audit.get()},{actor:123456,action:'export',result:'success',rows:1,
    from_date:'2026-12-01',to_date:'2026-12-31',delivered:null})
  res.emit('finish')
  assert.equal(audit.get().delivered,1)
  await assert.rejects(download({requestId}),{reason:'duplicate'})
  const {csv:filtered}=await download({snapshot:'3',total:'2'})
  assert.equal(filtered.split('\r\n').length,4)
  for (const changed of [{uid:'9'},{variant:'sichuan'},{mode:'practice'},{total:'2'}]) {
    await assert.rejects(download(changed),{reason:'game_conflict'})
  }
})

test('异常文本不能成为公式，旧局未记录项置空，真实零分与负分保留',async t=>{
  const {db,download}=await fixture(t)
  db.exec(`UPDATE history SET detail=json_set(detail,'$.players[1].hu',' =NOW()',
    '$.players[1].gang','+1','$.players[2].score','-1+2','$.players[2].hu','@sum()')`)
  const {csv}=await download()
  assert.equal(csv.split('\r\n')[1],
    '"2026-12-31 23:59:59","全球匹配","红中麻将",2,0,"未胡",0,4,,,,"未胡",0,-2,"未胡",0')
})

test('31 天与 5,000 局均可完整导出，超限、无日期或无结果不生成部分文件',async t=>{
  const {download,save,db}=await fixture(t,5000)
  save(5000)
  for (const invalid of [{from:''},{to:''},{from:'2026-11-30'},{total:'0'},
    {snapshot:'5001',total:'5001'},{snapshot:'5001',total:'5000'}]) {
    await assert.rejects(download(invalid),{reason:'export_limit'})
  }
  const {csv}=await download()
  assert.equal(csv.split('\r\n').length,5002)
  assert.equal(db.prepare('SELECT rows FROM admin_operations').get().rows,5000)
})

test('越权、生成中实际撤权和审计写入失败均无文件及成功记录',async t=>{
  const {db,download,res}=await fixture(t,100)
  assert.deepEqual(route.roles,['super'])
  for (const role of ['admin','viewer']) {
    await assert.rejects(download({},{uid:123456,role}),{reason:'forbidden'})
  }
  db.exec("CREATE TRIGGER fault BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT,'fault'); END")
  await assert.rejects(download(),/fault/)
  db.exec('DROP TRIGGER fault')
  const inFlight=download()
  await setImmediate()
  db.exec('DELETE FROM admin_roles')
  await assert.rejects(inFlight,{reason:'unauthorized'})
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_audit').get().n,0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM admin_operations').get().n,0)
  assert.equal(res.listenerCount('finish'),0)
})
