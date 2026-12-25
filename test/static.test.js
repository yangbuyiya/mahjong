import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { get } from 'node:http'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { createServer } from '../server/index.js'

// Use the wire bytes (fetch transparently decompresses the response).
async function serve(t) {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return async (path, accept, { method = 'GET', etag } = {}) => {
    const headers = {}
    if (accept) headers['Accept-Encoding'] = accept
    if (etag) headers['If-None-Match'] = etag
    const request = get({ host: '127.0.0.1', port: server.address().port, path, method, headers })
    const [response] = await once(request, 'response')
    const chunks = []
    for await (const chunk of response) chunks.push(chunk)
    return { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }
  }
}

test('3D 模块并发请求复用压缩内容，HEAD 长度与 GET 一致，按编码校验缓存', async t => {
  const read = await serve(t)
  const path = '/vendor/three.core.js'
  const [gzip, head, raw] = await Promise.all([
    read(path, 'br, GZIP'),
    read(path + '?v=2', 'gzip', { method: 'HEAD' }),
    read(path, 'identity'),
  ])
  assert.equal(gzip.status, 200)
  assert.equal(gzip.headers['content-encoding'], 'gzip')
  assert.equal(+gzip.headers['content-length'], gzip.body.length)
  assert.ok(gzip.body.length < raw.body.length / 2)
  assert.deepEqual(gunzipSync(gzip.body), raw.body)
  assert.equal(head.body.length, 0)
  for (const key of ['etag', 'content-type', 'content-length', 'content-encoding', 'vary']) {
    assert.equal(head.headers[key], gzip.headers[key])
  }
  assert.notEqual(raw.headers.etag, gzip.headers.etag)
  const cached = await read(path, 'gzip', { etag: '"old", ' + gzip.headers.etag })
  assert.equal(cached.status, 304)
  assert.equal(cached.body.length, 0)
  assert.equal(cached.headers.etag, gzip.headers.etag)
  for (const file of [raw, gzip, cached]) assert.equal(file.headers.vary, 'Accept-Encoding')
  assert.equal((await read(path, 'gzip', { etag: raw.headers.etag })).status, 200)
})

test('后台仅提供独立构建产物，未构建时游戏仍可用，未知路径不回退到首页', async t => {
  const read = await serve(t)
  const home = await read('/')
  assert.equal(home.status, 200)
  assert.doesNotMatch(home.body.toString(), /\/(api\/)?admin\//)
  assert.equal((await read('/admin')).headers.location, '/admin/')
  for (const path of ['/admin/not-found.js', '/admin/%2e%2e/app.js', '/admin/../package.json',
    '/admin/src/main.ts', '/admin/anything', '/admin/assets/app.js.map', '/admin-web/package.json']) {
    assert.equal((await read(path)).status, 404, path)
  }
  const page = await read('/admin/?from=test')
  if (!['../public/admin/index.html','../admin-web/dist/index.html'].some(p=>existsSync(new URL(p,import.meta.url)))) {
    assert.equal(page.status, 503)
    return
  }
  assert.equal(page.status, 200)
  assert.equal(page.headers['x-frame-options'], 'DENY')
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/)
  const assets = [...page.body.toString().matchAll(/(?:src|href)="(\/admin\/assets\/[^"]+)"/g)]
  assert.ok(assets.some(([,file]) => file.endsWith('.js')))
  for (const [,file] of assets) {
    const asset = await read(file, 'gzip')
    assert.equal(asset.status, 200, file)
    const cached = await read(file, 'gzip', {etag:asset.headers.etag})
    assert.equal(cached.status,304)
  }
})

test('静态文本遵循 Accept-Encoding 权重与显式禁用', async t => {
  const read = await serve(t)
  const plain = await read('/app.js')
  assert.equal(plain.headers['content-encoding'], undefined)
  for (const accept of ['gzip;q=0, *', 'identity, gzip;q=0.3', 'br']) {
    const response = await read('/app.js', accept)
    assert.equal(response.headers['content-encoding'], undefined)
    assert.deepEqual(response.body, plain.body)
  }
  assert.equal((await read('/style.css', '*')).headers['content-encoding'], 'gzip')
  assert.equal((await read('/', 'gzip;q=0, identity;q=0')).status, 406)
})

