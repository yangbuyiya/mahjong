import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { createChallenges } from './challenges.js'
import { address, nickname, originCheck, readJson, reject, replyError } from './requests.js'

const derive = promisify(scrypt)
const scryptOptions = { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 }
const sessionSeconds = 30 * 24 * 60 * 60
const digest = token => createHash('sha256').update(token).digest('hex')
const fields = {
  code: ['email', 'purpose'],
  register: ['email', 'name', 'password', 'code'],
  login: ['email', 'password'],
  reset: ['email', 'password', 'code'],
  logout: [],
}

export function createAuth({ db, sendCode, origin, onRevoke = () => {}, onLogin, onActivity, now = Date.now }) {
  const allowed = originCheck(origin)
  const challenges = createChallenges(now, sendCode)
  const secure = origin?.startsWith('https:')
  const cookieName = secure ? '__Host-mj_session' : 'mj_session'
  const flags = '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
  let busy = 0
  let closed = false
  let gamePolicy
  let site
  function checkSite(req) {
    if (site && (site.blocked() || req.siteEpoch!==site.epoch())) reject(503,'游戏正在维护，请稍后再试')
  }

  db.exec(`CREATE TABLE IF NOT EXISTS accounts (
    uid INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
    salt BLOB NOT NULL, verifier BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE TABLE IF NOT EXISTS account_sessions (
    key TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES accounts(uid), expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sessions_user ON account_sessions(uid);
  CREATE INDEX IF NOT EXISTS sessions_expiry ON account_sessions(expires);`)
  const lookup = db.prepare('SELECT uid, salt, verifier, revision FROM accounts WHERE email=?')
  const register = db.prepare(`INSERT INTO accounts(email,name,salt,verifier) VALUES(?,?,?,?)
    ON CONFLICT(email) DO NOTHING RETURNING uid,name,email`)
  const reset = db.prepare('UPDATE accounts SET salt=?, verifier=?, revision=revision+1 WHERE uid=? AND revision=?')
  const unchanged = db.prepare('SELECT uid,name,email FROM accounts WHERE uid=? AND revision=?')
  const rename = db.prepare('UPDATE accounts SET name=? WHERE uid=? RETURNING uid,name,email')
  const issue = db.prepare('INSERT INTO account_sessions(key,uid,expires) VALUES(?,?,?)')
  const identify = db.prepare(`SELECT uid,name,email,expires FROM account_sessions
    JOIN accounts USING(uid) WHERE key=?`)
  const remove = db.prepare('DELETE FROM account_sessions WHERE key=? RETURNING key')
  const revokeAll = db.prepare('DELETE FROM account_sessions WHERE uid=? RETURNING key')
  const expired = db.prepare('DELETE FROM account_sessions WHERE expires<=? RETURNING key')

  function cookieKey(req) {
    const prefix = cookieName + '='
    const value = req.headers.cookie?.split(';').map(c => c.trim()).find(c => c.startsWith(prefix))?.slice(prefix.length)
    return value && /^[a-f0-9]{64}$/.test(value) ? digest(value) : null
  }

  function find(key) {
    if (closed || !key) return null
    const row = identify.get(key)
    if (!row) return null
    if (row.expires <= now()) {
      if (remove.get(key)) onRevoke(key)
      return null
    }
    return { key, user: { uid: row.uid, name: row.name, email: row.email } }
  }

  function session(req) {
    return allowed(req) ? find(cookieKey(req)) : null
  }

  const cleanup = setInterval(() => {
    challenges.prune()
    for (const { key } of expired.all(now())) onRevoke(key)
  }, 60000).unref()

  // Credential change and session rotation commit together. Disconnect sockets
  // afterwards so callbacks cannot observe or interrupt a partial transaction.
  function rotate(req, res, change, action) {
    const previous = cookieKey(req)
    const revoked = []
    let token = '', user
    db.exec('BEGIN IMMEDIATE')
    try {
      user = change(revoked)
      if (previous && remove.get(previous)) revoked.push({ key: previous })
      if (user) {
        // A ban may have been approved while the password was being checked.
        const problem = gamePolicy?.(user.uid)
        if (problem) reject(403,problem)
        token = randomBytes(32).toString('hex')
        issue.run(digest(token), user.uid, now() + sessionSeconds * 1000)
        onActivity?.(action, user.uid, now())
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    for (const { key } of revoked) onRevoke(key)
    if (user) onLogin?.(user.uid,digest(token))
    res.setHeader('Set-Cookie', cookieName + '=' + token + flags + '; Max-Age=' + (user ? sessionSeconds : 0))
    return { user }
  }

  function validPassword(password) {
    const length = [...password].length
    return length >= 10 && length <= 128 && password.isWellFormed()
  }

  async function calculate(password, salt, before) {
    // Bound the 64 MiB scrypt jobs independently of the libuv worker count.
    if (busy >= 2) reject(429, '服务繁忙，请稍后再试')
    before?.()
    busy++
    try {
      const value = await derive(password, salt, 32, scryptOptions)
      if (closed) reject(503, '账号服务已关闭')
      return value
    } finally {
      busy--
    }
  }

  // The caller must recheck the revision inside its own write transaction.
  // This operation never issues cookies or touches game sessions or seats.
  async function verifyPassword(email, password) {
    if (!validPassword(password)) return null
    const row = lookup.get(email)
    const value = await calculate(password, row?.salt ?? randomBytes(16))
    if (!row || !timingSafeEqual(value, row.verifier) || !unchanged.get(row.uid, row.revision)) return null
    return {uid: row.uid, revision: row.revision}
  }

  async function authenticate(req, res, action, body, email, account) {
    const password = body.password
    if (!validPassword(password)) reject(400, '密码需要 10 至 128 个字符')
    const name = action === 'register' ? nickname(body.name) : null
    challenges.attempt(email, action)
    const salt = action === 'login' ? null : randomBytes(16)
    const proof = action === 'login' ? await verifyPassword(email, password) : null
    const verifier = action === 'login' ? null :
      await calculate(password, salt, () => challenges.consume(email, action, body.code))
    if (closed) reject(503, '账号服务已关闭')
    checkSite(req)
    return rotate(req, res, revoked => {
      if (action === 'register') {
        const user = register.get(email, name, salt, verifier)
        if (!user) reject(409, '该邮箱已注册')
        return user
      }
      if (action === 'reset') {
        if (!account || !reset.run(salt, verifier, account.uid, account.revision).changes) {
          reject(400, '验证码无效或已过期')
        }
        revoked.push(...revokeAll.all(account.uid))
        challenges.authenticated(email)
        return null
      }
      // A reset may have changed the hash while this login was awaiting scrypt.
      const user = proof && unchanged.get(proof.uid, proof.revision)
      if (!user) reject(401, '邮箱或密码错误')
      challenges.authenticated(email)
      return user
    }, action)
  }

  async function route(req, res) {
    if (closed) reject(503, '账号服务已关闭')
    if (!allowed(req)) reject(403, '请从游戏站点访问账号服务')
    if (req.url === '/api/account/me' && req.method === 'GET') return { user: session(req)?.user ?? null }
    const action = req.url.match(/^\/api\/account\/([a-z]+)$/)?.[1]
    if (!Object.hasOwn(fields, action)) reject(404, '接口不存在')
    if (req.method !== 'POST') reject(405, '请使用 POST 请求')
    const peer = req.socket.remoteAddress
    challenges.request(peer)
    if (action === 'logout' && req.headers['content-length'] === '0') return rotate(req, res, () => null)
    const body = await readJson(req, fields[action])
    checkSite(req)
    if (action === 'logout') return rotate(req, res, () => null)
    const email = address(body.email)
    const account = action === 'login' ? null : lookup.get(email)
    if (action === 'code') {
      await challenges.issue(email, body.purpose, !!account, peer)
      return {}
    }
    return authenticate(req, res, action, body, email, account)
  }

  return {
    canUse: allowed,
    setMailObserver: challenges.observe,
    setGamePolicy(policy) { gamePolicy = policy },
    setSitePolicy(policy) { site = policy },
    closeSessions(keys) { for (const {key} of keys) onRevoke(key) },
    verifyPassword,
    session,
    valid: key => !!find(key),
    rename: (uid, name) => rename.get(nickname(name), uid),
    async handle(req, res) {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      try {
        req.siteEpoch=site?.epoch()
        checkSite(req)
        const result=await route(req,res)
        checkSite(req)
        res.end(JSON.stringify({ ok:true,...result }))
      } catch (err) {
        replyError(req, res, err)
      }
    },
    close() {
      closed = true
      clearInterval(cleanup)
    },
  }
}
