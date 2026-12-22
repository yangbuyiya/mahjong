import { createServer as httpServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { WebSocketServer } from 'ws'
import { Rooms } from './rooms.js'
import { openAccounts } from './account/index.js'
import { accountConfig } from './account/mail.js'
import { openDatabase } from './persistence/database.js'
import { createRoomStore } from './persistence/room-store.js'
import { createHistory } from './account/history.js'

const vendor = new Map([
  ['/vendor/three.module.js', 'three/build/three.module.js'],
  ['/vendor/three.core.js', 'three/build/three.core.js'],
  ['/vendor/RoundedBoxGeometry.js', 'three/examples/jsm/geometries/RoundedBoxGeometry.js'],
  ['/vendor/qrcode.js', 'qrcode-generator/qrcode.js'],
])

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
}

const textTypes = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg'])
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

// Only serve the public tree and the specific vendor files consumed by the client.
function staticFile(url) {
  const path = decodeURIComponent(url.split('?')[0])
  if (path === '/') return new URL('../public/index.html', import.meta.url)
  if (vendor.has(path)) return new URL('../node_modules/' + vendor.get(path), import.meta.url)
  if (/^\/(?:[\p{L}\d_-][\p{L}\d_.-]*\/)*[\p{L}\d_-][\p{L}\d_.-]*$/u.test(path) &&
      Object.hasOwn(mime, extname(path))) {
    return new URL('../public' + path, import.meta.url)
  }
}

async function http(req, res) {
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
  try {
    const file = staticFile(req.url)
    if (file) {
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

export function createServer({ timings, accounts:config, dbPath } = {}) {
  const hub = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const onLogin = (uid,key) => rooms.seats.login(uid,key)
  const accounts = config && openAccounts({...config,onLogin}, key => {
    for (const ws of hub.clients) if (ws.accountKey===key) ws.close(4003,'session expired')
  })
  const db = accounts?.db ?? (dbPath ? openDatabase(dbPath) : null)
  // A temporarily disabled mail service must not orphan a previous hand's scores.
  const history = accounts?.history ?? (db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get()
    ? createHistory(db) : null)
  const rooms = new Rooms(timings,accounts,db && createRoomStore(db,history))
  const server = httpServer((req,res) => {
    if (rooms.failed && req.url === '/healthz') return res.writeHead(503).end()
    if (!req.url.startsWith('/api/account/')) return http(req,res)
    if (accounts) return accounts.handle(req,res)
    res.writeHead(503, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      .end('{"error":"此服务器未启用账号功能"}')
  })
  server.checkpoint = () => rooms.checkpoint()
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (req.url !== '/ws' || !sameSite(req.headers)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    let lanUrl
    if (['0.0.0.0', '::'].includes(server.address()?.address) &&
        /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host) &&
        /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(socket.remoteAddress)) {
      lanUrl = lanAddresses(socket.localPort)[0]
    }
    const enabled = !!accounts?.auth.canUse(req)
    const session = enabled ? accounts.auth.session(req) : null
    hub.handleUpgrade(req, socket, head, ws => {
      ws.alive = true
      ws.accountKey = session?.key
      ws.on('pong', () => { ws.alive = true })
      rooms.attach(ws, lanUrl, enabled, session?.user)
    })
  })

  const heartbeat = setInterval(() => {
    for (const ws of hub.clients) {
      if (ws.accountKey && !accounts.auth.valid(ws.accountKey)) ws.close(4003,'session expired')
      else if (!ws.alive) ws.terminate()
      else {
        ws.alive = false
        ws.ping()
      }
    }
  }, 15000).unref()
  server.on('close', () => {
    clearInterval(heartbeat)
    rooms.dispose()
    hub.close()
    accounts?.close()
    if (!accounts) db?.close()
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '0.0.0.0'
  const dbPath = resolve(process.env.MAHJONG_DATA_DIR || 'data/account','mahjong.sqlite')
  const server = createServer({accounts:accountConfig(),dbPath})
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
