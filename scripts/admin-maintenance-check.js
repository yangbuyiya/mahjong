// Loopback only. Neither an existing database nor SMTP settings can be supplied.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { WebSocket, WebSocketServer } from 'ws'
import { openAccounts } from '../server/account/index.js'
import { createAccess } from '../server/admin/access.js'
import { createDatabase } from '../server/admin/database.js'
import { createMail } from '../server/admin/mail.js'
import { initJobAudit } from '../server/admin/job-audit.js'
import { metricsStore } from '../server/admin/metrics-store.js'
import { maintenance, operationContext } from '../server/admin/operations.js'
import { installPlayers } from '../server/admin/players-store.js'
import { digest, initialize, random, transaction } from '../server/admin/store.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { Rooms } from '../server/rooms.js'

const games=20000, players=4000
const folder=mkdtempSync(join(tmpdir(),'mahjong-maintenance-'))
const dbPath=join(folder,'mahjong.sqlite')
const output={node:process.version,sqlite:process.versions.sqlite,platform:process.platform,games,players}
const ms=value=>Number(value.toFixed(2))
const size=path=>lstatSync(path,{throwIfNoEntry:false})?.size ?? 0
function bytes(path) {
  const info=lstatSync(path,{throwIfNoEntry:false})
  if (!info?.isDirectory()) return info?.size ?? 0
  try { return readdirSync(path).reduce((sum,name)=>sum+bytes(join(path,name)),0) }
  catch (e) { if (e.code==='ENOENT') return 0; throw e }
}
function stats(values) {
  assert.ok(values.length)
  values.sort((a,b)=>a-b)
  return {count:values.length,p95Ms:ms(values[Math.ceil(values.length*0.95)-1]),maxMs:ms(values.at(-1))}
}

const game={phase:'over',variant:'sichuan',reason:'胡牌结算',players:[12,-4,-4,-4].map(score=>({score})),
  statement:{winners:[{seat:0,type:'zimo',label:'平胡'}],transfers:[]}}
function roster(i) {
  const seats=[1,2,3,4].map(offset=>{
    const uid=(i%1000)*4+offset
    return {uid,name:'测试'+uid,bot:false}
  })
  return {mode:'private',round:1,seats,series:{number:1,index:1,length:4}}
}
// Build and close a populated pre-maintenance database first. Reopen the
// same WAL database with the new feature tables, preserving prior history.
function seed() {
  const accounts=openAccounts({dbPath}), {db}=accounts
  try {
    initialize(db,true)
    installPlayers(db)
    createRoomStore(db,accounts.history)
    db.exec(`WITH RECURSIVE sample(uid) AS (VALUES(1) UNION ALL SELECT uid+1 FROM sample WHERE uid<${players})
      INSERT INTO accounts(uid,name,email,salt,verifier)
      SELECT uid,'测试'||uid,uid||'@example.test',randomblob(16),randomblob(32) FROM sample;
      INSERT INTO admin_roles VALUES(1,'super',1);
      UPDATE admin_state SET initialized=1;`)
    const at=Date.now()-86400000
    transaction(db,()=>{
      for (let i=0;i<games;i++) accounts.history.save(roster(i),game,'old-'+i,at+i)
    })
    output.oldRows=db.prepare('SELECT COUNT(*) n FROM history').get().n
    assert.equal(output.oldRows,games*4)
  } finally { accounts.close() }
}

