// public/updates.js · 静默更新与版本回退
// 探测发布变化，后台准备本页面必需的文件并逐个校验完整，再在可见空闲的
// 大厅静默重载切换；同一发布对每个页面至多重载一次。旧服务（没有发布
// 索引）经过连续确认后才注销本应用注册并清理专属缓存；单次 404、临时
// 服务错误或断网只退避重试，不误判为降版。

const LIVE = 'chuanxiang-player'
const PREFIX = 'chuanxiang-player-next-'
// 时序参数可由 localStorage.update-tuning 覆盖（仅测试加速）；生产用默认值。
const TUNING = (() => {
  try { return JSON.parse(localStorage.getItem('update-tuning') ?? '{}') } catch { return {} }
})()
const POLL = TUNING.poll ?? 90000 // 可见空闲大厅的低频检查间隔
const BACKOFF = TUNING.backoff ?? [15000, 30000, 60000, 120000]
const RETIRE_CONFIRM = TUNING.retireConfirm ?? 3 // 连续确认旧站无发布后才回退

let timer = null
let backoff = 0
let inflight = null
let retireStreak = 0
let checking=false
// 最近事件轨迹（测试与现场诊断用；生产常驻无害）
export const trace = window.__updatesTrace = []

const pageRevision = () =>
  document.querySelector('meta[name="app-revision"]')?.content ?? ''

const sha256hex = async bytes =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(b => b.toString(16).padStart(2, '0')).join('')

// 大厅、维护恢复等时机催一次检查；防抖合并。
export function nudge() { schedule(1000) }

function schedule(delay) {
  clearTimeout(timer)
  timer = setTimeout(async () => {
    timer=null
    if (checking) return
    checking=true
    try { await check() } catch { schedule(BACKOFF[0]) } finally { checking=false }
  }, delay)
}

// 输入、弹窗、邀请、提醒、排队候场、对局、结算与维护都视为忙碌。
function busy(peer=false) {
  if (!peer && document.hidden) return true
  if (document.body.dataset.screen!=='lobby' || ['preparing','maintenance'].includes(document.body.dataset.service)) return true
  if (document.querySelector('#boot,#lost:not([hidden]),#install-hint:not([hidden])')) return true
  if (document.querySelector('dialog[open]')) return true
  if (document.querySelector('#maintenance:not([hidden])')) return true
  if (document.querySelector('#invitations:not([hidden]) li')) return true
  if (document.querySelector('#notice.show')) return true
  const el = document.activeElement
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return true
  return false
}

// 部分隐私模式读取 serviceWorker 本身就会抛错，不能阻断在线游戏。
let workers
try { workers=navigator.serviceWorker } catch {}
workers?.addEventListener('message',event=>{
  if (event.data==='player-idle') event.ports[0]?.postMessage(!busy(true))
})

async function safeToSwitch() {
  if (busy()) return false
  const peersIdle=await new Promise(resolve=>{
    const {port1,port2}=new MessageChannel()
    const finish=value=>{ clearTimeout(timer); port1.close(); resolve(value) }
    const timer=setTimeout(()=>finish(false),2500)
    port1.onmessage=e=>finish(e.data===true)
    workers.controller.postMessage('player-idle',[port2])
  })
  return peersIdle && !busy()
}

// 所有检查共用一个在途请求。
function probe() {
  inflight ??= fetch('/release.json', { cache: 'no-store' })
    .finally(() => { inflight = null })
  return inflight
}

async function check() {
  // 未受控页面（首次访问或回退后）没有可切换的运行版本。
  if (!workers?.controller) return
  if (trace.length>100) trace.splice(0,50)
  trace.push('check @' + Math.round(performance.now()))

  let res
  try {
    res = await probe()
  } catch (e) {
    retireStreak = 0
    trace.push('probe-fail ' + (e?.message ?? e))
    return schedule(BACKOFF[Math.min(backoff++, BACKOFF.length - 1)])
  }
  if (res.status === 404 && !res.redirected) {
    // 发布入口缺失可能是回退到旧服务；连续确认后才注销，单次缺失只退避。
    if (await legacySite()) {
      if (++retireStreak >= RETIRE_CONFIRM) return retire()
    } else retireStreak = 0
    trace.push('release-404 #' + retireStreak)
    return schedule(BACKOFF[Math.min(backoff++, BACKOFF.length - 1)])
  }
  if (!res.ok) {
    retireStreak = 0
    trace.push('release-' + res.status)
    return schedule(BACKOFF[Math.min(backoff++, BACKOFF.length - 1)])
  }
  backoff = 0
  retireStreak = 0

  let release
  try { release = await res.json() } catch (e) { trace.push('json-fail ' + e); return schedule(BACKOFF[0]) }
  if (!release?.revision || !Array.isArray(release.files)) { trace.push('bad-payload'); return schedule(BACKOFF[0]) }

  if (!/^[\w-]{1,96}$/.test(release.revision)) return schedule(BACKOFF[0])
  if (release.revision === pageRevision()) {
    sessionStorage.removeItem('appliedRevision')
    // 只在已运行目标发布、所有窗口均空闲时回收历史准备区。
    const stale=(await caches.keys()).filter(n=>n.startsWith(PREFIX) && n!==PREFIX+release.revision)
    if (stale.length && await safeToSwitch()) {
      const active=(await (await caches.open(LIVE)).match('/'))?.headers.get('x-player-cache')
      for (const name of stale) if (name!==active) await caches.delete(name)
    }
    return schedule(POLL)
  } // 已运行当前发布
  if (sessionStorage.getItem('appliedRevision') === release.revision) {
    // 本页面已切换过该发布；meta 仍旧值说明导航后自会更新。
    trace.push('already-applied')
    return schedule(POLL)
  }
  trace.push('preparing ' + release.revision)
  const home = await prepare(release)
  if (!home) {
    trace.push('prepare-fail')
    return schedule(BACKOFF[Math.min(backoff++, BACKOFF.length - 1)])
  }
  const root=await caches.open(LIVE)
  if (!await safeToSwitch()) { trace.push('busy-hold'); return schedule(POLL) }
  // 以单次写入同时发布首页和目标缓存名，失败时原版本不变。
  await root.put('/', home)
  if (busy()) return schedule(POLL)
  trace.push('switching')
  sessionStorage.setItem('appliedRevision', release.revision)
  location.reload()
}

