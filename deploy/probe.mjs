// Usage: node deploy/probe.mjs https://mj.example.com [--gateway] [--voice] [--admin]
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
const options = process.argv.slice(3)
if (options.some(value => !['--gateway', '--voice', '--admin'].includes(value))) throw new Error('仅支持 --gateway、--voice 和 --admin')
const route = options.includes('--gateway')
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
    let welcome
    ws.on('message', data => {
      try {
        const msg = JSON.parse(data)
        if (msg.type === 'welcome') welcome = msg
        if (msg.type === 'state' && msg.screen === 'lobby' && welcome) {
          resolve({voice:welcome.voiceChat,control:welcome.site?.entries?.voice,phase:welcome.site?.mode?.phase})
          ws.close()
        }
      } catch (err) {
        reject(err)
        ws.terminate()
      }
    })
  })
}

// Never join a real table. A rejected placeholder ticket proves that the second
// WebSocket reaches the correct endpoint, not that the media path is healthy.
function checkVoice() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${secure ? 'wss' : 'ws'}://${site.host}/ws/voice`, {
      ...route, origin: site.origin, handshakeTimeout: 5000
    })
    const timer = setTimeout(() => {
      reject(new Error('语音握手超时'))
      ws.terminate()
    }, 8000)
    ws.on('error', reject)
    ws.once('open', () => ws.send(JSON.stringify({ type: 'join', ticket: 'invalid' })))
    ws.once('close', (code, reason) => {
      clearTimeout(timer)
      if (code === 4403 && reason.toString() === 'join denied') resolve()
      else reject(new Error('语音入口未按预期拒绝无效票据，关闭码 ' + code))
    })
  })
}

try {
  await checkPage('/healthz', 'application/json')
  await checkPage('/', 'text/html')
  const {voice,control,phase} = await checkLobby()
  const maintaining=phase==='maintenance'
  console.log(`${site.origin} 健康检查、首页及 ${secure ? 'WSS' : 'WS'} ${maintaining?'维护通道':'大厅'}通信通过`)
  if (options.includes('--admin')) {
    await checkPage('/admin/', 'text/html')
    await checkPage('/api/admin/status', 'application/json')
    console.log('管理页面和公开状态接口可达。此项不读取凭据，不验证管理员权限。')
  }
  if (options.includes('--voice')) {
    if (maintaining) console.log('正式维护中，语音暂停，恢复后再验证信令。')
    else if (control?.enabled===false) console.log('全服语音已由后台暂停，恢复后再验证信令。')
    else {
      if (!voice) throw new Error('语音部署不可用，请检查 voice.env 和访问域名')
      await checkVoice()
      console.log(`语音信令入口通过，策略 ${voice.policy}，${voice.turn ? '已配置' : '未配置'}中转。实际音频还需双端验证。`)
    }
  }
} catch (err) {
  console.error('巡检失败，' + err.message)
  process.exitCode = 1
}
