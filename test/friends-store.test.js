import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAuth } from '../server/account/auth.js'
import { createHistory } from '../server/account/history.js'
import { createFriendStore, FriendError } from '../server/friends/store.js'
import { createGame } from '../server/game.js'
import { openDatabase } from '../server/persistence/database.js'
import { createRoomStore } from '../server/persistence/room-store.js'

function seed(db) {
  const auth = createAuth({db})
  auth.close()
  const insert = db.prepare('INSERT INTO accounts(uid,name,email,salt,verifier) VALUES (?,?,?,zeroblob(16),zeroblob(32))')
  for (const uid of [1,2,3,4]) insert.run(uid,'同名',uid+'@example.test')
}

function fixture(t,now) {
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  seed(db)
  return {db,store:createFriendStore(db,now)}
}

test('按编号精确查找，重名与改名不混淆，不暴露邮箱、偏好和其他账号字段',t=>{
  const {db,store} = fixture(t)
  store.setEnabled(2,false)
  assert.deepEqual(store.find(1,2),{uid:2,name:'同名',relation:'none'})
  assert.deepEqual(store.find(1,3),{uid:3,name:'同名',relation:'none'})
  assert.equal(store.find(1,1).relation,'self')
  assert.ok(!store.canRequest(1,1))
  assert.throws(()=>store.request(1,1),FriendError)
  assert.throws(()=>store.block(1,1),FriendError)
  assert.throws(()=>store.setEnabled(1,'false'),FriendError)
  assert.throws(()=>store.list(9),FriendError)
  for (const invalid of [null,undefined,0,-1,2.3,2**53,'2','同名','2@example.test','2%',{}]) {
    assert.throws(()=>store.find(1,invalid),FriendError)
    assert.throws(()=>store.request(invalid,2),FriendError)
  }
  assert.ok(!store.canRequest(1,99))
  const id = store.request(1,2)
  db.exec("UPDATE accounts SET name='新名字' WHERE uid=2")
  assert.deepEqual(store.list(1),{
    friends:[],incoming:[],outgoing:[{uid:2,name:'新名字',id}],blocked:[],enabled:true,
  })
  assert.deepEqual(store.find(1,2),{uid:2,name:'新名字',relation:'outgoing'})
  assert.deepEqual(store.list(3).incoming,[])
})

test('申请需对方明确同意，拒绝、重发和重放只能改变当前申请一次',t=>{
  const {store} = fixture(t)
  const old = store.request(3,1)
  assert.throws(()=>store.request(3,1),/等待回应/)
  assert.throws(()=>store.request(1,3),/好友申请/)
  assert.equal(store.find(1,3).relation,'incoming')
  assert.deepEqual(store.list(1).incoming,[{uid:3,name:'同名',id:old}])
  assert.ok(!store.canRequest(1,3))
  assert.ok(!store.areFriends(1,3))
  assert.throws(()=>store.decide(2,old,true),FriendError)
  assert.throws(()=>store.decide(3,old,true),FriendError)
  assert.throws(()=>store.decide(1,old,1),FriendError)
  assert.equal(store.decide(1,old,false),3)
  assert.ok(!store.areFriends(1,3))
  const id = store.request(3,1)
  assert.notEqual(id,old)
  assert.throws(()=>store.decide(1,old,true),FriendError)
  assert.equal(store.decide(1,id,true),3)
  assert.throws(()=>store.decide(1,id,false),FriendError)
  assert.throws(()=>store.request(3,1),FriendError)
  for (const [a,b] of [[1,3],[3,1]]) {
    assert.equal(store.find(a,b).relation,'friend')
    assert.ok(store.areFriends(a,b))
    assert.deepEqual(store.list(a),{
      friends:[{uid:b,name:'同名'}],incoming:[],outgoing:[],blocked:[],enabled:true,
    })
  }
  store.remove(3,1)
  assert.ok(!store.areFriends(1,3))
  assert.ok(store.canRequest(1,3))
  assert.equal(store.list(3).friends.length,0)
  assert.equal(store.list(1).friends.length,0)
  store.request(1,3)
  assert.equal(store.find(3,1).relation,'incoming')
})

