import { createHmac, timingSafeEqual } from 'node:crypto'
import { audit, digest, publicUser, random, transaction } from './store.js'
import { fail } from './errors.js'

const idle = 30 * 60 * 1000
const lifetime = 12 * 60 * 60 * 1000

export function createAccess({db, auth, origin, now, generation}) {
  const secure = origin?.startsWith('https:')
  const prefix = (secure ? '__Secure-' : '') + 'mj_admin_'
  const flags = '; Path=/api/admin/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : '')
  const csrfSecret = random()
  const csrf = token => createHmac('sha256', csrfSecret).update(token).digest('hex')
  const current = db.prepare('SELECT * FROM admin_state WHERE id=1 AND generation=?')
  const account = db.prepare('SELECT uid,name,email FROM accounts WHERE uid=? AND revision=?')
  const pending = db.prepare("SELECT * FROM admin_setup WHERE kind='pending' AND key=?")
  const challenge = db.prepare("SELECT * FROM admin_setup WHERE kind='code' AND attempts < 5")
  const session = db.prepare(`SELECT s.key,s.uid,s.active,s.expires,a.name,a.email,r.role
    FROM admin_sessions s JOIN accounts a ON s.uid=a.uid AND s.revision=a.revision
    JOIN admin_roles r ON s.uid=r.uid AND r.version=s.version WHERE s.key=?`)

  function state() {
    const value = current.get(generation)
    if (!value?.pid) fail('unavailable')
    return value
  }

  function cookie(req, kind) {
    const start = prefix + kind + '='
    const items = req.headers.cookie?.split(';').map(c => c.trim()).filter(c => c.startsWith(start))
    const token = items?.length === 1 && items[0].slice(start.length)
    return token && /^[0-9a-f]{64}$/.test(token) ? token : ''
  }

  function set(res, kind, token, ms) {
    res.setHeader('Set-Cookie', prefix + kind + '=' + token + flags + '; Max-Age=' + Math.floor(ms / 1000))
  }

  function checkCsrf(req, token) {
    const input = req.headers['x-csrf-token']
    if (!/^[0-9a-f]{64}$/.test(input) || !timingSafeEqual(Buffer.from(input), Buffer.from(csrf(token)))) fail('csrf')
  }

  function openSetup() {
    if (state().initialized || db.prepare('SELECT 1 FROM admin_roles LIMIT 1').get()) fail('closed')
  }

  async function verify({email, password, code}, res) {
    openSetup()
    const item = challenge.get()
    if (!item || item.expires <= now()) fail('expired')
    if (!timingSafeEqual(Buffer.from(item.key), Buffer.from(digest(code)))) {
      db.prepare("UPDATE admin_setup SET attempts=attempts+1 WHERE kind='code' AND key=?").run(item.key)
      fail('credentials')
    }
    const proof = await auth.verifyPassword(email, password)
    const token = random()
    const result = transaction(db, () => {
      openSetup()
      const active = challenge.get()
      if (active?.key !== item.key || active.expires <= now()) fail('expired')
      const user = proof && account.get(proof.uid, proof.revision)
      if (!user) {
        db.exec('UPDATE admin_setup SET attempts=attempts+1 WHERE id=1')
        return null
      }
      const expires = Math.min(active.expires, now() + 120000)
      db.prepare(`UPDATE admin_setup SET kind='pending',key=?,uid=?,revision=?,expires=? WHERE id=1`)
        .run(digest(token), user.uid, proof.revision, expires)
      audit(db, now(), {action:'verify', actor:user.uid})
      return {user:publicUser(user), csrf:csrf(token), expires}
    })
    if (!result) fail('credentials')
    set(res, 'setup', token, result.expires - now())
    return result
  }

  function finish(req, res, action) {
    const token = cookie(req, 'setup')
    transaction(db, () => {
      openSetup()
      const item = token && pending.get(digest(token))
      if (!item || item.expires <= now() || !account.get(item.uid, item.revision)) fail('expired')
      checkCsrf(req, token)
      const actor = item.uid
      db.exec('DELETE FROM admin_setup')
      if (action === 'confirm') {
        db.exec('UPDATE admin_state SET initialized=1,version=1 WHERE id=1')
        db.prepare("INSERT INTO admin_roles(uid,role,version) VALUES(?,'super',1)").run(actor)
        audit(db, now(), {action, actor, target:actor, after:'super'})
      } else audit(db, now(), {action, actor})
    })
    set(res, 'setup', '', 0)
  }

  async function login({email, password}, req, res) {
    if (!state().initialized) fail('credentials')
    const expected = db.prepare('SELECT uid,version FROM admin_roles JOIN accounts USING(uid) WHERE email=?').get(email)
    const proof = await auth.verifyPassword(email, password)
    const token = random()
    const previous = cookie(req, 'session')
    const output = transaction(db, () => {
      state()
      const user = proof && account.get(proof.uid, proof.revision)
      const grant = user && db.prepare('SELECT role,version FROM admin_roles WHERE uid=?').get(proof.uid)
      if (!grant || expected?.uid !== proof.uid || expected.version !== grant.version) fail('credentials')
      const at = now()
      if (previous) db.prepare('DELETE FROM admin_sessions WHERE key=?').run(digest(previous))
      db.prepare('DELETE FROM admin_sessions WHERE expires<=? OR active<=?').run(at, at-idle)
      db.prepare('INSERT INTO admin_sessions(key,uid,revision,version,issued,active,expires) VALUES(?,?,?,?,?,?,?)')
        .run(digest(token), proof.uid, proof.revision, grant.version, at, at, at+lifetime)
      audit(db, at, {action:'login', actor:user.uid})
      return {user:publicUser({...user, role:grant.role}), csrf:csrf(token), expires:at+idle}
    })
    set(res, 'session', token, lifetime)
    return output
  }

  function identify(req) {
    state()
    const token = cookie(req, 'session')
    const user = token && session.get(digest(token))
    if (!user || user.expires <= now() || user.active + idle <= now()) fail('unauthorized')
    if (req.method === 'POST' || req.headers['x-admin-activity'] === '1') checkCsrf(req, token)
    return user
  }

  function touch(user) {
    user.active = now()
    db.prepare('UPDATE admin_sessions SET active=? WHERE key=?').run(user.active, user.key)
  }

  function me(req, user) {
    return {user:publicUser(user), csrf:csrf(cookie(req, 'session')), expires:Math.min(user.expires, user.active+idle)}
  }

  function logout(user, res) {
    transaction(db, () => {
      db.prepare('DELETE FROM admin_sessions WHERE key=?').run(user.key)
      audit(db, now(), {action:'logout', actor:user.uid})
    })
    set(res, 'session', '', 0)
  }

  return {state, verify, finish, login, identify, touch, me, logout}
}
