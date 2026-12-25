// public/updates.js · 静默更新与版本回退
// 探测发布变化，后台准备本页面必需的文件并逐个校验完整，再在可见空闲的
// 大厅静默重载切换；同一发布对每个页面至多重载一次。旧服务（没有发布
// 索引）经过连续确认后才注销本应用注册并清理专属缓存；单次 404、临时
// 服务错误或断网只退避重试，不误判为降版。

const LIVE = 'chuanxiang-player'
const STAGING = 'chuanxiang-player-next'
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
const staged = new Set() // 已完整就绪的 revision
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
  timer = setTimeout(() => { timer = null; check().catch(() => {}) }, delay)
}

// 输入、弹窗、邀请、提醒、排队候场、对局、结算与维护都视为忙碌。
function busy() {
  if (document.hidden) return true
  if (document.querySelector('dialog[open]')) return true
  if (document.querySelector('#maintenance:not([hidden])')) return true
  if (document.querySelector('#invitations:not([hidden]) li')) return true
  if (document.querySelector('#notice.show')) return true
  const el = document.activeElement
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return true
  const screen = document.body.dataset.screen
  return screen === 'game' || screen === 'room' || screen === 'queue'
}

// 所有检查共用一个在途请求。
function probe() {
  inflight ??= fetch('/release.json', { cache: 'no-store' })
    .finally(() => { inflight = null })
  return inflight
}

async function check() {
  // 未受控页面（首次访问或回退后）没有可切换的运行版本。
  if (!navigator.serviceWorker?.controller) return
  trace.push('check @' + Math.round(performance.now()))

  let res
  try {
    res = await probe()
  } catch (e) {
    retireStreak = 0
    trace.push('probe-fail ' + (e?.message ?? e))
    return schedule(BACKOFF[Math.min(backoff++, BACKOFF.length - 1)])
  }
  if (res.status === 404) {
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

  if (release.revision === pageRevision()) return schedule(POLL) // 已运行当前发布
  if (sessionStorage.getItem('appliedRevision') === release.revision) {
    // 本页面已切换过该发布；meta 仍旧值说明导航后自会更新。
    trace.push('already-applied')
    return schedule(POLL)
  }
  trace.push('preparing ' + release.revision)
  if (!await prepare(release)) {
    trace.push('prepare-fail')
    return schedule(BACKOFF[Math.min(backoff++, BACKOFF.length - 1)])
  }
  if (busy()) { trace.push('busy-hold'); return schedule(POLL) } // 就绪但不打扰：空闲后再来，无需重下

  trace.push('switching')
  await switchOver(release)
  sessionStorage.setItem('appliedRevision', release.revision)
  location.reload()
}

// 必要文件 = 启动集 + 本页面已经在用的资源；未用过的分类不批量下载。
// 首页除外：它由服务端实时注入版本标识，内容随发布渲染，永远直接在线取。
async function needed(release) {
  const live = await caches.open(LIVE)
  const list = []
  for (const file of release.files) {
    if (file.path === '/') continue
    if (file.bootstrap || await live.match(file.path)) list.push(file)
  }
  return list
}

// 后台准备：逐文件下载、校验 sha256、存入准备区；失败留下可续传的半成品。
async function prepare(release) {
  if (staged.has(release.revision)) return true
  try {
    const staging = await caches.open(STAGING)
    for (const file of await needed(release)) {
      const hit = await staging.match(file.path)
      if (hit && await sha256hex(await hit.clone().arrayBuffer()) === file.sha256) continue
      // ?retry= 绕过本应用缓存，直取线上完整响应。
      const fresh = await fetch(file.path + '?retry=' + release.revision, { cache: 'reload' })
      if (!fresh.ok) throw new Error(file.path + ' 下载不完整')
      const bytes = await fresh.arrayBuffer()
      if (await sha256hex(bytes) !== file.sha256) throw new Error(file.path + ' 校验失败')
      await staging.put(file.path, new Response(bytes, {
        headers: { 'content-type': fresh.headers.get('content-type') ?? 'application/octet-stream' },
      }))
    }
    staged.add(release.revision)
    return true
  } catch (e) {
    trace.push('prepare-error ' + (e?.message ?? e))
    return false
  }
}

// 全部就绪后才把准备区覆盖进主缓存；重载后的页面即运行新发布。
async function switchOver(release) {
  const staging = await caches.open(STAGING)
  const live = await caches.open(LIVE)
  for (const file of await needed(release)) {
    const src = await staging.match(file.path)
    if (src) await live.put(file.path, src)
  }
}

// 旧服务特征：健康检查正常，且首页是没有发布标识的旧页面。
async function legacySite() {
  try {
    const health = await fetch('/healthz', { cache: 'no-store' })
    if (!health.ok) { trace.push('legacy-health'); return false }
    const home = await fetch('/?retry=legacy-check', { cache: 'reload' })
    if (!home.ok) { trace.push('legacy-home-' + home.status); return false }
    const legacy = !(await home.text()).includes('app-revision')
    trace.push('legacy=' + legacy)
    return legacy
  } catch (e) { trace.push('legacy-error ' + (e?.message ?? e)); return false }
}

// 确认回退：先让下一次导航透传旧站，再注销本应用注册并清理专属缓存，
// 登录、偏好等其他站点数据原样保留。
async function retire() {
  try {
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister()
  } catch {}
  try {
    for (const name of await caches.keys()) {
      if (name.startsWith('chuanxiang-')) await caches.delete(name)
    }
  } catch {}
  sessionStorage.removeItem('appliedRevision')
  location.reload()
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) nudge() })
window.addEventListener('pageshow', event => { if (event.persisted) nudge() })
setInterval(() => { if (!busy()) nudge() }, POLL)
schedule(2000)
