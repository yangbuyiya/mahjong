import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import { spawnSync } from 'node:child_process'
import { createServer as httpServer, request } from 'node:http'
import { existsSync, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'
import { openAccounts } from '../server/account/index.js'
import { createFriendStore } from '../server/friends/store.js'
import { createRoomStore } from '../server/persistence/room-store.js'
import { createAdmin } from '../server/admin/index.js'
import { issueCode } from '../server/admin/setup-code.js'
import { audit } from '../server/admin/store.js'
import { operations } from '../server/admin/operations.js'
import { randomUUID } from 'node:crypto'

const email = 'operator@example.test', password = 'test-password'
const admin = '/api/admin/', game = '/api/account/'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mahjong-admin-'))
  const dbPath = join(dir, 'mahjong.sqlite')
  let now = Date.now(), server, origin, db, mail
  async function stop() {
    db?.close()
    db = null
    if (server?.listening) await new Promise(resolve => server.close(resolve))
  }
  t.after(async () => {
    await stop()
    await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100})
  })
  async function start(enabled = true) {
    await stop()
    const accounts = enabled ? {dbPath, now:() => now, async sendCode(m) { mail = m }} : undefined
    server = createServer({dbPath, accounts})
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = 'http://127.0.0.1:' + server.address().port
    db = new DatabaseSync(dbPath)
  }
  function cli(enabled = true) {
    return spawnSync(process.execPath, ['server/admin/setup-code.js'], {
      encoding:'utf8', env:{...process.env, SMTP_ENABLED:String(enabled), MAHJONG_DATA_DIR:dir},
    })
  }
  async function call(path, body, session, options = {}) {
    const headers = {origin, 'content-type':'application/json', 'x-admin-request':'1'}
    if (session?.cookie) headers.cookie = session.cookie
    if (session?.csrf) headers['x-csrf-token'] = session.csrf
    Object.assign(headers, options)
    for (const key of Object.keys(headers)) if (headers[key] === null) delete headers[key]
    const res = await fetch(origin + (path.startsWith('/') ? path : admin + path), {
      method:body === undefined ? 'GET' : 'POST', headers, body:JSON.stringify(body),
    })
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const data = await res.json()
    if (res.ok) assert.equal(data.ok, true)
    else assert.deepEqual(Object.keys(data), ['error'])
    const set = res.headers.get('set-cookie')
    return {status:res.status, data, cookie:set?.split(';')[0], set, csrf:data.csrf}
  }
  async function register(user = email, purpose = 'register') {
    const challenge = await call(game+'code', {email:user, purpose})
    assert.equal(challenge.status, 200)
    const body = {email:user, password, code:mail.code}
    if (purpose === 'register') body.name = '同名'
    const outcome = await call(game+purpose, body)
    assert.equal(outcome.status, 200)
    return outcome
  }
  function verify(code = issueCode(db, now)) {
    return call('setup/verify', {email, password, code})
  }
  async function login(address = email) {
    const result = await call('login', {email:address,password})
    assert.equal(result.status, 200)
    return result
  }
  async function bootstrap() {
    await start()
    const player = await register()
    const pending = await verify()
    assert.equal((await call('setup/confirm', {}, pending)).status, 200)
    return {player, owner:await login()}
  }
  function change(session, uid, role, version, reason='appointment') {
    return call('admins/change', {uid:String(uid), role, version:String(version), reason}, session)
  }
  return {
    start, stop, cli, call, register, verify, login, bootstrap, change, tick(ms) { now += ms },
    dbPath, get db() { return db }, get origin() { return origin }, get now() { return now },
  }
}

test('未启用账号时关闭后台和取码，存量账号保留，游客仍能开局', async t => {
  const app = fixture(t)
  assert.notEqual(app.cli().status, 0)
  assert.equal(existsSync(app.dbPath), false)
  await app.start(false)
  assert.deepEqual((await app.call('status')).data, {ok:true,state:'disabled'})
  const ws = new WebSocket(app.origin.replace('http:', 'ws:')+'/ws', {origin:app.origin})
  const messages = on(ws, 'message', {signal:AbortSignal.timeout(5000)})
  try {
    await once(ws, 'open')
    ws.send(JSON.stringify({type:'hello',name:'游客'}))
    ws.send(JSON.stringify({type:'practice'}))
    for await (const [raw] of messages) {
      const message = JSON.parse(raw)
      if (message.type === 'state' && message.screen === 'game') break
    }
  } finally {
    ws.terminate()
  }
  await app.start()
  await app.register()
  assert.equal((await app.call('status')).data.state, 'setup')
  await app.start(false)
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1)
  assert.equal((await app.call('status')).data.state, 'disabled')
  for (const path of ['login','setup/verify','setup/confirm','setup/cancel']) {
    assert.equal((await app.call(path, {})).status, 503)
  }
  assert.notEqual(app.cli().status, 0)
  await app.start()
  assert.equal((await app.call('status')).data.state, 'setup')
})

