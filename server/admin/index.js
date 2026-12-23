import { address, originCheck, readJson } from '../account/requests.js'
import { createAccess } from './access.js'
import { createGovernance } from './governance.js'
import { fail, safeError } from './errors.js'
import { digest, failedAudit, initialize } from './store.js'
import { operationContext, operations, maintenance, siteOperations, runtimeOperations } from './operations.js'
import { runtimeServices } from './runtime.js'
import { initJobAudit } from './job-audit.js'

const staff = ['super','admin','viewer']
const routes = new Map([
  ...operations,
  ...maintenance,
  ...siteOperations,
  ...runtimeOperations,
  ['status', {}],
  ['setup/verify', {action:'verify', fields:['code','email','password']}],
  ['setup/confirm', {action:'confirm', fields:[]}],
  ['setup/cancel', {action:'cancel', fields:[]}],
  ['login', {action:'login', fields:['email','password']}],
  ['me', {roles:staff}],
  ['logout', {action:'logout', roles:staff, fields:[]}],
  ['overview', {roles:staff}],
  ['trends', {roles:staff, query:['days']}],
  ['admins', {roles:['super'], query:['page']}],
  ['admins/lookup', {roles:['super'], query:['uid']}],
  ['admins/change', {roles:['super'], action:'change', fields:['uid','role','version','reason']}],
  ['audit', {roles:['super','admin'], query:['page','uid','action','result','from','to','snapshot']}],
])

function limits(db, now) {
  const windows = new Map(), counts = new Map()
  function flush(until) {
    for (const [key, entry] of windows) if (entry.end <= until) windows.delete(key)
    for (const [key, entry] of counts) {
      if (entry.end > until) continue
      if (entry.count) failedAudit(db, entry.at, entry)
      counts.delete(key)
    }
  }
  function allow(key, max, duration) {
    const at = now()
    let entry = windows.get(key)
    if (!entry || entry.end <= at) {
      entry = {count:0, end:at + duration}
      windows.set(key, entry)
    }
    if (++entry.count > max) fail('rate_limit')
  }
  function record(event, error) {
    const at = now()
    const result = [401,403,429].includes(error.status) ? 'denied' : 'failure'
    const data = {...event, reason:error.reason, result}
    if (error.status === 429) {
      const key = [event.action, event.actor].join('/')
      const entry = counts.get(key)
      if (entry && entry.end > at) { entry.count++; return }
      flush(at)
      counts.set(key, {...data, at, end:at+60000, count:0})
    }
    failedAudit(db, at, data)
  }
  const interval = setInterval(() => flush(now()), 60000).unref()
  return {allow, record, close() { clearInterval(interval); flush(Infinity) }}
}

