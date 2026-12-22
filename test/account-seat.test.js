import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'

const name = '同名牌友'
const password = 'test-password'

// Only the mailbox is stubbed. Both the browser cookie and the seat token are
// obtained through the public HTTP and WebSocket endpoints.
async function setup(t, dbPath = ':memory:', timings) {
  const mail = new Map()
  const server = createServer({ timings, accounts: {
    dbPath,
    async sendCode({ email, purpose, code }) { mail.set(email + purpose, code) },
  } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  const site = 'http://' + host
  const sockets = []
  async function stop() {
    if (!server.listening) return
    for (const ws of sockets) ws.terminate()
    await new Promise(resolve => server.close(resolve))
  }
  t.after(stop)

  async function post(action, body, cookie = '') {
    const res = await fetch(site + '/api/account/' + action, {
      method: 'POST', headers: { origin: site, cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = await res.json()
    assert.equal(res.status, 200, result.error)
    return { user: result.user, cookie: res.headers.get('set-cookie')?.split(';')[0] }
  }

  async function verify(email, purpose) {
    await post('code', { email, purpose })
    const code = mail.get(email + purpose)
    mail.delete(email + purpose)
    return post(purpose, purpose === 'register' ? { email, code, password, name } :
      { email, code, password: 'replacement-password' })
  }

  async function connect(cookie = '', token, withOrigin = true) {
    const ws = new WebSocket('ws://' + host + '/ws', {
      headers: { cookie }, origin: withOrigin ? site : undefined,
    })
    sockets.push(ws)
    const messages = on(ws, 'message', { close: ['close'] })
    const closed = once(ws, 'close').then(([code]) => code)
    const send = (type, fields) => ws.send(JSON.stringify({ type, ...fields }))
    async function next(type, check = () => true) {
      for (;;) {
        const { value, done } = await messages.next()
        assert.ok(!done, '收到 ' + type + ' 前连接已断开')
        const msg = JSON.parse(value[0])
        if (msg.type === type && check(msg)) return msg
      }
    }
    const state = screen => next('state', s => s.screen === screen)
    await once(ws, 'open')
    send('hello', { token, name, uid: 1 }) // Client-supplied UID must be ignored.
    const welcome = await next('welcome')
    return { send, next, state, closed, welcome, token: welcome.token }
  }
  return { post, verify, connect, stop }
}

test('重启后手机仅靠新登录接回电脑的练习局，原浏览器凭据不能反抢', {timeout:15000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mahjong-seat-'))
  const file = join(dir,'game.sqlite')
  const launch = () => setup(t,file,{bot:30000,exchange:60000})
  const email = 'restart@example.test'
  let app
  try {
    app = await launch()
    const account = await app.verify(email,'register')
    const pc = await app.connect(account.cookie)
    pc.send('practice')
    const initial = await pc.state('game')
    await app.stop()
    app = await launch()
    const session = await app.post('login',{email,password})
    const mobile = await app.connect(session.cookie)
    const restored = await mobile.state('game')
    assert.equal(mobile.welcome.restored,true)
    assert.equal(mobile.welcome.handoff,true)
    assert.notEqual(mobile.token,pc.token)
    assert.equal(restored.code,initial.code)
    assert.notEqual(restored.id,initial.id)
    assert.deepEqual(restored.game.hand,initial.game.hand)
    assert.equal(restored.players[0].trustee,false)
    const stale = await app.connect(account.cookie,pc.token)
    await stale.state('lobby')
    stale.send('practice')
    assert.match((await stale.next('error')).message,/已在房间/)
  } finally {
    await app?.stop()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('同名账号和游客不可互用座位，个人信息只发本人，同账号跨设备恢复原手牌', { timeout: 15000 }, async t => {
  const { verify, post, connect } = await setup(t)
  const a = await verify('host@example.test', 'register')
  const b = await verify('friend@example.test', 'register')
  assert.equal(a.user.name, b.user.name)
  assert.notEqual(a.user.uid, b.user.uid)
  const host = await connect(a.cookie)
  host.send('create')
  const { code } = await host.state('room')
  const guest = await connect('', host.token)
  const friend = await connect(b.cookie, host.token)
  const noOrigin = await connect(a.cookie, host.token, false)
  const guestTokenWithAccount = await connect(a.cookie, guest.token)
  assert.deepEqual(host.welcome.user, a.user)
  assert.deepEqual(friend.welcome.user, b.user)
  assert.equal(guest.welcome.user, null)
  assert.equal(noOrigin.welcome.user, undefined)
  assert.deepEqual(guestTokenWithAccount.welcome.user, a.user)
  const others = [guest, friend, noOrigin, guestTokenWithAccount]
  assert.equal(new Set([host, ...others].map(p => p.token)).size, 5)
  for (const p of others) await p.state('lobby')
  guestTokenWithAccount.send('join', { code })
  assert.match((await guestTokenWithAccount.next('error')).message, /账号已在房间/)

  friend.send('join', { code })
  assert.equal((await friend.state('room')).seat, 1)
  guest.send('join', { code })
  assert.equal((await guest.state('room')).seat, 2)
  host.send('fillBots', { code, round: 1 })
  const table = [host, friend, guest]
  const states = await Promise.all(table.map(p => p.state('game')))
  for (const [seat, state] of states.entries()) {
    assert.equal(state.seat, seat)
    const payload = JSON.stringify(state)
    assert.doesNotMatch(payload, /"(email|uid|token|cookie|password|user|accountKey)":/)
    for (const privateValue of [a.user.email, b.user.email, a.cookie.split('=')[1],
      b.cookie.split('=')[1], ...table.map(p => p.token)]) assert.ok(!payload.includes(privateValue))
  }

  const anotherDevice = await post('login', { email: a.user.email, password })
  assert.notEqual(anotherDevice.cookie, a.cookie)
  const resumed = await connect(anotherDevice.cookie, host.token)
  assert.equal(await host.closed, 4002)
  assert.notEqual(resumed.token, host.token)
  assert.equal(resumed.welcome.handoff,true)
  const restored = await resumed.state('game')
  assert.equal(restored.id, states[0].id)
  assert.equal(restored.seat, 0)
  assert.deepEqual(restored.game.hand, states[0].game.hand)
  const old = await connect(a.cookie,host.token)
  await old.state('lobby')
  assert.equal(old.welcome.user.uid,a.user.uid)
  old.send('practice')
  assert.match((await old.next('error')).message,/账号已在房间/)
  resumed.send('ping')
  await resumed.next('pong')
})

test('无座位凭据的新登录自动接管，旧会话重连不反抢，账号不能跨玩法占两桌', {timeout:15000},async t=>{
  const {verify,post,connect}=await setup(t)
  const email='switch@example.test'
  const first=await verify(email,'register')
  const pc=await connect(first.cookie)
  pc.send('practice')
  const original=await pc.state('game')
  const phoneLogin=await post('login',{email,password})
  const phone=await connect(phoneLogin.cookie)
  const hand=await phone.state('game')
  assert.equal(await pc.closed,4002)
  assert.equal(hand.id,original.id)
  assert.equal(hand.deadline,original.deadline)
  assert.deepEqual(hand.game.hand,original.game.hand)
  assert.notEqual(phone.token,pc.token)
  for (const cookie of [first.cookie,phoneLogin.cookie]) {
    const stale=await connect(cookie,pc.token)
    await stale.state('lobby')
    for (const type of ['match','practice','create']) {
      stale.send(type,{variant:'hongzhong'})
      assert.match((await stale.next('error')).message,/账号已在房间/)
    }
  }
  const refreshed=await connect(phoneLogin.cookie,phone.token)
  assert.equal(await phone.closed,4001)
  assert.equal(refreshed.token,phone.token)
  assert.equal((await refreshed.state('game')).code,hand.code)
  refreshed.send('leave',{screen:'game',code:hand.code,round:hand.round})
  await refreshed.state('lobby')
  const back=await connect((await post('login',{email,password})).cookie)
  await back.state('lobby')
  back.send('match',{variant:'sichuan'})
  await back.state('queue')
  refreshed.send('match',{variant:'changsha'})
  assert.match((await refreshed.next('error')).message,/已在匹配/)
  refreshed.send('create')
  assert.match((await refreshed.next('error')).message,/已在匹配/)
})

test('退出只断开当前会话，找回密码断开该账号所有设备，失效 Cookie 不可凭座位重连', { timeout: 15000 }, async t => {
  const { verify, post, connect } = await setup(t)
  const email = 'player@example.test'
  const first = await verify(email, 'register')
  const second = await post('login', { email, password })
  const p = await connect(first.cookie)
  const q = await connect(second.cookie)
  const observer = await connect()
  p.send('create')
  const { code } = await p.state('room')
  await post('logout', {}, first.cookie)
  assert.equal(await p.closed, 4003)
  const stale = await connect(first.cookie, p.token)
  assert.equal(stale.welcome.user, null)
  assert.notEqual(stale.token, p.token)
  await stale.state('lobby')
  q.send('ping')
  await q.next('pong')

  const third = await post('login', { email, password })
  const resumed = await connect(third.cookie, p.token)
  assert.equal((await resumed.state('room')).code, code)
  await verify(email, 'reset')
  assert.deepEqual(await Promise.all([q.closed, resumed.closed]), [4003, 4003])
  for (const { cookie } of [second, third]) {
    const expired = await connect(cookie, p.token)
    assert.equal(expired.welcome.user, null)
    assert.notEqual(expired.token, p.token)
    await expired.state('lobby')
  }
  observer.send('ping')
  await observer.next('pong')
})