test('共用密码计算上限，无副作用验证期间重置密码使旧凭据失效', async t => {
  const {dbPath} = fixture(t)
  const callback = () => assert.fail('密码校验不应触发游戏会话回调')
  const accounts = openAccounts({dbPath, onLogin:callback}, callback)
  const {db, auth} = accounts
  try {
    const {scryptSync} = await import('node:crypto')
    const salt = Buffer.alloc(16)
    const hash = scryptSync(password,salt,32,{N:65536,r:8,p:2,maxmem:96*1024*1024})
    db.prepare("INSERT INTO accounts(uid,name,email,salt,verifier) VALUES(1,'玩家',?,?,?)").run(email,salt,hash)
    const a = auth.verifyPassword(email, password), b = auth.verifyPassword(email, password)
    await assert.rejects(auth.verifyPassword(email, password), {cause:429})
    db.exec('UPDATE accounts SET revision=revision+1')
    assert.deepEqual(await Promise.all([a,b]), [null,null])
    assert.deepEqual(await auth.verifyPassword(email, password), {uid:1,revision:2})
    assert.equal(db.prepare('SELECT 1 FROM account_sessions').get(), undefined)
  } finally { accounts.close() }
})

test('在旧版表结构上重复启用后台不改写账号、好友、个人战绩和牌局快照', t => {
  const {dbPath} = fixture(t)
  const accounts = openAccounts({dbPath})
  const {db} = accounts
  try {
    createFriendStore(db)
    createRoomStore(db,accounts.history)
    db.exec(`INSERT INTO accounts VALUES(1,'甲','a@example.test',zeroblob(16),zeroblob(32),1),
      (2,'乙','b@example.test',zeroblob(16),zeroblob(32),1);
      INSERT INTO friend_pairs VALUES(1,2,1,'request',1);
      INSERT INTO history VALUES(1,'event',1000,'friend',0,5,1,'{}');
      INSERT INTO game_rooms VALUES('123456','{}');
      INSERT INTO game_snapshots VALUES('123456','hand','{}')`)
    const read = () => ['accounts','friend_pairs','history','game_snapshots'].map(table =>
      db.prepare('SELECT * FROM ' + table).all())
    const before = read()
    for (let i = 0; i < 2; i++) {
      const service = createAdmin({accounts,db})
      assert.equal(db.prepare('SELECT 1 FROM admin_setup').get(), undefined)
      assert.equal(db.prepare('SELECT 1 FROM admin_sessions').get(), undefined)
      assert.ok(issueCode(db))
      service.close()
      assert.deepEqual(read(), before)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    }
  } finally { accounts.close() }
})

test('取码仅显示一次，重新发码、五次错误、超时和重启使旧码失效', async t => {
  const app = fixture(t)
  await app.start()
  await app.register()
  assert.notEqual(app.cli(false).status, 0)
  const output = app.cli()
  assert.equal(output.status, 0)
  const code = output.stdout.match(/[a-f0-9]{32}/g)
  assert.equal(code.length, 1)
  assert.ok(!output.stderr.includes(code[0]))
  assert.notEqual(app.db.prepare('SELECT key FROM admin_setup').get().key,code[0])
  const next = issueCode(app.db, app.now)
  for (let i=0; i<5; i++) assert.equal((await app.verify(code[0])).status, 401)
  assert.equal((await app.verify(next)).status, 401)
  const expired = issueCode(app.db, app.now)
  app.tick(600000)
  assert.equal((await app.verify(expired)).status, 401)
  const previous = issueCode(app.db, app.now)
  await app.start()
  assert.equal((await app.verify(previous)).status, 401)
  assert.equal((await app.call('setup/code')).status, 404)
  assert.equal((await app.call('setup/issue', {})).status, 404)
})