test('拉黑原子清理关系和申请，失败回滚，解除后原关系与旧申请均不恢复',t=>{
  const {db,store} = fixture(t)
  store.decide(2,store.request(1,2),true)
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON friend_blocks BEGIN SELECT RAISE(ABORT,'injected failure'); END")
  assert.throws(()=>store.block(2,1),/injected failure/)
  assert.ok(store.areFriends(2,1))
  assert.deepEqual(store.list(2).blocked,[])
  db.exec('DROP TRIGGER broken')
  store.block(2,1)
  assert.deepEqual(store.list(2).blocked,[{uid:1,name:'同名'}])
  assert.equal(store.find(2,1).relation,'blocked')
  assert.deepEqual(store.list(1),{friends:[],incoming:[],outgoing:[],blocked:[],enabled:true})
  assert.throws(()=>store.unblock(1,2),FriendError)
  for (const target of [2,99]) {
    assert.throws(()=>store.find(1,target),{message:'未找到可联系的玩家'})
    assert.throws(()=>store.request(1,target),{message:'未找到可联系的玩家'})
  }
  assert.ok(!store.canRequest(1,2))
  assert.ok(!store.canRequest(2,1))
  assert.throws(()=>store.request(2,1),FriendError)
  store.unblock(2,1)
  assert.ok(!store.areFriends(1,2))
  const id = store.request(1,2)
  store.block(2,1)
  assert.deepEqual(store.list(2).incoming,[])
  assert.deepEqual(store.list(1).outgoing,[])
  store.unblock(2,1)
  assert.throws(()=>store.decide(2,id,true),FriendError)
  assert.ok(store.canRequest(1,2))
})

test('查找和申请按各自账号独立限频，连续失败也计入，查看资格不消耗次数',t=>{
  let now = 0
  const {store} = fixture(t,()=>now)
  for (let i=0;i<40;i++) assert.ok(store.canRequest(1,2))
  for (let i=0;i<30;i++) {
    store.find(1,2)
    assert.throws(()=>store.request(1,99),/未找到/)
    now+=100
  }
  store.find(2,1)
  store.request(2,3)
  now = 59999
  assert.throws(()=>store.find(1,2),/频繁/)
  assert.throws(()=>store.request(1,2),/频繁/)
  now++
  store.find(1,2)
  assert.throws(()=>store.find(1,2),/频繁/)
  store.request(1,2)
  now+=60000
  assert.equal(store.find(1,2).relation,'outgoing')
})

test('临时磁盘库增量升级，旧账号、战绩、牌局与新好友、申请、黑名单、偏好在重启后共存',t=>{
  const dir = mkdtempSync(join(tmpdir(),'mahjong-friends-'))
  const file = join(dir,'game.sqlite')
  let db = openDatabase(file)
  t.after(()=>{
    db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  seed(db)
  const history = createHistory(db)
  const players = [{uid:1,name:'同名',tokenHash:'seat'},...[2,3,4].map(i=>({name:'电脑'+i,bot:true}))]
  history.save({mode:'practice',round:1,seats:players},{
    phase:'over',variant:'sichuan',statement:{winners:[],transfers:[]},
    players:[1,-1,0,0].map(score=>({score})),
  },'completed',123)
  const original = history.list(1)
  const room = {code:'123456',mode:'practice',round:1,variant:'sichuan',players,
    game:createGame(),handId:'active',id:'step',deadline:5000,botAt:1600}
  createRoomStore(db,history).save(room,1000)
  const store = createFriendStore(db)
  store.decide(1,store.request(2,1),true)
  const id = store.request(3,1)
  store.block(1,4)
  store.setEnabled(1,false)
  for (let i=0;i<2;i++) {
    db.close()
    db = openDatabase(file)
    const current = createFriendStore(db)
    assert.deepEqual(current.list(1),{enabled:false,friends:[{uid:2,name:'同名'}],
      blocked:[{uid:4,name:'同名'}],incoming:[{uid:3,name:'同名',id}],outgoing:[]})
    assert.equal(current.enabled(2),true)
    assert.equal(current.areFriends(2,1),true)
    assert.equal(current.canRequest(4,1),false)
    assert.equal(db.prepare('SELECT count(*) n FROM accounts').get().n,4)
    assert.deepEqual(createHistory(db).list(1),original)
    assert.deepEqual(createRoomStore(db).load()[0].game,room.game)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }
})
