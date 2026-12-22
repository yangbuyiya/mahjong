import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'

const name = '同名牌友'
const password = 'test-password'

// Only the mailbox is stubbed. Both the browser cookie and the seat token are
// obtained through the public HTTP and WebSocket endpoints.
async function setup(t) {
  const mail = new Map()
  const server = createServer({ accounts: {
    dbPath: ':memory:',
    async sendCode({ email, purpose, code }) { mail.set(email + purpose, code) },
  } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  const site = 'http://' + host
  const sockets = []
  t.after(async () => {
    for (const ws of sockets) ws.terminate()
    await new Promise(resolve => server.close(resolve))
  })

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
  return { post, verify, connect }
}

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
  assert.equal(await host.closed, 4001)
  assert.equal(resumed.token, host.token)
  const restored = await resumed.state('game')
  assert.equal(restored.id, states[0].id)
  assert.equal(restored.seat, 0)
  assert.deepEqual(restored.game.hand, states[0].game.hand)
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