function session(db) {
  const generation=initialize(db,true), now=Date.now()
  const access=createAccess({db,generation,now:Date.now})
  const key=random(),cookie='mj_admin_session='+key
  db.prepare('INSERT INTO admin_sessions VALUES(?,1,1,1,?,?,?)').run(digest(key),now,now,now+3600000)
  const req={method:'GET',headers:{cookie}}
  const user=access.identify(req)
  const post={method:'POST',headers:{cookie,'x-csrf-token':access.me(req,user).csrf}}
  const routes=new Map(maintenance)
  return {
    user,
    verify:()=>assert.equal(access.identify(req).uid,1),
    context:method=>operationContext(routes.get('database/'+method),
      {db,req:post,user,access,body:{requestId:random()},event:{},now:Date.now}),
  }
}
function verify(db) {
  const count=query=>db.prepare(query).get().n
  const settlements=count('SELECT COUNT(*) n FROM game_settlements')
  const privateGames=count("SELECT COUNT(*) n FROM game_settlements WHERE hand_id LIKE 'load-%'")
  assert.equal(count('SELECT total_games n FROM ops_state'),settlements)
  assert.equal(count("SELECT COUNT(*) n FROM history WHERE event LIKE 'load-%'"),privateGames*4)
  assert.equal(count(`SELECT COUNT(*) n FROM (SELECT event FROM history WHERE event LIKE 'load-%'
    GROUP BY event HAVING COUNT(*)<>4 OR SUM(score)<>0)`),0)
  assert.equal(count(`SELECT COUNT(*) n FROM history h LEFT JOIN game_settlements s
    ON h.event=s.hand_id WHERE h.event LIKE 'load-%' AND s.hand_id IS NULL`),0)
  assert.equal(count("SELECT COUNT(*) n FROM history WHERE event LIKE 'old-%'"),games*4)
  const registrations=count('SELECT COUNT(*) n FROM accounts')-players
  assert.equal(count('SELECT SUM(registered) n FROM ops_days'),registrations)
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(),undefined)
  return {registrations,settlements,privateGames,practiceGames:settlements-privateGames}
}

