import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMailResolver, isPublicAddress, MAIL_HOST } from '../server/account/mail-dns.js'

const a = {name:'mail.linux.do.',type:1,data:'1.1.1.1',TTL:60}
const aaaa = {name:'MAIL.LINUX.DO',type:28,data:'2606:4700:4700::1111',TTL:30}

function answer(url,records,overrides={}) {
  const type = new URL(url).searchParams.get('type') === 'A' ? 1 : 28
  return {Status:0, TC:false, Question:[{name:'mail.linux.do.',type}], Answer:records, ...overrides}
}

test('自动选址拒绝格式错误、内网、特殊用途、作用域和映射地址', () => {
  for (const ip of [
    null,{},45,'','mail.linux.do','1.1.1.1:465','1.1.1.1\n','127.1','0127.0.0.1','0x7f000001',
    '0.1.2.3','10.1.2.3','100.64.0.1','100.127.255.255','127.255.255.255','169.254.169.254',
    '172.16.0.0','172.31.255.255','192.0.0.8','192.0.2.1','192.88.99.2','192.168.1.1',
    '198.19.255.255','198.51.100.1','203.0.113.1','224.0.0.1','240.1.1.1','255.255.255.255',
    '::','::1','::ffff:127.0.0.1','::ffff:101:101','64:ff9b::1','100::2','fc00::2','fd00::2',
    'fe80::3','ff02::1','2001:0:12::1','2001:2::8','2001:db8::2','2002:c0a8::1',
    '3fff:fff::1','4000::1','2606:4700::1%eth0','[2606:4700::1]'
  ]) assert.equal(isPublicAddress(ip),false,String(ip))
  for (const ip of ['1.1.1.1','100.63.255.255','100.128.0.1','172.15.1.1','172.32.0.1',
    '198.20.0.1','2001:4860:4860::8888','2606:4700::1111']) assert.equal(isPublicAddress(ip),true,ip)
})

test('按需并行查询两家固定服务，仅发送主机名和记录类型，合并并发并规范化去重', async t => {
  assert.equal(MAIL_HOST,'mail.linux.do')
  const fetchImpl = t.mock.fn(async url => {
    const ip6 = url.startsWith('https://dns.google') ? '2606:4700:4700:0:0:0:0:1111' : aaaa.data
    return Response.json(answer(url,[a,{...aaaa,data:ip6}]))
  })
  const resolve = createMailResolver({fetchImpl})
  assert.equal(fetchImpl.mock.callCount(),0)
  const jobs = [resolve(), resolve(), resolve(true)]
  assert.equal(fetchImpl.mock.callCount(),4)
  const results = await Promise.all(jobs)
  const urls = []
  for (const {arguments:[url,options]} of fetchImpl.mock.calls) {
    urls.push(url)
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.equal(options.body,undefined)
    assert.deepEqual(options.headers,{accept:'application/dns-json'})
  }
  assert.deepEqual(urls.sort(),[
    'https://cloudflare-dns.com/dns-query?name=mail.linux.do&type=A',
    'https://cloudflare-dns.com/dns-query?name=mail.linux.do&type=AAAA',
    'https://dns.google/resolve?name=mail.linux.do&type=A',
    'https://dns.google/resolve?name=mail.linux.do&type=AAAA'
  ])
  for (const result of results) assert.deepEqual(result,[a.data,aaaa.data])
  results[0].pop()
  assert.deepEqual(results[1],[a.data,aaaa.data])
  assert.deepEqual(await resolve(),[a.data,aaaa.data])
  assert.equal(fetchImpl.mock.callCount(),4)
})

