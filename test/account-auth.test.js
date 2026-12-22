import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createAuth } from '../server/account/auth.js'

const email = 'player@example.test'
const password = '0123456789'
const name = '天府'

async function setup(t, { origin, deliver } = {}) {
  let now = 100000
  const db = new DatabaseSync(':memory:')
  const sent = [], revoked = []
  const auth = createAuth({
    db, origin, now: () => now, onRevoke: key => revoked.push(key),
    async sendCode(mail) { sent.push(mail); await deliver?.(mail) },
  })
  const server = createServer(auth.handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    auth.close()
    db.close()
  })
  const port = server.address().port
  const site = origin ?? 'http://127.0.0.1:' + port
  const host = new URL(site).host
  function call(action, body, cookie = '', overrides = {}) {
    const headers = { host, origin: site, cookie, 'content-type': 'application/json', ...overrides }
    for (const key of Object.keys(headers)) if (headers[key] === null) delete headers[key]
    return new Promise((resolve, reject) => {
      const req = request({
        port, host: '127.0.0.1', path: '/api/account/' + action, headers,
        method: body === undefined ? 'GET' : 'POST',
      }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString())
            const set = res.headers['set-cookie']?.[0]
            assert.equal(res.headers['cache-control'], 'no-store')
            if (res.statusCode < 300) assert.equal(result.ok, true)
            else assert.deepEqual(Object.keys(result), ['error'])
            resolve({ status: res.statusCode, result, set, cookie: set?.split(';')[0] })
          } catch (err) { reject(err) }
        })
      })
      req.on('error', reject)
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
  }
  async function code(address = email, purpose = 'register') {
    const response = await call('code', { email: address, purpose })
    assert.deepEqual(response.result, { ok: true })
    const mail = sent.at(-1)
    assert.match(mail.code, /^\d{6}$/)
    assert.equal(mail.purpose, purpose)
    return mail.code
  }
  async function register(address = email, cookie) {
    const result = await call('register', { email: address, name, password, code: await code(address) }, cookie)
    assert.equal(result.status, 200)
    return result
  }
  function session(cookie, overrides = {}) {
    return auth.session({ method: 'GET', url: '/ws', headers: { host, origin: site, upgrade: 'websocket', cookie, ...overrides } })
  }
  return { db, auth, call, code, register, sent, revoked, session, tick(ms) { now += ms } }
}

