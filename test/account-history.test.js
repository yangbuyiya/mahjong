import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { FriendSeries } from '../server/series.js'
import { captureSeats, createHistory } from '../server/account/history.js'

function ended() {
  return {
    phase:'over',variant:'sichuan',reason:'胡牌结算',
    players:[12,-4,-4,-4].map((score,i)=>({score,won:i===0,hand:[0,1,2]})),
    statement:{
      winners:[{seat:0,type:'zimo',tile:0,label:'平胡',hand:[1,2,3]}],
      transfers:[1,2,3].map(from=>({from,seq:6,type:'anGang',to:0})),
    },
  }
}

test('开局冻结账号与昵称，代打、同名、重复终局和翻页不会改变归属',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE accounts(uid INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(7),(9),(12)')
    const store = createHistory(db)
    const series = new FriendSeries()
    const room = {mode:'private',round:13,series,players:[
      {uid:7,name:'晓雨',email:'hidden@example.test'},{uid:9,name:'晓雨'},
      {name:'来客'},{bot:true,filler:true,name:'青城'},
    ]}
    for (const p of room.players) series.join(p)
    series.begin(room.players)
    const roster = captureSeats(room)
    room.players[0].name='改名'
    room.players[0]={bot:true,name:'代打'}
    room.players[1].uid=12
    const game = ended()
    store.save(roster,{...game,phase:'win'},'x',100)
    assert.equal(store.list(7).stats.count,0)
    store.save(roster,game,'x',101)
    store.save(roster,game,'x',999)
    const original=store.list(7).items[0]
    assert.deepEqual(original.series,{number:1,index:1,length:4})
    assert.equal(original.endedAt,101)
    assert.equal(original.players[0].tile,0)
    assert.equal(original.players[0].gang,1)
    assert.equal(original.players[0].name,'晓雨')
    assert.equal(original.players[0].bot,false)
    assert.doesNotMatch(JSON.stringify(original),/"(email|uid|hand|wall|session|token|code)":/)
    assert.deepEqual({...store.list(9).stats},{count:1,wins:0,score:-4,zimo:0})
    assert.equal(store.list(12).stats.count,0)
    for (let i=0;i<14;i++) store.save({...roster,mode:'match',series:undefined},game,'match'+i,i+102)
    assert.equal(store.list(7).items.length,10)
    assert.equal(store.list(7).items[0].endedAt,115)
    assert.equal(store.list(7,'match',2).items.length,4)
    assert.deepEqual({...store.list(7,'match').stats},{count:14,wins:14,score:168,zimo:14})
    assert.equal(store.list(7,'private').items.length,1)
    assert.equal(store.list(7,'practice').items.length,0)
    assert.equal(store.list(7,'all',0),null)
    assert.equal(store.list(7,'other'),null)
    assert.equal(captureSeats({players:[{bot:true},{name:'游客'}]}),null)
  } finally { db.close() }
})

test('磁盘服务重启后可重新登录，历史按会话限定到本人且不会重复入账',{timeout:20000},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'mj-record-'))
  const dbPath=join(folder,'test.sqlite')
  const state = Rooms.prototype.state
  const email='history@example.test', password='example-only-password'
  let server,site,code,socket
  const start=async()=>{
    server=createServer({accounts:{dbPath,sendCode:async mail=>{code=mail.code}},timings:{win:1,turn:45000}})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    site='http://127.0.0.1:'+server.address().port
  }
  const stop=async()=>{
    if (socket?.readyState===WebSocket.OPEN) {
      socket.close()
      await once(socket,'close')
    }
    if (server?.listening) await new Promise(resolve=>server.close(resolve))
  }
  const request=async(action,body,cookie='')=>{
    const res=await fetch(site+'/api/account/'+action,{
      method:body?'POST':'GET',headers:{cookie,origin:site,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    })
    return {status:res.status,cookie:res.headers.get('set-cookie')?.split(';')[0],body:await res.json()}
  }
  t.after(async()=>{
    Rooms.prototype.state=state
    await stop()
    rmSync(dbPath,{force:true})
    rmdirSync(folder)
  })
  Rooms.prototype.state=function(p){
    const g=p.room?.game
    if(g?.phase==='turn' && g.step===1){
      g.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
      g.wall.splice(-2,2,0,27)
    }
    state.call(this,p)
  }
  await start()
  assert.equal((await request('code',{email,purpose:'register'})).status,200)
  const registration=await request('register',{email,code,password,name:'青竹'})
  assert.equal(registration.status,200)
  const play = new Promise((resolve,reject)=>{
    socket = new WebSocket(site.replace('http:','ws:')+'/ws',{origin:site,headers:{cookie:registration.cookie}})
    const send=fields=>socket.send(JSON.stringify(fields))
    socket.on('open',()=>send({type:'hello',name:'旁人'}))
    socket.on('error',reject)
    socket.on('message',raw=>{
      const s=JSON.parse(raw)
      if (s.type==='error') reject(new Error(s.message))
      if (s.type==='state' && s.screen==='lobby') send({type:'practice',variant:'hongzhong'})
      if (s.game?.phase==='turn') send({type:'act',id:s.id,action:{type:'hu'}})
      if (s.game?.phase==='over') resolve()
    })
  })
  await play
  const before=await request('history',null,registration.cookie)
  assert.deepEqual(before.body.stats,{count:1,wins:1,score:12,zimo:1})
  assert.equal(before.body.items[0].players[0].name,'青竹')
  await stop()
  await start()
  const login=await request('login',{email,password})
  assert.equal(login.status,200)
  const restored=await request('history',null,login.cookie)
  assert.deepEqual(restored.body,before.body)
  assert.equal((await request('history')).status,401)
  assert.equal((await request('history?uid=2',null,login.cookie)).status,400)
  await request('code',{email:'second@example.test',purpose:'register'})
  const other=await request('register',{email:'second@example.test',code,password,name:'青竹'})
  assert.equal(other.status,200)
  assert.equal((await request('history',null,other.cookie)).body.stats.count,0)
})