test('MP3 直接传输原始文件并保留缓存更新校验', async t => {
  const read = await serve(t)
  const path = '/audio/menu.mp3'
  const file = await read(path, 'gzip')
  assert.equal(file.headers['content-type'], 'audio/mpeg')
  assert.equal(file.headers['content-encoding'], undefined)
  assert.equal(file.headers['cache-control'], 'no-cache')
  assert.deepEqual(file.body, await readFile(new URL('../public' + path, import.meta.url)))
  assert.equal((await read(path, 'identity', { etag: file.headers.etag })).status, 304)
})

test('应用清单声明川湘麻将身份、固定首页与全屏回退，图标可取且带房号访问不改身份', async t => {
  const read = await serve(t)
  const manifest = await read('/manifest.webmanifest', 'gzip')
  assert.equal(manifest.status, 200)
  assert.equal(manifest.headers['content-type'], 'application/manifest+json')
  assert.equal(manifest.headers['content-encoding'], 'gzip')
  const app = JSON.parse(gunzipSync(manifest.body))
  assert.equal(app.name, '川湘麻将')
  assert.equal(app.short_name, '川湘麻将')
  assert.equal(app.lang, 'zh-CN')
  assert.equal(app.start_url, '/')
  assert.equal(app.scope, '/')
  // 全屏优先，独立窗口回退，不锁定方向
  assert.equal(app.display, 'fullscreen')
  assert.ok(app.display_override?.includes('standalone'))
  assert.equal(app.orientation, undefined)
  assert.equal(app.theme_color, '#123e34')
  // 清单里声明的每个图标必须可取，尺寸与声明一致
  assert.ok(app.icons.length >= 2)
  for (const icon of app.icons) {
    const file = await read(icon.src)
    assert.equal(file.status, 200, icon.src)
    assert.equal(file.headers['content-type'], 'image/png', icon.src)
    assert.equal(file.body.readUInt32BE(16), Number(icon.sizes.split('x')[0]), icon.src)
    assert.equal(file.body.readUInt32BE(20), Number(icon.sizes.split('x')[1]), icon.src)
  }
  // 苹果触控图标随首页声明并可取
  const home = await read('/', 'gzip')
  assert.match(gunzipSync(home.body).toString(), /rel="manifest" href="\/manifest\.webmanifest"/)
  assert.match(gunzipSync(home.body).toString(), /rel="apple-touch-icon" href="\/art\/apple-touch-icon\.png"/)
  const touch = await read('/art/apple-touch-icon.png')
  assert.equal(touch.status, 200)
  assert.equal(touch.body.length, touch.headers['content-length'] ? +touch.headers['content-length'] : touch.body.length)
  assert.equal(touch.body.readUInt32BE(16), 180)
  assert.equal(touch.body.readUInt32BE(20), 180)
  // 带房号的邀请链接不改变应用身份：清单与首页内容一致
  assert.deepEqual(gunzipSync((await read('/manifest.webmanifest?room=123456', 'gzip')).body), gunzipSync(manifest.body))
  const withRoom = await read('/?room=123456', 'gzip')
  assert.deepEqual(withRoom.headers.etag, home.headers.etag)
  assert.deepEqual(gunzipSync(withRoom.body), gunzipSync(home.body))
})

test('首页随附实际版本，大厅角落显示且不被远端发布覆盖', async t => {
  const read = await serve(t)
  const home = await read('/', 'gzip')
  const html = gunzipSync(home.body).toString()
  // 页面版本来自服务端注入的发布版本，与发布索引一致
  const pkg = await import('../package.json', { with: { type: 'json' } })
  const version = pkg.default.version
  assert.match(html, new RegExp(`<meta name="app-version" content="${version}">`))
  const probe = await read('/release.json')
  assert.equal(JSON.parse(probe.body).version, version)
  // 页面自带填充脚本：读 meta 而非远端接口，旧页面连新服务不提前变号
  assert.match(html, /querySelector\('meta\[name="app-version"\]'\)/)
  assert.doesNotMatch(html, /release\.json/)
  assert.match(html, /id="app-version"/)
  assert.match(html, /class="app-version"/)
  // 同页面重复请求命中条件请求；版本变化时 ETag 必然变化
  const cached = await read('/', 'gzip', { etag: home.headers.etag })
  assert.equal(cached.status, 304)
  assert.ok(home.headers.etag.includes('v' + version))
  // HEAD 与 gzip 一致
  const head = await read('/', 'gzip', { method: 'HEAD' })
  assert.equal(head.headers.etag, home.headers.etag)
  assert.equal(+head.headers['content-length'], home.body.length)
})