test('向导只确认本人，取消、发新码、到期和密码重置均能中断确认', async t => {
  const app = fixture(t)
  await app.start()
  await app.register()
  const first = await app.verify()
  assert.equal(first.status, 200)
  assert.deepEqual(first.data.user, {uid:1, name:'同名', email:'o***@example.test'})
  assert.match(first.set, /Path=\/api\/admin\/; HttpOnly; SameSite=Strict/)
  assert.equal((await app.call('overview', undefined, first)).status, 401)
  assert.equal((await app.call('setup/confirm', {uid:'2'}, first)).status, 400)
  assert.equal((await app.call('setup/confirm',{},first,{'x-csrf-token':null})).status, 403)
  assert.equal((await app.call('setup/cancel',{},first)).status, 200)
  const confirm = ticket => app.call('setup/confirm',{},ticket)
  assert.equal((await confirm(first)).status, 401)
  const old = await app.verify()
  const replacement = await app.verify()
  assert.equal((await confirm(old)).status, 401)
  app.tick(120000)
  assert.equal((await confirm(replacement)).status, 401)
  const code = issueCode(app.db, app.now)
  app.tick(590000)
  const pending = await app.verify(code)
  assert.equal(pending.data.expires, app.now+10000)
  app.tick(10001)
  assert.equal((await confirm(pending)).status, 401)
  const beforeReset = await app.verify()
  await app.register(email,'reset')
  assert.equal((await confirm(beforeReset)).status, 401)
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM admin_roles').get().n,0)
})

test('取码到确认全流程，审计失败回滚、并发只成功一次，重启和空名单不重新开放', async t => {
  const app = fixture(t)
  await app.start()
  await app.register()
  const code = app.cli().stdout.match(/[0-9a-f]{32}/)[0]
  const attempts = await Promise.all([app.verify(code), app.verify(code)])
  assert.deepEqual(attempts.map(a=>a.status).sort(), [200,401])
  const ticket = attempts.find(a=>a.status===200)
  const confirm = () => app.call('setup/confirm',{},ticket)
  app.db.exec(`CREATE TRIGGER break_audit BEFORE INSERT ON admin_audit WHEN NEW.result='success'
    BEGIN SELECT RAISE(ABORT, 'private error'); END`)
  const failed = await confirm()
  assert.equal(failed.status,503)
  assert.ok(!failed.data.error.includes('private error'))
  assert.equal(app.db.prepare('SELECT 1 FROM admin_roles').get(),undefined)
  assert.equal((await app.call('status')).data.state,'setup')
  app.db.exec('DROP TRIGGER break_audit')
  const race = await Promise.all([confirm(),confirm()])
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action='confirm' AND result='success'").get().n,1)
  assert.equal((await app.call('status')).data.state,'login')
  const owner = await app.login()
  await app.start()
  assert.equal((await app.call('me',undefined,owner)).status,401)
  assert.equal((await app.login()).data.user.role,'super')
  app.db.exec('DELETE FROM admin_roles')
  await app.start()
  assert.equal((await app.call('status')).data.state,'login')
  assert.notEqual(app.cli().status,0)
  assert.equal((await confirm()).status,409)
})

test('独立游戏和后台登录退出、重置、拒绝普通账号，私密凭据不被记录', async t => {
  const app = fixture(t)
  const {player, owner} = await app.bootstrap()
  assert.ok(!owner.set.includes('mj_session='))
  const same = {...owner, cookie:player.cookie+'; '+owner.cookie}
  assert.equal((await app.call('me',undefined,player)).status,401)
  assert.equal((await app.call(game+'me',undefined,owner)).data.user,null)
  assert.equal((await app.call('logout',{},same)).status,200)
  assert.equal((await app.call(game+'me',undefined,same)).data.user.uid,1)
  assert.equal((await app.call('me',undefined,same)).status,401)
  const second = await app.login()
  assert.equal((await app.call(game+'logout',{},player)).status,200)
  assert.equal((await app.call('me',undefined,second)).status,200)
  await app.register('other@example.test')
  const results = []
  for (const [name, pass] of [['other@example.test',password],['dummy@example.test',password],[email,'<private-value>']]) {
    const denied = await app.call('login',{email:name,password:pass})
    assert.equal(denied.status,401)
    assert.equal(denied.set,null)
    results.push(denied.data.error)
  }
  assert.equal(new Set(results).size,1)
  const events = app.db.prepare('SELECT * FROM admin_audit').all()
  assert.equal(events[0].actorType,'system')
  assert.ok(events.some(e=>e.actor===1 && e.actorType==='account'))
  assert.equal(events.filter(e=>e.action==='login' && e.actorType==='anonymous' && e.actor===null).length,3)
  const records = JSON.stringify([events,app.db.prepare('SELECT * FROM admin_sessions').all()])
  for (const token of [email,password,'private-value',owner.csrf,second.cookie.split('=')[1]]) {
    assert.ok(!records.includes(token))
  }
  await app.register(email,'reset')
  assert.equal((await app.call('me',undefined,second)).status,401)
})