test('邮箱账号只接受本站来源和规定 JSON 格式，回环本机可用，禁止额外恢复凭据', async t => {
  const { call, sent, auth } = await setup(t)
  const send = { email, purpose: 'register' }
  for (const headers of [
    { origin: null }, { origin: 'null' }, { origin: 'https://other.test' },
    { origin: 'http://localhost.example.test', host: 'localhost.example.test' },
    { origin: 'http://192.168.0.3', host: '192.168.0.3' },
  ]) assert.equal((await call('code', send, '', headers)).status, 403)
  assert.equal((await call('code', send, '', { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call('code', '[')).status, 400)
  assert.equal((await call('code', { ...send, email: 'a'.repeat(4100) })).status, 413)
  for (const body of [
    { ...send, email: 'a@example.test,b@example.test' }, { ...send, email: 'a@example.test\r\ncc:c@test.com' },
    { ...send, purpose: 'recovery' }, { ...send, uid: 1 }, [], null,
  ]) assert.equal((await call('code', body)).status, 400)
  assert.equal((await call('reset', { email, password, recoveryCode: '123456' })).status, 400)
  assert.equal((await call('register', { email, name: name.repeat(7), password, code: '123456' })).status, 400)
  for (const bad of ['short', '1'.repeat(129)]) {
    assert.equal((await call('register', { email, password: bad, name, code: '123456' })).status, 400)
  }
  assert.equal(sent.length, 0)
  assert.equal(auth.canUse({ method:'GET', url:'/ws', headers:{host:'localhost'} }), false)
  assert.equal((await call('me', undefined, '', { origin: null })).result.user, null)
})

test('验证码按邮箱和用途隔离，60 秒后可重发，旧码、十分钟过期码和超次尝试失效', async t => {
  const { call, tick, code, sent } = await setup(t)
  const first = await code()
  const submit = (value, address = email) => call('register', { email: address, password, name, code: value })
  assert.equal((await submit(first, 'other@example.test')).status, 400)
  assert.equal((await call('reset', { email, password, code: first })).status, 400)
  tick(59999)
  assert.equal((await call('code', { email, purpose:'register' }, '', { 'x-forwarded-for':'192.0.2.1' })).status, 429)
  assert.equal(sent.length, 1)
  tick(1)
  const second = await code()
  if (first !== second) assert.equal((await submit(first)).status, 400)
  tick(600000)
  assert.equal((await submit(second)).status, 400)
  const third = await code()
  const wrong = third === '000000' ? '000001' : '000000'
  for (let i=0; i<5; i++) assert.equal((await submit(wrong)).status, 400)
  assert.equal((await submit(third)).status, 400)
  for (let i=0; i<4; i++) await submit(wrong)
  assert.equal((await submit(wrong)).status, 429)
  tick(15 * 60000)
  assert.equal((await submit(await code())).status, 200)
})

test('投递完成前及发送失败后均不能用码，错误不能回显邮件或 SMTP 详情', async t => {
  const ready = Promise.withResolvers()
  const result = Promise.withResolvers()
  const { call } = await setup(t, { deliver(mail) { ready.resolve(mail.code); return result.promise } })
  const sending = call('code', { email, purpose: 'register' })
  const code = await ready.promise
  const submit = () => call('register', { email, password, name, code })
  assert.equal((await submit()).status, 400)
  result.reject(new Error('SMTP ' + email + ':' + code))
  const failed = await sending
  assert.equal(failed.status, 503)
  assert.equal(failed.result.error.includes(code), false)
  assert.equal(failed.result.error.includes(email), false)
  assert.doesNotMatch(failed.result.error, /SMTP/)
  assert.equal((await submit()).status, 400)
})

test('同一验证码并发只成功一次，注册后自动登录，HTTPS 只保存会话摘要', async t => {
  const { auth, call, code, db, session, revoked, tick } = await setup(t, { origin:'https://play.example.test' })
  const body = { email:'  PLAYER@EXAMPLE.TEST ', password, name, code: await code() }
  const attempts = await Promise.all([call('register', body), call('register', body)])
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400])
  const { set, cookie, result } = attempts.find(r => r.status === 200)
  assert.match(set, /^__Host-mj_session=/)
  assert.match(set, /HttpOnly/)
  assert.match(set, /SameSite=Lax/)
  assert.match(set, /; Secure/)
  assert.deepEqual(result.user, { uid:1, name, email })
  assert.equal(session(cookie, { origin: undefined }), null)
  assert.equal(session(cookie, { origin: 'http://play.example.test' }), null)
  assert.equal(session(cookie, { host:'other.example.test' }), null)
  const { key, user } = session(cookie)
  assert.deepEqual(user, result.user)
  assert.equal(auth.valid(key), true)
  assert.equal(db.prepare('SELECT key FROM account_sessions').get().key, key)
  assert.notEqual(key, cookie.split('=')[1])
  auth.rename(user.uid, '新昵称')
  assert.equal((await call('me', undefined, cookie, { origin: null })).result.user.name, '新昵称')
  tick(30 * 24 * 3600000)
  assert.equal(auth.valid(key), false)
  assert.equal(session(cookie), null)
  assert.deepEqual(revoked, [key])
})

test('显式回环地址允许 HTTP，注册和登录换号只撤销当前设备，独立盐与退出有效', async t => {
  const { register, db, session, call, revoked } = await setup(t, { origin:'http://127.0.0.1:3000' })
  const first = await register()
  assert.doesNotMatch(first.set, /Secure/)
  const a = session(first.cookie)
  const other = await call('login', { email, password })
  assert.deepEqual(session(other.cookie).user, a.user)
  const second = await register('b@example.test', first.cookie)
  const b = session(second.cookie)
  assert.equal(session(first.cookie), null)
  assert.ok(session(other.cookie))
  assert.deepEqual(revoked, [a.key])
  const users = db.prepare('SELECT salt,verifier FROM accounts').all()
  assert.notDeepEqual(users[0].salt, users[1].salt)
  assert.notDeepEqual(users[0].verifier, users[1].verifier)
  const back = await call('login', { email, password }, second.cookie)
  assert.deepEqual(revoked, [a.key, b.key])
  assert.deepEqual(session(back.cookie).user, a.user)
  const logout = await call('logout', {}, back.cookie)
  assert.match(logout.set, /Max-Age=0/)
  assert.equal(session(back.cookie), null)
  assert.ok(session(other.cookie))
})

test('并发重置期间旧密码登录不能留下有效会话，所有设备失效且新密码沿用原编号', async t => {
  const { call, register, session, code, revoked } = await setup(t)
  const original = await register()
  const other = await call('login', { email, password })
  const keys = [original, other].map(r => session(r.cookie).key)
  const reset = { email, password: 'new password!', code: await code(email, 'reset') }
  const [done, concurrent] = await Promise.all([call('reset', reset, original.cookie), call('login', { email, password })])
  assert.equal(done.status, 200)
  assert.equal(done.result.user, null)
  assert.match(done.set, /Max-Age=0/)
  for (const key of keys) assert.ok(revoked.includes(key))
  for (const r of [original, other, concurrent]) assert.equal(session(r.cookie), null)
  assert.equal((await call('reset', reset)).status, 400)
  assert.equal((await call('login', { email, password })).status, 401)
  const login = await call('login', { email, password: reset.password })
  assert.deepEqual(login.result.user, original.result.user)
})