function publicResponse(res) {
  return res.status===200 && !res.redirected && !res.headers.has('content-range') &&
    !/no-store|private/i.test(res.headers.get('cache-control') || '')
}

// 启动集和已用过的文件逐个核验。复用命中的文件，断点重试只下载缺少的部分。
async function prepare(release) {
  try {
    const root=await caches.open(LIVE)
    const name=PREFIX+release.revision
    const active=(await root.match('/'))?.headers.get('x-player-cache') || LIVE
    const live=await caches.open(active)
    const staging=await caches.open(name)
    const used=new Set((await live.keys()).map(r=>new URL(r.url).pathname))
    for (const file of release.files) {
      if (file.path==='/' || !(file.bootstrap || used.has(file.path))) continue
      const url=new URL(file.path,location.origin)
      if (url.origin!==location.origin || url.pathname!==file.path || /^\/(admin|api|healthz|release\.json)(\/|$)/.test(file.path)) return
      const matches=async res=>res && await sha256hex(await res.clone().arrayBuffer())===file.sha256
      if (await matches(await staging.match(file.path))) continue
      let src=await live.match(file.path)
      if (!await matches(src)) {
        src=await fetch(file.path+'?retry='+release.revision,{cache:'reload'})
        if (!publicResponse(src) || !await matches(src)) throw new Error(file.path+' 校验失败')
      }
      await staging.put(file.path,src)
    }
    const fresh=await fetch('/?retry='+release.revision,{cache:'reload'})
    if (!publicResponse(fresh)) return
    const html=await fresh.text()
    if (!html.includes('<meta name="app-revision" content="'+release.revision+'"')) return
    const headers=new Headers(fresh.headers)
    headers.delete('content-encoding')
    headers.delete('content-length')
    headers.set('x-player-cache',name)
    headers.set('x-player-files',encodeURIComponent(JSON.stringify(Object.fromEntries(
      release.files.map(f=>[f.path,f.sha256])))))
    return new Response(html,{headers})
  } catch (e) { trace.push('prepare-error '+e.message) }
}

// 旧服务特征：健康检查正常，且首页是没有发布标识的旧页面。
async function legacySite() {
  try {
    const options={cache:'no-store',redirect:'error'}
    const health = await fetch('/healthz',options)
    if (!health.ok || (await health.json()).ok!==true) return false
    const home = await fetch('/?retry=legacy-check',options)
    if (!home.ok || !home.headers.get('content-type')?.includes('text/html')) return false
    const html=await home.text()
    if (html.includes('app-revision') || !html.includes('id="lobby"') ||
        !html.includes('<script type="module" src="/app.js"')) return false
    const script=await fetch('/app.js?retry=legacy-check',options)
    if (!script.ok || !script.headers.get('content-type')?.includes('javascript')) return false
    const code=await script.text()
    const legacy=code.includes('new WebSocket(') && code.includes("type:'hello'") &&
      code.includes("from './site.js'") && !code.includes("from './updates.js'")
    trace.push('legacy=' + legacy)
    return legacy
  } catch (e) { trace.push('legacy-error ' + (e?.message ?? e)); return false }
}

// 确认回退：先让下一次导航透传旧站，再注销本应用注册并清理专属缓存，
// 登录、偏好等其他站点数据原样保留。
async function retire() {
  if (!await safeToSwitch()) return schedule(POLL)
  const reg=await workers.getRegistration('/')
  if (reg?.active?.scriptURL!==location.origin+'/sw.js' || busy()) return schedule(POLL)
  if (!await reg.unregister()) return schedule(POLL)
  for (const name of await caches.keys()) {
    if (name===LIVE || name.startsWith(PREFIX)) await caches.delete(name)
  }
  sessionStorage.removeItem('appliedRevision')
  location.reload()
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) nudge() })
window.addEventListener('pageshow', event => { if (event.persisted) nudge() })
setInterval(() => { if (!busy()) nudge() }, POLL)
schedule(2000)