test('定时查询不延长 30 分钟空闲上限，主动请求不突破 12 小时', async t => {
  const app = fixture(t)
  const {owner} = await app.bootstrap()
  app.tick(29*60000)
  assert.equal((await app.call('me',undefined,owner)).data.expires,owner.data.expires)
  assert.equal((await app.call('overview',undefined,owner)).status,200)
  app.tick(60000)
  assert.equal((await app.call('me',undefined,owner)).status,401)
  const active = await app.login()
  for (let i=0; i<36; i++) {
    app.tick(20*60000)
    const res = await app.call('me',undefined,active,{'x-admin-activity':'1'})
    assert.equal(res.status,i===35 ? 401 : 200)
  }
})

test('来源、请求格式、凭据、权限限制与独立限频，失败日志只保留固定字段', async t => {
  const app = fixture(t)
  const {owner} = await app.bootstrap()
  for (const headers of [{origin:null},{origin:'https://invalid.test'},{'x-admin-request':null},
    {'x-csrf-token':'0'.repeat(64)},{'x-csrf-token':null}]) {
    assert.equal((await app.call('logout',{},owner,headers)).status,403)
  }
  assert.equal((await app.call('me',undefined,owner,{origin:'https://elsewhere.test'})).status,403)
  assert.equal((await app.call('logout',{},owner,{'content-type':'text/plain'})).status,415)
  assert.equal((await app.call('logout',{bad:'a'.repeat(4096)},owner)).status,413)
  assert.equal((await app.call('logout',undefined,owner)).status,405)
  assert.equal((await app.call('admins/change',{raw:'<tag>\nprivate-value'},owner)).status,400)
  assert.equal((await app.call('me',undefined,owner)).status,200)
  assert.equal((await app.call('unimplemented',undefined,owner)).status,404)
  const attempt = () => app.call('login',{email:'intruder@example.test',password:'bad'})
  for (let i=0; i<10; i++) assert.equal((await attempt()).status,401)
  for (let i=0; i<5; i++) assert.equal((await attempt()).status,429)
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE reason='rate_limit'").get().n,1)
  assert.equal((await app.call(game+'login',{email,password})).status,200)
  app.tick(15*60000)
  assert.equal((await attempt()).status,401)
  assert.ok(!JSON.stringify(app.db.prepare('SELECT * FROM admin_audit').all()).includes('private-value'))
  await app.stop()
  await app.start()
  assert.equal(app.db.prepare("SELECT SUM(count) AS n FROM admin_audit WHERE reason='rate_limit'").get().n,5)
})

function colleagues(db, last) {
  const insert = db.prepare(`INSERT INTO accounts(uid,name,email,salt,verifier)
    SELECT ?,name,?,salt,verifier FROM accounts WHERE uid=1`)
  for (let uid=2; uid<=last; uid++) insert.run(uid, 'person'+uid+'@example.test')
}

