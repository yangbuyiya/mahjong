import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'

// Exercise real HTTP cookies and WS ordering. Only the mailbox and session
// clock are local substitutes. The database survives restart in a private dir.
async function setup(t,timings={bot:60000,exchange:60000,turn:60000}) {
  const dir = mkdtempSync(join(tmpdir(),'mahjong-social-'))
  const sockets = new Set()
  const mail = new Map()
  const password = 'test-password'
  let now = Date.now(), server, host, origin
  async function stop() {
    for (const ws of sockets) ws.terminate()
    if (server?.listening) await new Promise(resolve=>server.close(resolve))
  }
  async function start() {
    server = createServer({
      timings,
      accounts:{
        dbPath:join(dir,'mahjong.sqlite'), now:()=>now,
        async sendCode({email,code}) { mail.set(email,code) },
      },
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    host = '127.0.0.1:'+server.address().port
    origin = 'http://'+host
  }
  t.after(async()=>{
    await stop()
    rmSync(dir,{force:true,recursive:true})
  })
  await start()

  async function post(action,body,cookie='') {
    const res = await fetch(origin+'/api/account/'+action,{
      method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body),
    })
    const {user,error} = await res.json()
    assert.equal(res.status,200,error)
    return {user,cookie:res.headers.get('set-cookie')?.split(';')[0]}
  }
  async function verify(email,purpose='register') {
    await post('code',{email,purpose})
    const code = mail.get(email)
    mail.delete(email)
    return post(purpose,purpose==='register' ? {email,password,name:'同名牌友',code}
      : {email,password:'test-replacement',code})
  }
  async function connect(cookie='',token) {
    const ws = new WebSocket('ws://'+host+'/ws',{origin,headers:{cookie}})
    sockets.add(ws)
    const inbox = on(ws,'message',{close:['close']})
    const closed = once(ws,'close').then(([code])=>{sockets.delete(ws); return code})
    await once(ws,'open')
    const events = []
    const last = type=>events.findLast(m=>m.type===type)
    const send = (type,fields)=>ws.send(JSON.stringify({type,...fields}))
    async function until(doneWhen) {
      const from = events.length
      for (;;) {
        const {value,done} = await inbox.next()
        assert.ok(!done,'连接在确认请求前关闭')
        const msg = JSON.parse(value[0])
        if (msg.type!=='pong') events.push(msg)
        if (doneWhen(msg)) return events.slice(from)
      }
    }
    // A pong delimits the messages caused by this command. No timing sleeps
    // and no speculative assertions about messages still in the TCP buffer.
    function flush(type,fields) {
      if (type) send(type,fields)
      send('ping')
      return until(msg=>msg.type==='pong')
    }
    async function friend(action,fields={},ok=true) {
      const messages = await flush('friend',{action,...fields})
      const reply = messages.filter(m=>m.type==='friendResult')
      assert.equal(reply.length,1,action)
      assert.equal(reply[0].action,action)
      assert.equal(reply[0].ok,ok,reply[0].message)
      return reply[0]
    }
    await flush('hello',{seatConfirm:true,name:'同名牌友',uid:1,token})
    return {flush,until,friend,closed,events,last,token:last('welcome').token,
      close:()=>{ws.close();return closed}, send,
      state:()=>last('state'), social:()=>last('friends'), invites:()=>last('invitations').items}
  }
  async function register(email) {
    const {cookie,user} = await verify(email)
    return {cookie,...user,...await connect(cookie)}
  }
  return {
    register,connect,reset:email=>verify(email,'reset'),
    login:email=>post('login',{email,password}),logout:cookie=>post('logout',{},cookie),
    expire:()=>{now+=31*86400000},
    restart:async()=>{await stop();await start()},
  }
}

async function pair(a,b) {
  await a.friend('request',{target:b.uid})
  await b.flush()
  const pending = b.social().incoming.find(p=>p.uid===a.uid)
  assert.ok(pending)
  await b.friend('approve',{id:pending.id})
  await a.flush()
  for (const [client,other] of [[a,b],[b,a]]) {
    assert.deepEqual(client.social().friends.find(f=>f.uid===other.uid),
      {uid:other.uid,name:other.name,status:'在线',available:true})
  }
}

const socialTypes = ['friends','friendResult','friendSeats','invitations','friendNotice','roomInvites']
function privateMessages(client) {
  return client.events.filter(m=>socialTypes.includes(m.type))
}
function assertPrivate(...clients) {
  for (const client of clients) {
    const messages = JSON.stringify(privateMessages(client))
    assert.doesNotMatch(messages,/"(email|cookie|token|hostSeat|code|wall|hand|accountKey|score|players|link|room|session|device)":|@example\.test/)
    const states = JSON.stringify(client.events.filter(m=>m.type==='state'))
    assert.doesNotMatch(states,/"(uid|email|token|friends|invitations|friendSeats|blocked|roomInvites)":/)
  }
}

test('好友消息只发本人，拦截游客、伪造身份、越权审批、重置及会话过期', {timeout:30000},async t=>{
  const app = await setup(t)
  const a = await app.register('one@example.test')
  const b = await app.register('two@example.test')
  const guest = await app.connect('',a.token)
  const target = b.uid
  assert.equal(a.name,b.name)
  assert.deepEqual(privateMessages(guest),[])
  await guest.friend('find',{target},false)
  await guest.friend('request',{target},false)
  await a.friend('request',{target,uid:b.uid},false)
  await a.friend('find',{target:b.email},false)
  await a.friend('find',{target:String(target)+'%'},false)
  const found = await a.friend('find',{target})
  assert.deepEqual(found.player,{uid:target,name:b.name,relation:'none'})
  await a.friend('request',{target})
  await b.flush()
  assert.equal(b.social().incoming.length,1)
  const {id} = b.social().incoming[0]
  await a.friend('approve',{id},false)
  await guest.friend('approve',{id},false)
  await b.friend('approve',{id})
  await a.flush()
  assert.equal(a.social().friends[0].uid,target)
  const second = await app.connect(b.cookie)
  await app.reset(b.email)
  assert.deepEqual(await Promise.all([b.closed,second.closed]),[4003,4003])
  await a.flush()
  assert.equal(a.social().friends[0].status,'离线')
  const old = await app.connect(b.cookie,b.token)
  assert.equal(old.social(),undefined)
  await old.friend('settings',{enabled:false},false)
  app.expire()
  a.send('friend',{action:'find',target})
  assert.equal(await a.closed,4003)
  assertPrivate(a,b,second,guest,old)
})

test('跨设备切换只显示一个状态，游戏内不重复推送，注销后旧端不能查好友', {timeout:30000},async t=>{
  const app = await setup(t)
  const a = await app.register('online@example.test')
  const b = await app.register('watcher@example.test')
  await pair(a,b)
  async function status(expected) {
    await b.flush()
    assert.deepEqual(b.social().friends,[{uid:a.uid,name:a.name,status:expected,available:expected==='在线'}])
  }
  await a.flush('match',{variant:'sichuan'})
  await status('匹配中')
  await a.flush('cancel')
  await status('在线')
  await a.flush('practice',{variant:'hongzhong'})
  await status('游戏中')
  const login = await app.login(a.email)
  const phone = await app.connect(login.cookie)
  // 新登录只提示，须主动确认才接管
  assert.equal(phone.last('welcome').seatHeld,true)
  phone.send('takeover',{action:'confirm',id:phone.last('welcome').seatOffer.id})
  const takeoverWelcome = (await phone.until(m=>m.type==='welcome' && m.handoff===true)).at(-1)
  await phone.flush()   // 读入换端后的桌面广播
  assert.equal(await a.closed,4002)
  const pc = await app.connect(a.cookie,a.token)
  assert.equal(pc.state().screen,'lobby')
  assert.equal(phone.state().screen,'game')
  await status('游戏中')
  await app.logout(a.cookie)
  assert.equal(await pc.closed,4003)
  const expired = await app.connect(a.cookie,pc.token)
  assert.equal(expired.social(),undefined)
  await expired.friend('find',{target:b.uid},false)
  await status('游戏中')
  const {id,code,round,game} = phone.state()
  await phone.flush('act',{id,action:{type:'discard',tile:game.options.discard[0]}})
  assert.notEqual(phone.state().id,id)
  await phone.flush('trustee',{code,round,enabled:true})
  assert.equal(phone.state().players[0].trustee,true)
  assert.deepEqual(await b.flush(),[])
  await phone.close()
  // Waiting for the client's CLOSE alone does not order the server's CLOSE
  // callback relative to messages arriving on a different socket.
  await b.until(m=>m.type==='friends' && m.friends[0]?.status==='离线')
  await status('离线')
  const back = await app.connect(login.cookie,takeoverWelcome.token)
  await status('游戏中')
  await back.flush('leave',{code,round,screen:'game'})
  await status('在线')
  await back.friend('block',{target:b.uid})
  await b.flush()
  assert.deepEqual(b.social().friends,[])
  const denied = await b.friend('find',{target:a.uid},false)
  assert.doesNotMatch(denied.message,/拉黑|黑名单/)
  await back.flush('match')
  assert.deepEqual(await b.flush(),[])
  assertPrivate(a,b,phone,back,pc,expired)
})

test('重启保留关系、免打扰和房间，旧邀请不复活，未重连的存档玩家离线', {timeout:30000},async t=>{
  const app = await setup(t)
  const a = await app.register('host@example.test')
  const b = await app.register('friend@example.test')
  await pair(a,b)
  await a.friend('settings',{enabled:false})
  await a.flush('create')
  await a.friend('invite',{target:b.uid})
  await b.flush()
  const {id} = b.invites()[0]
  await app.restart()
  const guest = await app.connect(b.cookie,b.token)
  assert.deepEqual(guest.invites(),[])
  assert.equal(guest.social().friends[0].status,'离线')
  await guest.friend('accept',{id},false)
  const host = await app.connect(a.cookie,a.token)
  assert.equal(host.social().enabled,false)
  assert.equal(host.state().code,a.state().code)
  await guest.flush()
  assert.equal(guest.social().friends[0].status,'房间中')
  await guest.friend('accept',{id},false)
  assert.equal(guest.state().screen,'lobby')
  assertPrivate(host,guest)
})

test('实战连桌：结算加好友、另一端审批、普通成员邀请、扫码抢末席和原桌第三局', {timeout:30000},async t=>{
  const app = await setup(t,{bot:5,win:30})
  const host = await app.connect()
  const member = await app.register('member@example.test')
  const invited = await app.register('invited@example.test')
  const mobile = await app.connect(invited.cookie)
  const guest = await app.connect(), scanner = await app.connect()
  await host.flush('create',{variant:'hongzhong'})
  const {code} = host.state()
  async function wait(p,check) {
    if (!check(p.state())) await p.until(m=>m.type==='state' && check(m))
  }
  async function finish(players,round) {
    await Promise.all(players.map(async p=>{
      await wait(p,s=>s.screen==='game' && s.round===round)
      assert.equal(p.state().code,code)
      await p.flush('trustee',{code,round,enabled:true})
      await wait(p,s=>s.game?.phase==='over' && s.round===round)
      assert.equal(p.state().series.history.length,round)
    }))
  }
  await member.flush('join',{code})
  await invited.flush('join',{code})
  await host.flush('fillBots',{code,round:1})
  await finish([host,member,invited],1)
  await member.flush()
  const options = member.last('friendSeats').items
  assert.deepEqual(options.map(p=>p.seat),[2])
  await member.friend('addSeat',{id:options[0].id})
  await mobile.flush()
  await mobile.friend('approve',{id:mobile.social().incoming[0].id})
  await host.flush('waitFriends',{code,round:1})
  await invited.flush('leave',{code,round:1,screen:'game'})
  await member.flush('again',{code,round:1})
  assert.equal(member.state().screen,'room')
  await guest.flush('join',{code})
  await member.friend('invite',{target:invited.uid})
  await mobile.flush()
  assert.equal(mobile.invites()[0].count,3)
  const {id} = mobile.invites()[0]
  // Submit both admissions before awaiting either acknowledgment. Whichever
  // WebSocket the server processes first must be the sole fourth player.
  const [accepted,scanned] = await Promise.all([
    mobile.flush('friend',{action:'accept',id}),
    scanner.flush('join',{code}),
  ])
  const viaInvite = accepted.find(m=>m.type==='friendResult').ok
  assert.equal(scanned.some(m=>m.type==='error'),viaInvite)
  const [winner,other] = viaInvite ? [mobile,scanner] : [scanner,mobile]
  assert.equal(winner.state().seat,3)
  assert.equal(other.state().screen,'lobby')
  assert.ok(!other.events.some(m=>m.type==='state' && m.game))
  assert.equal(winner.state().players.filter(p=>p.bot).length,0)
  assert.deepEqual(mobile.invites(),[])
  const active = [host,member,guest,winner]
  await finish(active,2)
  await Promise.all(active.map(p=>p.flush('again',{code,round:2})))
  await Promise.all(active.map(p=>wait(p,s=>s.round===3)))
  assert.equal(new Set(active.map(p=>p.state().id)).size,1)
  assert.ok(active.every(p=>p.state().code===code))
  assertPrivate(host,member,invited,mobile,guest,scanner)
})
