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

// 标签页和独立窗口共享缓存。无法确认的窗口一律按忙碌处理。
self.addEventListener('message',event=>{
  if (event.data!=='player-idle' || !event.ports[0]) return
  event.waitUntil((async()=>{
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true})
    const peers=clients.filter(c=>c.id!==event.source.id && new URL(c.url).pathname==='/')
    const replies=await Promise.all(peers.map(peer=>new Promise(resolve=>{
      const {port1,port2}=new MessageChannel()
      const finish=value=>{clearTimeout(timer);port1.close();resolve(value)}
      const timer=setTimeout(()=>finish(false),1500)
      port1.onmessage=e=>finish(e.data===true)
      peer.postMessage('player-idle',[port2])
    })))
    event.ports[0].postMessage(replies.every(Boolean))
  })())
})

// 启动集预热：从发布探测读取 bootstrap 标记，逐个请求并入缓存。
async function warmBootstrap() {
  const cache = await caches.open(CACHE)
  if (await cache.match(HOME)) return
  const res = await fetch('/release.json', { cache: 'no-store' })
  if (!res.ok) return
  const release = await res.json()
  const home = await fetch(HOME)
  if (!storable(home)) return
  const html=await home.text()
  if (!html.includes('content="'+release.revision+'"')) return
  for (const file of release.files) {
    if (!file.bootstrap || file.path===HOME) continue
    const url=new URL(file.path,self.location.origin)
    if (url.origin!==self.location.origin || url.pathname!==file.path ||
        EXCLUDED.some(re=>re.test(file.path))) return
    const fresh=await fetch(file.path)
    if (!storable(fresh) || !await matches(fresh,file.sha256)) return
    await cache.put(file.path,fresh)
  }
  // 只在完整启动集就绪后发布首页。公开摘要与首页一并保存，重启后仍能核验。
  const headers=new Headers(home.headers)
  // Body is stored uncompressed, so the gzip-variant ETag would validate the
  // wrong bytes; drop it rather than serve a mismatched validator.
  headers.delete('etag')
  headers.delete('content-encoding')
  headers.delete('content-length')
  headers.set('x-player-files',encodeURIComponent(JSON.stringify(Object.fromEntries(
    release.files.map(f=>[f.path,f.sha256])))))
  await cache.put(HOME,new Response(html,{headers}))
}

async function matches(response,expected) {
  const digest=await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer())
  return [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('')===expected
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
  if (request.headers.has('authorization') || (request.referrer && new URL(request.referrer).pathname.startsWith('/admin'))) return

  if (request.mode === 'navigate') {
    // 首页与资源目录一起切换，避免新首页引用上一版的脚本。邀请参数仍由页面处理。
    if (url.pathname===HOME) event.respondWith(playerHome(request))
    return
  }
  // 未知路径透传，由服务端原样应答，绝不返回游戏首页。
  if (url.search || !/\.[a-z0-9]+$/i.test(url.pathname)) return
  event.respondWith(cacheFirst(request, url.pathname))
})

async function playerHome(request) {
  try {
    const hit=await (await caches.open(CACHE)).match(HOME)
    if (hit) return hit
  } catch {}
  return fetch(request)
}

async function cacheFirst(request, key) {
  let cache,expected
  try {
    cache=await caches.open(CACHE)
    const home=await cache.match(HOME)
    const index=home?.headers.get('x-player-files')
    if (!index) return fetch(request)
    expected=JSON.parse(decodeURIComponent(index))[key]
    if (!expected) return fetch(request)
    const current=home.headers.get('x-player-cache')
    if (current) cache=await caches.open(current)
    const hit=await cache.match(key)
    if (hit) return hit
  } catch { return fetch(request) }
  const fresh = await fetch(request)
  if (storable(fresh)) {
    if (!await matches(fresh,expected)) {
      // 新上线的脚本不能在旧牌局中执行，交给已有的模块降级及重试入口。
      if (key.endsWith('.js')) return new Response(null,{status:503})
      return fresh
    }
    await cache.put(key,fresh.clone()).catch(()=>{})
  }
  return fresh
}
