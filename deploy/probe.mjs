// Usage: node deploy/probe.mjs https://mj.example.com
import { lookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import WebSocket from 'ws'

const site = new URL(process.argv[2])
if (!['http:', 'https:'].includes(site.protocol) || site.username || site.password ||
    site.pathname !== '/' || site.search || site.hash) throw new Error('请传入站点根地址')

const secure = site.protocol === 'https:'
const client = secure ? https : http
// In Compose, route directly to Caddy but retain the public Host, TLS SNI and certificate checks.
const route = process.argv[3] === '--gateway'
  ? { lookup: (_name, options, callback) => lookup('gateway', options, callback) }
  : {}

function checkPage(path, expectedType) {
  return new Promise((resolve, reject) => {
    const req = client.get(new URL(path, site), { ...route, signal: AbortSignal.timeout(6000) }, res => {
      res.resume()
      if (res.statusCode !== 200 || !res.headers['content-type']?.includes(expectedType)) {
        reject(new Error(path + ' 响应异常，HTTP ' + res.statusCode))
      } else {
        res.once('error', reject)
        res.once('end', resolve)
      }
    })
    req.on('error', reject)
  })
}

function checkLobby() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${secure ? 'wss' : 'ws'}://${site.host}/ws`, {
      ...route, origin: site.origin, handshakeTimeout: 5000
    })
    const timer = setTimeout(() => {
      reject(new Error('大厅响应超时'))
      ws.terminate()
    }, 8000)
    ws.on('error', reject)
    ws.on('close', () => {
      clearTimeout(timer)
      reject(new Error('收到大厅状态前连接已断开'))
    })
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', name: '巡检' })))
    let welcome = false
    ws.on('message', data => {
      try {
        const msg = JSON.parse(data)
        if (msg.type === 'welcome') welcome = true
        if (msg.type === 'state' && msg.screen === 'lobby' && welcome) {
          resolve()
          ws.close()
        }
      } catch (err) {
        reject(err)
        ws.terminate()
      }
    })
  })
}

try {
  await checkPage('/healthz', 'application/json')
  await checkPage('/', 'text/html')
  await checkLobby()
  console.log(`${site.origin} 健康检查、首页及 ${secure ? 'WSS' : 'WS'} 大厅通信通过`)
} catch (err) {
  console.error('巡检失败，' + err.message)
  process.exitCode = 1
}