test('运营接口逐项拒绝未授权查询、写操作及导出，权限即时生效',async t=>{
  const app=fixture(t)
  await app.start(false)
  for (const [key] of operations) assert.ok((await app.call(key)).status>=400)
  await app.start()
  const guest=await app.register()
  for (const [key,route] of operations) {
    const data=route.fields && Object.fromEntries(route.fields.map(k=>[k,'1']))
    assert.equal((await app.call(key,data,guest)).status,401,key)
  }
  const proof=await app.verify()
  await app.call('setup/confirm',{},proof)
  const owner=await app.login()
  colleagues(app.db,4)
  await app.change(owner,2,'admin',1)
  await app.change(owner,3,'viewer',2)
  const manager=await app.login('person2@example.test')
  const viewer=await app.login('person3@example.test')
  const staff=[owner,manager,viewer,guest,undefined]
  for (const [key,route] of operations) {
    const query=key==='rooms/detail'?'?code=123456':key==='games/detail'?'?id=1&snapshot=0':
      !route.fields && key.startsWith('players/')?'?uid=4':''
    const data=route.fields && Object.fromEntries(route.fields.map(k=>[k,k==='requestId'?randomUUID():'invalid']))
    for(const [i,s] of staff.entries()) {
      const result=await app.call(key+query,data,s)
      const writer=route.fields || key==='players/bans'|| key==='players/notes'
      if (i>=3) assert.equal(result.status,401,key)
      else if (i===2 && writer || i===1 && key==='games/export') assert.equal(result.status,403,key)
      else if (route.fields) assert.ok([400,404,409].includes(result.status),key+' '+result.status)
      else if (key.endsWith('/detail') && !key.startsWith('players')) assert.equal(result.status,404,key)
      else assert.equal(result.status,200,key)
      if (result.status!==200) assert.deepEqual(Object.keys(result.data),['error'])
    }
    if (data) {
      for (const headers of [{origin:'https://unrelated.example'},{'x-csrf-token':null}]) {
        assert.equal((await app.call(key,data,owner,headers)).status,403,key)
      }
    }
  }
  await app.change(owner,2,'remove',3)
  for (const [key,route] of operations) {
    const data=route.fields && Object.fromEntries(route.fields.map(k=>[k,'1']))
    assert.equal((await app.call(key,data,manager)).status,401,key)
  }
})

test('请求编号跨重启和跨目标去重，操作日志保留操作者范围并排除正文', async t=>{
  const app=fixture(t)
  const {owner}=await app.bootstrap()
  colleagues(app.db,5)
  await app.change(owner,2,'admin',1)
  const manager=await app.login('person2@example.test')
  const body=async(uid,requestId)=>({uid:String(uid),requestId,
    version:(await app.call('players/detail?uid='+uid,undefined,owner)).data.player.version,text:'仅限内部的备注样本'})
  const note=await body(4,randomUUID())
  assert.equal((await app.call('players/note',note,manager)).status,200)
  assert.equal((await app.call('players/note',note,manager)).status,409)
  assert.equal((await app.call('players/note',await body(5,note.requestId),manager)).status,409)
  assert.equal((await app.call('players/note',await body(5,randomUUID()),owner)).status,200)
  const path='audit?action=note&result=success'
  assert.equal((await app.call(path,undefined,manager)).data.total,1)
  const all=(await app.call(path,undefined,owner)).data
  assert.equal(all.total,2)
  assert.deepEqual(all.items.map(i=>i.target),[5,4])
  assert.ok(!JSON.stringify(all).includes(note.text))
  await app.start()
  const again=await app.login('person2@example.test')
  assert.equal((await app.call('players/note',note,again)).status,409)
  assert.equal((await app.call(path,undefined,again)).data.total,1)
  assert.equal((await app.call('players/notes?uid=4',undefined,again)).data.total,1)
})

test('三种角色逐项鉴权，游戏登录持有者和匿名访客都不能取得后台访问权', async t => {
  const app = fixture(t)
  const {player, owner} = await app.bootstrap()
  colleagues(app.db,4)
  assert.equal((await app.change(owner,2,'admin',1)).status,200)
  assert.equal((await app.change(owner,3,'viewer',2)).status,200)
  const manager = await app.login('person2@example.test')
  const viewer = await app.login('person3@example.test')
  const subjects = [owner,manager,viewer,player,undefined]
  const table = [
    ['status', [200,200,200,200,200]],
    ['me', [200,200,200,401,401]],
    ['overview', [200,200,200,401,401]],
    ['trends?days=7', [200,200,200,401,401]],
    ['trends?days=30', [200,200,200,401,401]],
    ['admins', [200,403,403,401,401]],
    ['admins/lookup?uid=4', [200,403,403,401,401]],
    ['audit', [200,200,403,401,401]],
    ['audit?uid=1', [200,403,403,401,401]],
    ['admins/export', [404,404,404,404,404]],
  ]
  for (const [path, expected] of table) {
    for (const [i, subject] of subjects.entries()) {
      assert.equal((await app.call(path,undefined,subject)).status,expected[i],path+' '+i)
    }
  }
  for (const [i, subject] of subjects.entries()) {
    const res = await app.change(subject,4,'admin',3)
    assert.equal(res.status,[200,403,403,401,401][i])
  }
  for (const path of ['trends?days=1','trends?days=7&days=30','trends','admins?page=0',
    'audit?from=2026-02-29','audit?from=2027-03-01&to=2026-12-31','audit?result=other','audit?raw=1']) {
    assert.equal((await app.call(path,undefined,owner)).status,400,path)
  }
  for (const [i, subject] of subjects.entries()) {
    assert.equal((await app.call('logout',{},subject)).status,[200,200,200,401,401][i])
  }
})