export function createAdmin({accounts, db, origin, now = Date.now, metrics, rooms, config, factories={}, serviceMode, changed, hub, voiceInfo}) {
  const allowed = originCheck(origin)
  const services = {}
  let generation, access, governance, limit, unavailable = false
  let jobsReady=false
  function startMaintenance() {
    if (!factories.database && !factories.mail) return
    const initialized=()=>!unavailable && !!access.state().initialized
    try {
      if (!initialized() || jobsReady) return
      initJobAudit(db)
      jobsReady=true
    } catch {
      console.error('维护任务审计初始化失败，数据库和邮件管理暂停')
      return
    }
    const options={db,accounts,now,initialized}
    try { services.mail=factories.mail?.({...options,config}) }
    catch { console.error('邮件管理初始化失败') }
    try { services.database=factories.database?.({...options,mail:services.mail}) }
    catch { console.error('数据库管理初始化失败') }
  }
  try {
    if (db) generation = initialize(db, !!accounts)
    if (serviceMode) services.serviceMode=serviceMode
    // A previously configured site still owes guests its published schedule
    // if the operator temporarily disables account login.
    if (generation && factories.announcements) {
      try { services.announcements=factories.announcements({db,now,changed}) }
      catch { console.error('全服公告初始化失败') }
    }
    if (db && rooms) {
      if (rooms.runtime) Object.assign(services,runtimeServices({rooms,serviceMode,metrics,now,hub,voiceInfo}))
      const options = {db,rooms,accounts,now}
      services.players = factories.players?.(options)
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='history'").get()) {
        try { services.games = factories.games?.(options) }
        catch { console.error('后台战绩索引不可用，个人战绩仍由原结算流程保存') }
      }
      if (accounts) services.rooms = factories.rooms?.(options)
    }
    if (accounts && db) {
      access = createAccess({db, auth:accounts.auth, origin, now, generation})
      governance = createGovernance(db, access, now, services.players,()=>jobsReady)
      limit = limits(db, now)
      startMaintenance()
    }
  } catch {
    if (db && rooms && factories.players && !services.players) throw Error('无法核实玩家限制，已停止启动')
    unavailable = true
    console.error('后台服务初始化失败')
  }

  serviceMode?.bind({rooms,database:()=>services.database,changed})

  async function route(req, res, event) {
    if (unavailable) fail('unavailable')
    // In guest mode no GAME_ORIGIN is configured. Expose only this public state.
    if (!access && req.method === 'GET' && req.url === '/api/admin/status') return {state:'disabled'}
    const peer = req.socket.remoteAddress
    limit?.allow('requests', 2400, 60000)
    limit?.allow('peer:' + peer, 600, 60000)
    if (!allowed(req)) fail('origin')
    const [path] = req.url.split('?')
    const key = path.slice('/api/admin/'.length)
    const route = routes.get(key)
    if (!route || !path.startsWith('/api/admin/')) fail('missing')
    event.action = route.action ?? 'access'
    if (req.method !== (route.fields ? 'POST' : 'GET')) fail('invalid', 405)
    const query = new URL(req.url, 'http://localhost').searchParams
    for (const name of query.keys()) {
      if (!route.query?.includes(name) || query.getAll(name).length !== 1) fail('invalid')
    }
    if (!access) fail('unavailable')
    if (key === 'status') return {state:access.state().initialized ? 'login' : 'setup'}

    let body, user
    if (route.fields) {
      if (req.headers['x-admin-request'] !== '1') fail('origin')
      if (key === 'login' || key.startsWith('setup/')) limit.allow('auth:' + peer, 60, 60000)
      body = await readJson(req, route.fields)
      if (key === 'login' || key === 'setup/verify') {
        body.email = address(body.email)
        limit.allow('email:' + digest(body.email), 10, 15 * 60000)
      }
    }
    if (route.roles) {
      user = access.identify(req)
      event.actor = user.uid
      if (!route.roles.includes(user.role)) fail('forbidden')
      if (req.method === 'GET' && req.headers['x-admin-activity'] === '1') access.touch(user)
    }

    if (route.service) {
      const service = services[route.service]
      if (!service || rooms?.failed && !['games','serviceMode'].includes(route.service) &&
          !['monitoring','voice'].includes(key)) fail('unavailable')
      if (route.fields) limit.allow('writes:'+user.uid,60,60000)
      const ctx = operationContext(route,{req,res,user,query,body,access,db,now,rooms,event})
      return service[route.method](ctx)
    }
    switch (key) {
      case 'setup/verify': return access.verify(body, res)
      case 'setup/confirm':
        access.finish(req,res,event.action)
        startMaintenance()
        return
      case 'setup/cancel': return access.finish(req, res, event.action)
      case 'login': return access.login(body, req, res)
      case 'me': return access.me(req, user)
      case 'logout': return access.logout(user, res)
      case 'admins': return governance.list(query)
      case 'admins/lookup': return governance.find(query)
      case 'admins/change': return governance.change(req, body, event)
      case 'audit': return governance.history(user, query)
      case 'overview': {
        if (!metrics) fail('unavailable')
        const summary=metrics.overview()
        if (user.role==='super' && services.database) {
          try { summary.backupAlert=services.database.alert() }
          catch { console.error('暂时无法核对备份提醒') }
        }
        return summary
      }
      case 'trends':
        if (!metrics) fail('unavailable')
        if (!['7','30'].includes(query.get('days'))) fail('invalid')
        return metrics.trends(Number(query.get('days')))
      default: fail('forbidden')
    }
  }

  return {
    announcements:()=>services.announcements?.published() ?? [],
    async handle(req, res) {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      const event = {action:'access'}
      try {
        const result = await route(req, res, event)
        if (event.action==='export') {
          const filename = /^[a-zA-Z0-9_-]+\.csv$/.test(result.filename) ? result.filename : 'mahjong-games.csv'
          res.setHeader('Content-Type','text/csv; charset=utf-8')
          res.setHeader('Content-Disposition','attachment; filename="'+filename+'"')
          return res.end(result.csv)
        }
        res.end(JSON.stringify({ok:true, ...result}))
      } catch (err) {
        req.resume()
        const error = safeError(err)
        limit?.record(event, error)
        res.statusCode = error.status
        if (error.retryAfter) res.setHeader('Retry-After',String(error.retryAfter))
        res.end(JSON.stringify({error:error.message,retryAfter:error.retryAfter}))
      }
    },
    close() {
      unavailable = true
      for (const service of Object.values(services).reverse()) service?.close?.()
      limit?.close()
      if (generation) db.prepare('UPDATE admin_state SET pid=NULL WHERE generation=?').run(generation)
    },
  }
}