let accounts,rooms,maintenanceDb,mail,server,hub,client,stopping=false,disconnected=0
try {
  seed()
  output.oldBytes=size(dbPath)
  let metrics,code,sent=0,created=0,rounds=0,advances=[]
  accounts=openAccounts({dbPath,onActivity:(...args)=>metrics.accountActivity(...args),
    async sendCode(data) {
      assert.equal(data.purpose,'register')
      sent++
      await wait(5)
      code=data.code
      return {source:'system'}
    }})
  const {db,history}=accounts
  const store=createRoomStore(db,history)
  metrics=metricsStore(db,Date.now())
  store.onSettlement=metrics.settlement
  rooms=new Rooms({turn:10,bot:10,claim:10,win:10},accounts,store)
  const admin=session(db)
  initJobAudit(db)
  mail=createMail({db,accounts})
  maintenanceDb=createDatabase({db,accounts,mail})
  await maintenanceDb.ready
  assert.equal(maintenanceDb.list().sample.backupError,null)
  const gameKey=random(), cookie='mj_session='+gameKey
  db.prepare('INSERT INTO account_sessions VALUES(?,1,?)').run(digest(gameKey),Date.now()+3600000)

  server=createServer(accounts.handle)
  hub=new WebSocketServer({server,path:'/ws'})
  hub.on('connection',(ws,req)=>{
    const {key,user}=accounts.auth.session(req)
    ws.accountKey=key
    rooms.attach(ws,null,true,user)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  async function call(path,body) {
    const response=await fetch(origin+'/api/account/'+path,{
      headers:{origin,'content-type':'application/json',cookie:body?'':cookie},
      method:body?'POST':'GET',body:body && JSON.stringify(body),
    })
    const result=await response.json()
    assert.equal(response.status,200)
    assert.ok(result.ok)
    return result
  }
  async function register() {
    const email='sample'+(created+1)+'@example.test'
    await call('code',{email,purpose:'register'})
    const result=await call('register',{email,password:random(16),name:'测量',code})
    assert.equal(result.user.uid,players+ ++created)
    code=null
  }
  client=new WebSocket(origin.replace('http:','ws:')+'/ws',{origin,headers:{cookie}})
  const send=msg=>client.send(JSON.stringify(msg))
  client.on('close',()=>{ if (!stopping) disconnected++ })
  client.on('message',text=>{
    const msg=JSON.parse(text)
    assert.notEqual(msg.type,'error')
    if (msg.type==='welcome') send({type:'practice',variant:'hongzhong'})
  })
  const advance=rooms.advance.bind(rooms)
  rooms.advance=(room,window)=>{
    advances.push(Math.max(0,Date.now()-(window?.endsAt ?? room.deadline)))
    advance(room,window)
    if (room.game?.phase==='over') send({type:'again',code:room.code,round:room.round})
  }
  await once(client,'open')
  send({type:'hello',name:'测量'})
  await call('me')
  const query=new URLSearchParams({days:'30'})
  async function observe(method) {
    const start=performance.now(), prior=created, settled=rounds
    let peakBytes=0,peakWal=0,peakRss=0,peakBackup=0,last=0
    const responses=[],mailStats=[]
    advances=[]
    const jobId=method && maintenanceDb[method](admin.context(method)).jobId
    let job,registration=register(),finished=false
    registration.then(()=>{ finished=true },()=>{ finished=true })
    do {
      const now=performance.now()
      assert.ok(now-start<120000,'演练超时')
      if (finished) {
        await registration
        finished=false
        registration=register()
        registration.then(()=>{ finished=true },()=>{ finished=true })
      }
      if (now-last>=40) {
        last=now
        const room={code:'load',handId:'load-'+ ++rounds,game,roster:roster(rounds)}
        store.save(room,Date.now(),true)
        store.save(room,Date.now(),true)
      }
      const begin=performance.now()
      admin.verify()
      assert.equal((await call('me')).user.uid,1)
      responses.push(performance.now()-begin)
      const before=performance.now()
      const {stats}=mail.list({query,user:admin.user})
      assert.ok((stats.register.total ?? 0)<=sent)
      mailStats.push(performance.now()-before)
      peakBytes=Math.max(peakBytes,bytes(folder))
      peakWal=Math.max(peakWal,size(dbPath+'-wal'))
      peakBackup=Math.max(peakBackup,bytes(join(folder,'backups')))
      peakRss=Math.max(peakRss,process.memoryUsage.rss())
      await wait(10)
      if (method) job=maintenanceDb.jobs({query:new URLSearchParams({id:jobId})}).items[0]
    } while (method ? job.endedAt===null : performance.now()-start<1200)
    const durationMs=ms(performance.now()-start)
    if (method) assert.equal(job.status,'success')
    const result={durationMs,jobMs:job?.durationMs,snapshotBytes:job?.bytes,peakBytes,peakWal,peakBackup,peakRss,
      gameDelay:stats(advances),session:stats(responses),mailStats:stats(mailStats),settlements:rounds-settled}
    await registration
    result.registrations=created-prior
    assert.ok(!rooms.failed && rooms.rooms.size===1 && client.readyState===WebSocket.OPEN)
    return result
  }
  output.baseline=await observe(null)
  output.check=await observe('check')
  output.backup=await observe('backup')
  const latest=maintenanceDb.list().lastBackup
  assert.equal(latest.file,'available')
  const copy=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(join(folder,'backups',latest.id+'.sqlite'),{readOnly:true})
  try { output.snapshot=verify(copy) } finally { copy.close() }
  output.live=verify(db)
  assert.equal(output.live.registrations,created)
  assert.equal(output.live.privateGames,rounds)
  assert.equal(sent,created)
  const {stats:totals}=mail.list({query,user:admin.user})
  assert.equal(totals.register.total,sent)
  assert.equal(totals.register.accepted,sent)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_mail_events WHERE status='accepted'").get().n,sent)
  assert.equal(disconnected,0)
  output.simulatedMail=sent
  output.extraDisconnects=disconnected
  console.log(JSON.stringify(output,null,2))
} finally {
  stopping=true
  client?.terminate()
  for (const ws of hub?.clients ?? []) ws.terminate()
  hub?.close()
  server?.close()
  rooms?.dispose()
  await maintenanceDb?.close()
  mail?.close()
  accounts?.close()
  rmSync(folder,{recursive:true,force:true,maxRetries:10})
}