test('按完整编号核对，保护最后一名超管，并发更新、重复操作不重复授予', async t => {
  const app = fixture(t)
  const {owner} = await app.bootstrap()
  colleagues(app.db,22)
  const get = key => app.call('admins/lookup?uid='+key,undefined,owner)
  for (const bad of ['0','-1','01','2.0','1e1','同名','9007199254740992','2&uid=3']) {
    assert.equal((await get(bad)).status,400,bad)
  }
  assert.equal((await get('23')).status,404)
  const lookup = (await get('2')).data
  assert.deepEqual(lookup.user,{uid:2,name:'同名',email:'p***@example.test',role:null})
  assert.equal(lookup.version,1)
  assert.equal((await app.change(owner,23,'super',1)).status,404)
  assert.equal((await app.change(owner,2,'super',1,'<mark>private-value')).status,400)
  assert.equal((await app.change(owner,2,'owner',1)).status,400)
  assert.equal((await app.change(owner,1,'remove',1)).status,409)
  assert.equal((await app.change(owner,1,'admin',1)).status,409)
  assert.equal((await app.change(owner,2,'super',1)).status,200)
  assert.equal((await app.change(owner,2,'super',1)).status,409)
  const other = await app.login('person2@example.test')
  const race = await Promise.all([
    app.change(owner,1,'viewer',2,'transfer'), app.change(other,2,'admin',2,'correction'),
  ])
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
  const gone = race[0].status === 200 ? owner : other
  const remaining = gone === owner ? other : owner
  assert.equal((await app.call('me',undefined,gone)).status,401)
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM admin_roles WHERE role='super'").get().n,1)
  for (let uid=3; uid<=22; uid++) assert.equal((await app.change(remaining,uid,'viewer',uid)).status,200)
  const page = (await app.call('admins?page=2',undefined,remaining)).data
  assert.equal(page.total,22)
  assert.equal(page.version,23)
  assert.deepEqual(page.items.map(record=>record.uid),[21,22])
  assert.equal((await app.call('admins/lookup?uid=1',undefined,remaining)).data.user.uid,1)
  assert.ok(!JSON.stringify(app.db.prepare('SELECT * FROM admin_audit').all()).includes('private-value'))
})

test('审计写入失败整体回滚，成功撤权后两台设备和重新授权均不复活旧凭据', async t => {
  const app = fixture(t)
  const {owner} = await app.bootstrap()
  const player = await app.register('second@example.test')
  await app.change(owner,2,'admin',1)
  const devices = [await app.login('second@example.test'), await app.login('second@example.test')]
  const revoke = () => app.change(owner,2,'remove',2,'departure')
  app.db.exec(`CREATE TRIGGER deny_success BEFORE INSERT ON admin_audit WHEN NEW.result='success'
    BEGIN SELECT RAISE(ABORT, 'private-value'); END`)
  assert.equal((await revoke()).status,503)
  const denied = await app.call('login',{email,password})
  assert.equal(denied.status,503)
  assert.equal(denied.set,null)
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM admin_sessions').get().n,3)
  assert.equal((await app.call('admins',undefined,owner)).data.version,2)
  for (const device of devices) assert.equal((await app.call('overview',undefined,device)).status,200)
  app.db.exec('DROP TRIGGER deny_success')
  assert.equal((await revoke()).status,200)
  for (const device of devices) assert.equal((await app.call('overview',undefined,device)).status,401)
  assert.equal((await app.call('login',{email:'second@example.test',password})).status,401)
  assert.equal((await app.change(owner,2,'viewer',3)).status,200)
  for (const device of devices) assert.equal((await app.call('me',undefined,device)).status,401)
  assert.equal((await app.call(game+'me',undefined,player)).data.user.uid,2)
  assert.equal((await app.login('second@example.test')).data.user.role,'viewer')
  const item = (await app.call('audit?uid=2&action=change&result=success',undefined,owner)).data
  assert.equal(item.total,3)
  const drop = item.items[1]
  assert.deepEqual([drop.actor,drop.target,drop.before,drop.after,drop.reason],[1,2,'admin',null,'departure'])
  assert.ok(!JSON.stringify(item).includes('private-value'))
})

