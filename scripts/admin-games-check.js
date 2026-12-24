// Isolated v2.0.1 history upgrade rehearsal. No server, account or database path
// is accepted from the environment or command line.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { createHistory } from '../server/account/history.js'
import { createAccess } from '../server/admin/access.js'
import { createGames, gameFilter } from '../server/admin/games.js'
import { operationContext, operations } from '../server/admin/operations.js'
import { digest, initialize, random, transaction } from '../server/admin/store.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { Rooms } from '../server/rooms.js'

const first=Date.parse('2026-12-01T00:00:00+08:00')
const samples=20000
const ms=value=>Number(value.toFixed(2))
function stats(values) {
  assert.ok(values.length>0)
  const sorted=[...values].sort((a,b)=>a-b)
  return {count:sorted.length,p95Ms:ms(sorted[Math.ceil(sorted.length*0.95)-1]),maxMs:ms(sorted.at(-1))}
}

function seed(db) {
  db.exec(`CREATE TABLE accounts(uid INTEGER PRIMARY KEY,name TEXT,email TEXT,revision INTEGER);
    WITH RECURSIVE players(uid) AS (VALUES(1) UNION ALL SELECT uid+1 FROM players WHERE uid<4000)
    INSERT INTO accounts SELECT uid,'测试'||uid,uid||'@example.test',1 FROM players`)
  const history=createHistory(db)
  const game={phase:'over',reason:'胡牌结算',players:[12,-4,-4,-4].map(score=>({score})),
    statement:{winners:[{seat:0,type:'zimo',label:'平胡'}],transfers:[]}}
  transaction(db,()=>{
    for (let i=0;i<samples;i++) {
      const seats=[1,2,3,4].map(offset=>{
        const uid=(i%1000)*4+offset
        return {uid,name:'测试'+uid,bot:false}
      })
      game.variant=['sichuan','changsha','hongzhong'][i%3]
      const roster=i%2 ? {mode:'match',round:1,seats} :
        {mode:'private',round:1,seats,series:{number:1,index:1,length:4}}
      history.save(roster,game,random(16),first+Math.floor(i/5000)*86400000+(i%5000)*1000)
    }
  })
  return createRoomStore(db,history)
}

function session(db) {
  const generation=initialize(db,true)
  const access=createAccess({db,generation,now:Date.now})
  const key=random(),now=Date.now()
  db.exec("INSERT INTO admin_roles VALUES(1,'super',1)")
  db.prepare('INSERT INTO admin_sessions VALUES(?,1,1,1,?,?,?)').run(digest(key),now,now,now+3600000)
  const req={method:'GET',headers:{cookie:'mj_admin_session='+key}}
  const user=access.identify(req)
  const post={method:'POST',headers:{...req.headers,'x-csrf-token':access.me(req,user).csrf}}
  const route=new Map(operations).get('games/export')
  return {
    check:()=>assert.equal(access.identify(req).uid,1),
    context:body=>operationContext(route,{req:post,res:new EventEmitter(),user,access,body,event:{},db,now:Date.now}),
  }
}

// A real practice table uses the same SQLite handle and event loop. Bot,
// claim and human deadlines coincide, so the due instant is unambiguous.
function observe(rooms,admin) {
  const period=10
  const ws=Object.assign(new EventEmitter(),{readyState:1,send(){},close(){assert.fail('练习连接关闭')}})
  rooms.attach(ws)
  const send=msg=>ws.emit('message',JSON.stringify(msg))
  send({type:'hello',name:'练习'})
  let delays=[],checks=[],last=performance.now()
  const advance=rooms.advance.bind(rooms)
  rooms.advance=(room,window)=>{
    delays.push(Math.max(0,Date.now()-(window?.endsAt ?? room.deadline)))
    advance(room,window)
    if (room.game?.phase==='over') send({type:'again',code:room.code,round:room.round})
  }
  send({type:'practice',variant:'hongzhong'})
  const timer=setInterval(()=>{
    admin.check()
    checks.push(Math.max(0,performance.now()-last-period))
    last=performance.now()
  },period)
  return {
    report() {
      assert.ok(!rooms.failed && rooms.rooms.size===1)
      const result={gameDelay:stats(delays),sessionDelay:stats(checks)}
      delays=[]; checks=[]
      return result
    },
    close:()=>clearInterval(timer),
  }
}

async function queries(db,games,query,snapshot) {
  const {where,args}=gameFilter(query,snapshot)
  const plan=db.prepare(`EXPLAIN QUERY PLAN SELECT id,ended,mode,variant,round,reason,anomaly
    ${where} ORDER BY ended DESC,id DESC LIMIT 20`).all(...args).map(r=>r.detail)
  const durations=[]
  for (let i=0;i<20;i++) {
    await setImmediate()
    const start=performance.now()
    const result=games.list({query})
    durations.push(performance.now()-start)
    assert.ok(result.items.length>0)
  }
  return {plan,...stats(durations)}
}

const folder=mkdtempSync(join(tmpdir(),'mahjong-games-check-'))
const file=join(folder,'sample.sqlite')
let rooms,games,observer,db
try {
  db=openDatabase(file)
  const store=seed(db)
  const admin=session(db)
  rooms=new Rooms({turn:10,bot:10,claim:10,win:10},null,store)
  const output={platform:process.platform,node:process.version,sqlite:process.versions.sqlite,
    games:samples,players:4000,historyRows:db.prepare('SELECT COUNT(*) n FROM history').get().n}
  const start=performance.now()
  games=createGames({db,rooms})
  output.installMs=ms(performance.now()-start)
  observer=observe(rooms,admin)
  const query=new URLSearchParams()
  const begin=performance.now()
  const progress=()=>games.list({query}).progress
  while (progress()?.processed<10000) await setImmediate()
  const saved=progress()
  games.close()
  games=createGames({db,rooms})
  assert.deepEqual(progress(),saved)
  output.resume=saved
  while (progress()) await setImmediate()
  output.backfill={ms:ms(performance.now()-begin),...observer.report()}
  const {snapshot,total}=games.list({query})
  assert.equal(total,samples)
  const day={from:'2026-12-04',to:'2026-12-04'}
  for (const [key,filter] of Object.entries({all:{},day,player:{uid:'4'},
    combined:{...day,uid:'4',mode:'private',variant:'sichuan'}})) {
    output[key]=await queries(db,games,new URLSearchParams(filter),snapshot)
  }
  await setTimeout(15)
  output.lists=observer.report()
  const body={...day,uid:'',variant:'',mode:'',total:'5000',snapshot:String(snapshot),requestId:random()}
  const started=performance.now()
  const {csv}=await games.export(admin.context(body))
  output.export={ms:ms(performance.now()-started),bytes:Buffer.byteLength(csv),...observer.report()}
  assert.equal(csv.split('\r\n').length,5002)
  assert.equal(db.prepare('SELECT rows FROM admin_operations').get().rows,5000)
  console.log(JSON.stringify(output,null,2))
} finally {
  observer?.close()
  games?.close()
  rooms?.dispose()
  db?.close()
  for (const suffix of ['','-wal','-shm']) rmSync(file+suffix,{force:true})
  rmdirSync(folder)
}
