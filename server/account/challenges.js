import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { reject } from './requests.js'

const minute = 60000

// Short-lived state only. Codes, including those in flight, expire on restart.
export function createChallenges(now, sendCode) {
  const secret = randomBytes(32)
  const pending = new Map()
  const quotas = new Map()
  const digest = (id, code) => createHmac('sha256', secret).update(id + ':' + code).digest()

  let observer
  // Monitoring is best effort. Neither a failed write nor a failed report
  // may affect quotas, the SMTP call, or the lifetime of a code.
  function report(method,...args) {
    try { return observer?.[method](...args) } catch { /* keep verification independent */ }
  }

  function limit(key, maximum, period, rule) {
    let window = quotas.get(key)
    if (!window || window.end <= now()) {
      window = { end: now() + period, count: 0 }
      quotas.set(key, window)
    }
    if (++window.count > maximum) {
      if (rule) report('hit',rule)
      reject(429, '请求较频繁，请稍后再试')
    }
  }

  function prune() {
    const at = now()
    for (const [key, value] of quotas) if (value.end <= at) quotas.delete(key)
    for (const [key, value] of pending) if (value.end <= at) pending.delete(key)
  }

  async function issue(email, purpose, exists, peer) {
    if (!['register', 'reset'].includes(purpose)) reject(400, '验证码用途无效')
    const id = purpose + ':' + email
    limit('cooldown:' + id, 1, minute, 'cooldown')
    limit('mail:' + email, 6, 60 * minute, 'mail')
    // Behind a reverse proxy the transport address can represent many users.
    limit('outbox:' + peer, 120, 60 * minute, 'outbox')
    pending.delete(id)
    if (exists !== (purpose === 'reset')) return
    const code = String(randomInt(1000000)).padStart(6, '0')
    const item = { hash: digest(id, code), end: now() + 10 * minute, tries: 5, ready: false }
    pending.set(id, item)
    const event = report('start',purpose,email)
    try {
      const result = await sendCode({ email, code, purpose })
      item.ready = true
      if (event) report('finish',event,true,result)
    } catch (error) {
      if (pending.get(id) === item) pending.delete(id)
      if (event) report('finish',event,false,error)
      reject(503, '邮件发送失败，请稍后再试')
    }
  }

  // Consume before starting any asynchronous password work. Two concurrent
  // requests can never use the same verification to change account state.
  function consume(email, purpose, code) {
    const id = purpose + ':' + email
    const item = pending.get(id)
    if (item?.ready && item.end > now()) {
      if (/^\d{6}$/.test(code) && timingSafeEqual(item.hash, digest(id, code))) {
        pending.delete(id)
        return
      }
      if (--item.tries === 0) pending.delete(id)
    }
    reject(400, '验证码无效或已过期')
  }

  return {
    issue, consume, prune,
    observe(value) { observer = value },
    request(peer) {
      limit('global', 1200, minute)
      limit('peer:' + peer, 240, minute)
    },
    attempt(email, action) {
      limit(action + ':' + email, 12, 15 * minute)
    },
    authenticated(email) {
      quotas.delete('login:' + email)
    },
  }
}