test('按最短 TTL 到期替换，强制刷新也合并并发，零 TTL 当次可用但不缓存', async t => {
  let clock = 1000, data = a.data, TTL = 3
  const fetchImpl = t.mock.fn(async url => Response.json(answer(url,[
    {...a,data,TTL:url.startsWith('https://dns.google') ? TTL : 60}
  ]),{headers:{age:'1'}}))
  const resolve = createMailResolver({fetchImpl,now:() => clock})
  assert.deepEqual(await resolve(),['1.1.1.1'])
  data = '8.8.8.8'
  clock = 2999
  assert.deepEqual(await resolve(),['1.1.1.1'])
  clock = 3000
  assert.deepEqual(await resolve(),['8.8.8.8'])
  data = '9.9.9.9'
  TTL = 0
  const results = await Promise.all([resolve(true),resolve(true),resolve()])
  for (const result of results) assert.deepEqual(result,['9.9.9.9'])
  assert.equal(fetchImpl.mock.callCount(),12)
  data = a.data
  assert.deepEqual(await resolve(),[a.data])
  assert.equal(fetchImpl.mock.callCount(),16)
})

test('单源故障不影响另一家，过滤无关域名、类型、地址族、TTL 和非公网记录', async () => {
  const resolve = createMailResolver({fetchImpl:async url => {
    if (url.startsWith('https://dns.google')) throw new Error('unavailable')
    if (url.endsWith('=AAAA')) return Response.json(answer(url,[{...aaaa,data:'8.8.8.8'}]))
    return Response.json(answer(url,[
      null,{}, {...a,name:'mail.linux.do.example'}, {...a,type:28}, {...a,type:5},
      {...a,data:'127.0.0.1'}, {...a,data:aaaa.data}, {...a,data:1}, {...a,TTL:'60'},
      {...a,TTL:-1}, {...a,TTL:0.5}, {...a,TTL:2**31}, {...a,data:'9.9.9.9'}
    ]))
  }})
  assert.deepEqual(await resolve(),['9.9.9.9'])
})

test('拒绝错误、截断、查询不匹配和超过限额的响应，失败不泄漏原始错误也不缓存', async () => {
  let reply
  const resolve = createMailResolver({fetchImpl:async url => reply(answer(url,[a,aaaa]))})
  reply = data => Response.json(data)
  assert.deepEqual(await resolve(),[a.data,aaaa.data])
  for (reply of [
    () => { throw new Error('sensitive') },
    () => new Response('sensitive invalid json'),
    data => Response.json(data,{status:500}),
    data => Response.json({...data,Status:2}),
    data => Response.json({...data,TC:true}),
    data => Response.json({...data,Question:[{name:'elsewhere.test',type:1}]}),
    data => Response.json({...data,Question:[{name:a.name,type:5}]}),
    data => Response.json({...data,Answer:[{...a,data:'10.0.0.1'}]}),
    data => Response.json(data,{headers:{'content-length':'1000000'}}),
    data => Response.json({...data,Comment:'x'.repeat(16384)})
  ]) {
    await assert.rejects(resolve(true),{code:'EDNS',message:'SMTP 域名解析失败'})
    await assert.rejects(resolve(),{code:'EDNS'})
  }
  reply = data => Response.json(data)
  assert.deepEqual(await resolve(),[a.data,aaaa.data])
})

test('无 Content-Length 的流式响应读到超限即取消，不等待剩余内容', async t => {
  const cancel = t.mock.fn()
  const resolve = createMailResolver({fetchImpl:async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.alloc(16384))
      controller.enqueue(Buffer.alloc(1))
    },
    cancel
  }))})
  await assert.rejects(resolve(),{code:'EDNS'})
  assert.equal(cancel.mock.callCount(),4)
})

test('共同超时会取消慢查询，保留已完成结果，全部超时时返回 EDNS', {timeout:2000}, async () => {
  let slow = false
  const signals = []
  const resolve = createMailResolver({timeoutMs:20,fetchImpl:async (url,{signal}) => {
    if (!slow && url.startsWith('https://dns.google')) return Response.json(answer(url,[a]))
    signals.push(signal)
    return new Promise(() => {})
  }})
  assert.deepEqual(await resolve(),[a.data])
  assert.equal(signals.length,2)
  slow = true
  await assert.rejects(resolve(true),{code:'EDNS'})
  assert.equal(signals.length,6)
  assert.ok(signals.every(signal => signal.aborted))
})
