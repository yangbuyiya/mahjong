import { createServer as httpServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { extname, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { WebSocketServer } from 'ws'
import { staticFile, mime, textTypes, adminRoot } from './static.js'
import { createRelease } from './release.js'
import { Rooms } from './rooms.js'
import { openAccounts } from './account/index.js'
import { accountConfig } from './account/mail.js'
import { openDatabase } from './persistence/database.js'
import { createRoomStore } from './persistence/room-store.js'
import { createHistory } from './account/history.js'
import { voiceConfig, voiceEnvironment } from './voice/config.js'
import { VoiceService } from './voice/index.js'
import { createAdmin } from './admin/index.js'
import { createMetrics } from './admin/metrics.js'
import { createMonitor } from './admin/monitor.js'
import { createRuntimeSettings } from './admin/runtime-store.js'
import { deploymentInfo } from './admin/runtime.js'
import { createRoomOperations, heartbeatPong, heartbeatPing } from './admin/room-operations.js'
import { createGames } from './admin/games.js'
import { createPlayers } from './admin/players.js'
import { createDatabase } from './admin/database.js'
import { createMail } from './admin/mail.js'
import { createAnnouncements } from './admin/announcements.js'
import { createServiceMode } from './admin/service-mode.js'
import { siteChannel } from './site.js'

const compress = promisify(gzip)
const compressed = new Map()

function encoding(header = '', canCompress) {
  const weights = new Map()
  for (const part of header.toLowerCase().split(',')) {
    const [name, q = '1'] = part.trim().split(/\s*;\s*q\s*=\s*/)
    weights.set(name, Number(q))
  }
  const quality = weights.get('gzip') ?? weights.get('*') ?? 0
  const identity = weights.get('identity')
  if (canCompress && quality > 0 && quality >= (identity ?? 0)) return 'gzip'
  if (identity === 0 || (identity === undefined && weights.get('*') === 0)) return null
  return 'identity'
}

// Share in-flight work too. Only cache bounded text files, keyed without
// query strings, and keep just one revision per file.
function gzipBody(file, tag) {
  const key = file.href
  const entry = compressed.get(key)
  if (entry?.tag === tag) return entry.body
  if (compressed.size >= 48) compressed.delete(compressed.keys().next().value)
  const body = readFile(file).then(compress).catch(error => {
    if (compressed.get(key)?.body === body) compressed.delete(key)
    throw error
  })
  compressed.set(key, { tag, body })
  return body
}

// The public release index: version, content revision and per-file digests.
// Served from memory; the ETag follows the revision so a same-version
// repack still invalidates cached probes.
async function releaseProbe(req, res, release) {
  const { revision, body } = await release.payload()
  const coding = encoding(req.headers['accept-encoding'], true)
  if (!coding) return res.writeHead(406).end()
  const tag = `W/"${revision}-${coding}"`
  res.setHeader('ETag', tag)
  const matches = req.headers['if-none-match']?.split(',').some(t =>
    t.trim() === '*' || t.trim().replace(/^W\//, '') === tag.slice(2))
  if (matches) return res.writeHead(304).end()
  const payload = coding === 'gzip' ? await compress(body) : body
  if (coding === 'gzip') {
    res.setHeader('Content-Encoding', coding)
    res.setHeader('Vary', 'Accept-Encoding')
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': payload.length })
  if (req.method === 'HEAD') return res.end()
  res.end(payload)
}

// The lobby page ships the version it was built from: inject the release
// version into the placeholder so a deployed-but-not-switched release never
// changes what the running page reports. The injected page is a pure function
// of version + revision (the revision digests the page itself), so the read
// and replace work is cached until either changes.
let homeCache
async function homePage(req, res, release) {
  const version = await release.version()
  const revision = (await release.index()).revision
  if (homeCache?.key !== version + '\n' + revision) {
    const html = await readFile(staticFile('/'))
    homeCache = { key: version + '\n' + revision,
      body: html.includes('@@VERSION@@') || html.includes('@@REVISION@@')
        ? Buffer.from(html.toString('utf8')
            .replace('@@VERSION@@', version)
            .replace('@@REVISION@@', revision))
        : html }
  }
  const body = homeCache.body
  const coding = encoding(req.headers['accept-encoding'], true)
  if (!coding) return res.writeHead(406).end()
  // Version plus content digest: a same-version repair must still revalidate.
  const tag = `W/"v${version}-${createHash('sha256').update(body).digest('hex').slice(0, 16)}-${coding}"`
  res.setHeader('ETag', tag)
  const matches = req.headers['if-none-match']?.split(',').some(t =>
    t.trim() === '*' || t.trim().replace(/^W\//, '') === tag.slice(2))
  if (matches) return res.writeHead(304).end()
  const payload = coding === 'gzip' ? await compress(body) : body
  if (coding === 'gzip') {
    res.setHeader('Content-Encoding', coding)
    res.setHeader('Vary', 'Accept-Encoding')
  }
  res.writeHead(200, { 'Content-Type': mime['.html'], 'Content-Length': payload.length })
  if (req.method === 'HEAD') return res.end()
  res.end(payload)
}

// A failed read must never reject unhandled — that crashes the process and
// drops every table. Answer 500, or just end if headers already went out.
const fail = res => {
  if (res.headersSent) return res.end()
  res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('静态资源读取失败')
}

async function http(req, res, release) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('Cache-Control', 'no-cache')
  if (!['HEAD', 'GET'].includes(req.method)) {
    return res.writeHead(405, { Allow: 'GET, HEAD' }).end()
  }
  if (req.url === '/healthz') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
  }
  if (req.url.split('?')[0] === '/release.json') return releaseProbe(req, res, release).catch(() => fail(res))
  if (req.url.split('?')[0] === '/') return homePage(req, res, release).catch(() => fail(res))
  if (req.url.split('?')[0] === '/admin') return res.writeHead(308, {Location:'/admin/'}).end()
  try {
    const file = staticFile(req.url)
    if (file) {
      if (file.href.startsWith(adminRoot.href)) {
        res.setHeader('X-Frame-Options', 'DENY')
        res.setHeader('Content-Security-Policy',
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
      }
      const info = await stat(file)
      if (!info.isFile()) return res.writeHead(404).end()
      const ext = extname(file.pathname)
      const text = textTypes.has(ext) && info.size <= 2 * 1024 * 1024
      if (text) res.setHeader('Vary', 'Accept-Encoding')
      const coding = encoding(req.headers['accept-encoding'], text)
      if (!coding) return res.writeHead(406).end()
      // The offline image builder normalizes mtime, so include filesystem
      // change time to invalidate a same-size replacement on deployment.
      const tag = `W/"${info.size}-${info.mtimeMs}-${info.ctimeMs}-${coding}"`
      res.setHeader('ETag', tag)
      const matches = req.headers['if-none-match']?.split(',').some(t =>
        t.trim() === '*' || t.trim().replace(/^W\//, '') === tag.slice(2))
      if (matches) return res.writeHead(304).end()
      const body = coding === 'gzip' ? await gzipBody(file, tag) : null
      if (body) res.setHeader('Content-Encoding', coding)
      res.writeHead(200, { 'Content-Type': mime[ext], 'Content-Length': body?.length ?? info.size })
      if (req.method === 'HEAD') return res.end()
      if (body) return res.end(body)
      await pipeline(createReadStream(file), res)
      return
    }
  } catch (error) {
    if (res.headersSent || res.destroyed) return
    if (!(error instanceof URIError) && !['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) {
      console.error('读取资源失败', error.code)
      return res.writeHead(500).end()
    }
  }
  if (req.url.split('?')[0] === '/admin/') {
    return res.writeHead(503, {'Content-Type':'text/plain; charset=utf-8'}).end('管理页面暂不可用，请联系维护人员检查后台构建。')
  }
  res.writeHead(404).end()
}

function lanAddresses(port) {
  const addresses = Object.entries(networkInterfaces())
    .sort(([a], [b]) => Number(/virtual|vmware|vEthernet|docker|tun/i.test(a)) -
      Number(/virtual|vmware|vEthernet|docker|tun/i.test(b)))
    .flatMap(([, values]) => values ?? [])
  return addresses.filter(i => i.family === 'IPv4' && !i.internal &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))
    .map(i => 'http://' + i.address + ':' + port)
}

// The browser provides Origin for WS upgrades. Non-browser clients may omit it.
function sameSite({ origin, host }) {
  if (!origin) return true
  try {
    const site = new URL(origin)
    return ['http:', 'https:'].includes(site.protocol) && site.host === host?.toLowerCase()
  } catch {
    return false
  }
}

export function createServer({ timings, accounts:config, dbPath, voice, voiceEnabled, readMonitor } = {}) {
  const hub = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const release = createRelease()
  const onLogin = (uid,key) => rooms.seats.login(uid,key)
  let metrics
  const onActivity = (action,uid,time) => metrics?.accountActivity(action,uid,time)
  const accounts = config && openAccounts({...config,onLogin,onActivity}, key => {
    for (const ws of hub.clients) if (ws.accountKey===key) {
      rooms.monitor.mark(ws,'normal')
      rooms.voice?.revoke(ws)
      ws.close(4003,'session expired')
    }
  })
  const db = accounts?.db ?? (dbPath ? openDatabase(dbPath) : null)
  // A temporarily disabled mail service must not orphan a previous hand's scores.
  const history = accounts?.history ?? (db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get()
    ? createHistory(db) : null)
  const serviceMode=createServiceMode({db,now:config?.now})
  const runtime=createRuntimeSettings(db)
  const rooms = new Rooms(timings,accounts,db && createRoomStore(db,history),serviceMode,runtime)
  rooms.monitor=createMonitor({now:config?.now,read:readMonitor})
  let admin
  const site=siteChannel({hub,rooms,serviceMode,now:config?.now,
    announcements:()=>admin?.announcements() ?? []})
  rooms.site=site
  accounts?.auth.setSitePolicy(site)
  const audio = voiceConfig(voice)
  if (audio) rooms.voice = new VoiceService(rooms,audio,voice.now)
  else if (voice) console.warn('实时语音配置无效，已关闭实时语音')
  if (accounts) {
    try {
      metrics = createMetrics({db,rooms,hub,accounts,now:config.now})
    } catch {
      // The optional overview must not lock players out of an otherwise healthy game.
      console.error('运营统计初始化失败，概览暂时不可用')
    }
  }
  admin = createAdmin({accounts,db,config,origin:config?.origin,now:config?.now,metrics,rooms,
    serviceMode,changed:site.changed,hub,voiceInfo:deploymentInfo(voice,audio,voiceEnabled),
    factories:{
      announcements:createAnnouncements,
      database:createDatabase,
      mail:createMail,
      rooms:createRoomOperations,
      games:createGames,
      players:createPlayers,
    }})
  const server = httpServer((req,res) => {
    if (req.url === '/healthz' && (rooms.failed || !serviceMode.healthy())) return res.writeHead(503).end()
    if (req.url.startsWith('/api/admin/')) return admin.handle(req,res)
    if (!req.url.startsWith('/api/account/')) return http(req, res, release)
    if (site.blocked()) {
      req.resume()
      return res.writeHead(503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
        .end('{"error":"游戏正在维护，请稍后再试"}')
    }
    if (accounts) return accounts.handle(req,res)
    res.writeHead(503, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      .end('{"error":"此服务器未启用账号功能"}')
  })
  server.checkpoint = () => rooms.checkpoint()
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (req.url === '/ws/voice' && rooms.voice) {
      return rooms.voice.upgrade(req,socket,head,site.blocked()?undefined:accounts?.auth.session(req)?.key)
    }
    if (req.url !== '/ws' || !sameSite(req.headers)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    let lanUrl
    if (['0.0.0.0', '::'].includes(server.address()?.address) &&
        /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host) &&
        /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(socket.remoteAddress)) {
      lanUrl = lanAddresses(socket.localPort)[0]
    }
    const enabled = !site.blocked() && !!accounts?.auth.canUse(req)
    const session = enabled ? accounts.auth.session(req) : null
    hub.handleUpgrade(req, socket, head, ws => {
      rooms.monitor.track(ws,'game')
      ws.alive = true
      ws.accountKey = session?.key
      ws.voiceEligible = audio?.allowed(req)
      ws.on('pong', data => { ws.alive = true; heartbeatPong(ws,data) })
      rooms.attach(ws, lanUrl, enabled, session?.user)
    })
  })

  const heartbeat = setInterval(() => {
    for (const ws of hub.clients) {
      if (ws.accountKey && !accounts.auth.valid(ws.accountKey)) {
        rooms.monitor.mark(ws,'normal')
        ws.close(4003,'session expired')
      } else if (!ws.alive) {
        rooms.monitor.mark(ws,'timeout')
        ws.terminate()
      }
      else {
        ws.alive = false
        heartbeatPing(ws)
      }
    }
  }, 15000).unref()
  server.on('close', () => {
    clearInterval(heartbeat)
    rooms.monitor.close()
    admin.close?.()
    metrics?.close()
    rooms.dispose()
    rooms.voice?.close()
    hub.close()
    accounts?.close()
    if (!accounts) db?.close()
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '0.0.0.0'
  const dbPath = resolve(process.env.MAHJONG_DATA_DIR || 'data/account','mahjong.sqlite')
  const server = createServer({accounts:accountConfig(),dbPath,voice:voiceEnvironment(),voiceEnabled:process.env.VOICE_ENABLED})
  const shutdown = () => {
    try {
      server.checkpoint()
    } catch {
      console.error('停服时无法更新牌局倒计时，将从最近一次成功保存的状态恢复')
      process.exit(1)
    }
    process.exit(0)
  }
  process.once('SIGTERM',shutdown)
  process.once('SIGINT',shutdown)
  server.listen(Number(process.env.PORT || 3000), host, () => {
    const { port } = server.address()
    console.log('四川麻将', 'http://' + (host === '0.0.0.0' ? 'localhost' : host) + ':' + port)
    if (host === '0.0.0.0') for (const url of lanAddresses(port)) console.log('局域网', url)
  })
}
