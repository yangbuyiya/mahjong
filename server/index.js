import { createServer as httpServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { Rooms } from './rooms.js'

const vendor = new Map([
  ['/vendor/three.module.js', 'build/three.module.js'],
  ['/vendor/three.core.js', 'build/three.core.js'],
  ['/vendor/RoundedBoxGeometry.js', 'examples/jsm/geometries/RoundedBoxGeometry.js'],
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

// Only serve the public tree and the specific Three.js modules consumed by the client.
function staticFile(url) {
  const path = decodeURIComponent(url.split('?')[0])
  if (path === '/') return new URL('../public/index.html', import.meta.url)
  if (vendor.has(path)) return new URL('../node_modules/three/' + vendor.get(path), import.meta.url)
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
      const tag = 'W/"' + info.size + '-' + info.mtimeMs + '"'
      res.setHeader('ETag', tag)
      if (req.headers['if-none-match'] === tag) return res.writeHead(304).end()
      res.writeHead(200, { 'Content-Type': mime[extname(file.pathname)], 'Content-Length': info.size })
      if (req.method === 'HEAD') return res.end()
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

export function createServer({ timings } = {}) {
  const server = httpServer(http)
  const hub = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const rooms = new Rooms(timings)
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
    hub.handleUpgrade(req, socket, head, ws => {
      ws.alive = true
      ws.on('pong', () => { ws.alive = true })
      rooms.attach(ws, lanUrl)
    })
  })

  const heartbeat = setInterval(() => {
    for (const ws of hub.clients) {
      if (!ws.alive) ws.terminate()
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
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '0.0.0.0'
  const server = createServer()
  server.listen(Number(process.env.PORT || 3000), host, () => {
    const { port } = server.address()
    console.log('四川麻将', 'http://' + (host === '0.0.0.0' ? 'localhost' : host) + ':' + port)
    if (host === '0.0.0.0') for (const url of lanAddresses(port)) console.log('局域网', url)
  })
}