test('同时间审计按编号稳定分页，日期按北京时间，普通管理员只看到本人事件和总数', async t => {
  const app = fixture(t)
  const {owner} = await app.bootstrap()
  colleagues(app.db,2)
  await app.change(owner,2,'admin',1)
  const member = await app.login('person2@example.test')
  const at = Date.parse('2026-12-20T16:00:00Z')
  const record = time => audit(app.db,time,{actor:2, action:'access', result:'denied', reason:'forbidden'})
  record(at-1)
  for (let i=0; i<23; i++) record(at)
  audit(app.db,at,{actor:1, action:'access', result:'denied', reason:'forbidden'})
  const path = 'audit?from=2026-12-21&to=2026-12-21&action=access&result=denied'
  const first = (await app.call(path,undefined,member)).data
  assert.equal(first.total,23)
  assert.equal(first.items.length,20)
  record(at)
  const second = (await app.call(path+'&page=2&snapshot='+first.snapshot,undefined,member)).data
  assert.equal(second.total,23)
  assert.equal(second.items.length,3)
  const all = first.items.concat(second.items)
  assert.equal(new Set(all.map(e=>e.id)).size,23)
  assert.ok(all.every((event,i) => event.actor===2 && (!i || event.id<all[i-1].id)))
  assert.equal((await app.call(path,undefined,owner)).data.total,25)
  assert.equal((await app.call(path+'&uid=2',undefined,member)).data.total,24)
  assert.equal((await app.call(path+'&uid=1',undefined,member)).status,403)
})

test('生产 HTTPS Cookie 仅限后台，核验期间改变角色版本或重置密码不签发凭据', async t => {
  const {dbPath} = fixture(t)
  const accounts = openAccounts({dbPath})
  const {db} = accounts
  const origin = 'https://mj.example.test'
  const service = createAdmin({accounts,db,origin})
  const server = httpServer(service.handle)
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    db.exec(`INSERT INTO accounts VALUES(1,'玩家','operator@example.test',zeroblob(16),zeroblob(32),1);
      INSERT INTO admin_roles VALUES(1,'super',1);
      UPDATE admin_state SET initialized=1,version=1`)
    function login(headers={}) {
      return new Promise((resolve,reject)=>{
        const req = request({
          host:'127.0.0.1',port:server.address().port,method:'POST',path:admin+'login',
          headers:{host:'mj.example.test',origin,'content-type':'application/json','x-admin-request':'1',...headers},
        }, res=>{
          res.resume()
          res.on('end',()=>resolve({status:res.statusCode, cookie:res.headers['set-cookie']?.[0]}))
        })
        req.on('error',reject)
        req.end(JSON.stringify({email,password}))
      })
    }
    assert.equal((await login({host:'other.test',origin:'https://other.test'})).status,403)
    assert.equal((await login({origin:'http://mj.example.test'})).status,403)
    for (const sql of [
      'UPDATE admin_roles SET version=version+1',
      'UPDATE accounts SET revision=revision+1',
    ]) {
      const started = Promise.withResolvers(), finish = Promise.withResolvers()
      accounts.auth.verifyPassword = () => { started.resolve(); return finish.promise }
      const attempted = login()
      await started.promise
      db.exec(sql)
      finish.resolve({uid:1,revision:1})
      const denied = await attempted
      assert.equal(denied.status,401)
      assert.equal(denied.cookie,undefined)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_sessions').get().n,0)
    }
    accounts.auth.verifyPassword = async () => ({uid:1,revision:2})
    const success = await login()
    assert.equal(success.status,200)
    assert.match(success.cookie,/^__Secure-mj_admin_session=[a-f0-9]{64}; Path=\/api\/admin\/; HttpOnly; SameSite=Strict; Secure;/)
    assert.ok(!success.cookie.includes('Domain='))
  } finally {
    await new Promise(resolve=>server.close(resolve))
    service.close()
    accounts.close()
  }
})
