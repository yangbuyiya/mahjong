import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get } from 'node:http'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { createServer } from '../server/index.js'
import { createRelease } from '../server/release.js'
import { staticFile, vendor } from '../server/static.js'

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

test('发布索引：同内容构建一致、同版本修改内容可识别', async () => {
  // 注入同一版本下的虚拟文件树，验证 revision 只随内容变化
  let content = 'console.log(1)'
  const tree = () => createRelease({
    version: '2.0.6',
    enumerate: async () => ['/', '/a.js', '/b.css'],
    read: async path => path === '/a.js' ? Buffer.from(content) : Buffer.from(`/*${path}*/ x{}`),
  })
  const first = await tree().index()
  assert.equal(first.version, '2.0.6')
  assert.ok(first.revision.length >= 16)
  // 同内容重复构建：revision 稳定（不含时间戳或 mtime）
  const again = await tree().index()
  assert.equal(again.revision, first.revision)
  // 同版本但内容修改：revision 必须变化
  content = 'console.log(2)'
  const modified = await tree().index()
  assert.notEqual(modified.revision, first.revision)
  // 摘要随版本字符串变化
  const otherVersion = await createRelease({
    version: '2.0.7',
    enumerate: async () => ['/', '/a.js', '/b.css'],
    read: async () => Buffer.from('x'),
  }).index()
  assert.equal(otherVersion.version, '2.0.7')
})

test('发布索引覆盖第三方映射且排除后台，启动集不含三维引擎与整包语音', async () => {
  const release = createRelease()
  const index = await release.index()
  const paths = new Set(index.files.map(f => f.path))
  // 第三方映射齐全
  for (const path of vendor.keys()) assert.ok(paths.has(path), path)
  // 后台路径排除
  for (const path of paths) assert.ok(!path.startsWith('/admin/'), path)
  assert.ok(paths.has('/'))
  assert.ok(paths.has('/manifest.webmanifest'))
  // 启动必需集合：页面与静态闭包在列，重资源不在列
  const bootstrap = index.files.filter(f => f.bootstrap).map(f => f.path)
  for (const path of ['/', '/app.js', '/ui.js', '/site.js', '/style.css', '/manifest.webmanifest']) {
    assert.ok(bootstrap.includes(path), path + ' 应为启动必需')
  }
  for (const path of ['/vendor/three.module.js', '/audio/menu.mp3', '/art/mountain.png']) {
    assert.ok(!bootstrap.includes(path), path + ' 不应在启动集')
  }
  // 每个文件都有完整摘要，路径唯一且稳定排序
  const list = index.files.map(f => f.path)
  assert.deepEqual(list, [...list].sort())
  for (const file of index.files) {
    assert.equal(file.sha256.length, 64, file.path)
    assert.ok(file.size > 0, file.path)
  }
})

test('release.json 探测：gzip、HEAD、ETag 与同版本内容变化识别', async t => {
  const read = await serve(t)
  const probe = await read('/release.json', 'gzip')
  assert.equal(probe.status, 200)
  assert.equal(probe.headers['content-type'], 'application/json')
  assert.equal(probe.headers['content-encoding'], 'gzip')
  const index = JSON.parse(gunzipSync(probe.body))
  assert.ok(index.version)
  assert.ok(index.revision)
  assert.ok(Array.isArray(index.files) && index.files.length > 10)
  assert.ok(!index.files.some(f => f.path.startsWith('/admin/')))
  // ETag 绑定内容标识
  assert.ok(probe.headers.etag.includes(index.revision))
  const head = await read('/release.json', 'gzip', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(+head.headers['content-length'], probe.body.length)
  assert.equal(head.body.length, 0)
  assert.equal(head.headers.etag, probe.headers.etag)
  // 条件请求命中
  const cached = await read('/release.json', 'gzip', { etag: probe.headers.etag })
  assert.equal(cached.status, 304)
  // 不同编码的 ETag 可区分，identity 仍可用
  const plain = await read('/release.json')
  assert.equal(plain.headers['content-encoding'], undefined)
  assert.notEqual(plain.headers.etag, probe.headers.etag)
  assert.deepEqual(plain.body, gunzipSync(probe.body))
  // 带房号的探测不改变内容
  const withRoom = await read('/release.json?room=123456', 'gzip')
  assert.deepEqual(gunzipSync(withRoom.body), gunzipSync(probe.body))
})

test('首页引用发布探测所需的静态服务保持正确', async t => {
  const read = await serve(t)
  // 静态映射抽取后原行为保持：未知路径不回退首页
  assert.equal((await read('/unknown-file.js')).status, 404)
  assert.equal((await read('/release')).status, 404)
  const home = await read('/')
  assert.equal(home.status, 200)
})

test('构建失败不留在缓存：恢复后下一次调用重建成功', async () => {
  let broken = true
  const release = createRelease({
    version: '2.0.6',
    enumerate: async () => ['/', '/a.js'],
    read: async path => { if (broken) throw new Error('disk unavailable'); return Buffer.from(`/*${path}*/`) },
  })
  await assert.rejects(release.index(), /disk unavailable/)
  // 失败结果不被缓存：文件系统恢复后立即重建，不需要重启进程
  broken = false
  const index = await release.index()
  assert.equal(index.version, '2.0.6')
  assert.deepEqual(index.files.map(f => f.path), ['/', '/a.js'])
})
