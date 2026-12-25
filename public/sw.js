// public/sw.js · 玩家端静态缓存
// 只处理同源公开静态 GET 与玩家页面导航；接口、后台、健康检查、发布探测、
// 手动重试与带 Range 的媒体分段一律透传网络，不写入缓存。缓存里只放
// 同源、完整、可校验的公开响应，键为规范路径，导航一律复用不含参数的首页。
const CACHE = 'chuanxiang-player'
const HOME = '/'
const EXCLUDED = [
  /^\/admin(?:\/|$)/, // 后台及其资源：访问限制与响应头保持服务端原样
  /^\/api\//, // 账号等业务接口
  /^\/healthz$/,
  /^\/release\.json$/, // 发布探测交给检查更新的逻辑
]

self.addEventListener('install', event => {
  // 启动集预热失败不阻断安装：首次访问仍走网络，运行期按需复用。
  event.waitUntil(warmBootstrap().catch(() => {}))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // 只回收本应用失去引用的旧缓存，不动其他站点数据。
    for (const name of await caches.keys()) {
      if (name.startsWith('chuanxiang-') && name !== CACHE) await caches.delete(name)
    }
  })())
})

// 启动集预热：从发布探测读取 bootstrap 标记，逐个请求并入缓存。
async function warmBootstrap() {
  const res = await fetch('/release.json', { cache: 'no-store' })
  if (!res.ok) return
  const release = await res.json()
  const paths = release.files?.filter(f => f.bootstrap).map(f => f.path) ?? []
  const cache = await caches.open(CACHE)
  for (const path of paths) {
    if (path === HOME) continue // 首页副本统一由导航处理写入
    if (await cache.match(path)) continue
    try {
      const fresh = await fetch(path)
      if (storable(fresh)) await cache.put(path, fresh.clone())
    } catch {}
  }
}

// 只信同源、完整、可缓存的响应：部分内容、重定向产物与私有/禁存标记不入库。
function storable(res) {
  return res.status === 200 && res.type === 'basic' && !res.redirected &&
    !res.headers.has('content-range') &&
    !/no-store|private/i.test(res.headers.get('cache-control') || '')
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.searchParams.has('retry')) return // 手动重试强制在线
  if (request.headers.has('range')) return // 媒体分段直达网络，不把部分响应当完整文件
  if (EXCLUDED.some(re => re.test(url.pathname))) return

  if (request.mode === 'navigate') {
    // 邀请参数交给页面；缓存键是不含参数的公开首页或各自的公开页面。
    const key = url.pathname === '/' ? HOME : url.pathname
    event.respondWith(networkFirst(request, key))
    return
  }
  // 未知路径透传，由服务端原样应答，绝不返回游戏首页。
  if (!/\.[a-z0-9]+$/i.test(url.pathname)) return
  event.respondWith(cacheFirst(request, url.pathname))
})

async function networkFirst(request, key) {
  const cache = await caches.open(CACHE)
  try {
    const fresh = await fetch(request)
    if (storable(fresh)) cache.put(key, fresh.clone()).catch(() => {})
    return fresh
  } catch {
    const hit = await cache.match(key)
    if (hit) return hit
    // 无缓存且首次离线：交给平台显示网络错误，不伪造可玩状态。
    throw new Error('offline')
  }
}

async function cacheFirst(request, key) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(key)
  if (hit) return hit
  const fresh = await fetch(request)
  if (storable(fresh)) cache.put(key, fresh.clone()).catch(() => {})
  return fresh
}
