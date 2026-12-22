import { BlockList, isIP, SocketAddress } from 'node:net'

export const MAIL_HOST = 'mail.linux.do'
const sources = ['https://dns.google/resolve', 'https://cloudflare-dns.com/dns-query']
const types = [{name:'A',type:1,family:4}, {name:'AAAA',type:28,family:6}]
const maxBytes = 16 * 1024

// Restrict SMTP candidates to ordinary unicast. Exclude IANA special-purpose
// networks, including documentation, transition and benchmarking addresses.
const reserved = new BlockList()
for (const [address,bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24],
  ['192.31.196.0',24], ['192.52.193.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['192.175.48.0',24], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24],
  ['224.0.0.0',3]
]) reserved.addSubnet(address,bits)
const unicast6 = new BlockList()
unicast6.addSubnet('2000::',3,'ipv6')
for (const [address,bits] of [
  ['2001::',23], ['2001:db8::',32], ['2002::',16], ['2620:4f:8000::',48],
  ['3ffe::',16], ['3fff::',20]
]) reserved.addSubnet(address,bits,'ipv6')

export function isPublicAddress(ip) {
  if (typeof ip !== 'string' || ip.includes('%')) return false
  const family = isIP(ip)
  if (family === 4) return !reserved.check(ip)
  return family === 6 && unicast6.check(ip,'ipv6') && !reserved.check(ip,'ipv6')
}

function matches(record,type) {
  return record?.type === type && typeof record.name === 'string' &&
    record.name.toLowerCase().replace(/\.$/,'') === MAIL_HOST
}

async function query(fetchImpl,source,{name,type,family},signal) {
  const response = await fetchImpl(source+'?name='+MAIL_HOST+'&type='+name,{
    headers:{accept:'application/dns-json'}, redirect:'error', credentials:'omit', cache:'no-store', signal
  })
  if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    return []
  }
  // Content-Length can be absent or refer to compressed bytes.
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) return []
    chunks.push(chunk)
  }
  const {Status,TC,Question,Answer} = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const age = Number(response.headers.get('age'))
  if (Status !== 0 || TC || !Number.isSafeInteger(age) || age < 0 ||
      !Array.isArray(Question) || Question.length !== 1 ||
      !matches(Question[0],type) || !Array.isArray(Answer)) return []

  const records = []
  for (const row of Answer) {
    if (!matches(row,type) || !Number.isInteger(row.TTL) || row.TTL < 0 || row.TTL > 0x7fffffff ||
        !isPublicAddress(row.data) || isIP(row.data) !== family) continue
    const address = family === 4 ? row.data : new SocketAddress({family:'ipv6',address:row.data}).address
    records.push({address,ttl:Math.max(0,row.TTL - age)})
  }
  return records
}

export function createMailResolver({fetchImpl=globalThis.fetch,now=Date.now,timeoutMs=2200}={}) {
  let cache, pending
  async function refresh() {
    const start = now()
    const controller = new AbortController()
    let timer
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        controller.abort()
        resolve([])
      },timeoutMs)
    })
    try {
      const requests = types.flatMap(type => sources.map(source =>
        Promise.race([query(fetchImpl,source,type,controller.signal).catch(() => []),deadline])))
      const records = (await Promise.all(requests)).flat()
      if (!records.length) throw Object.assign(new Error('SMTP 域名解析失败'),{code:'EDNS'})
      const addresses = [...new Set(records.map(record => record.address))]
      const ttl = Math.min(...records.map(record => record.ttl))
      cache = {addresses,expires:start + ttl * 1000}
      return addresses
    } finally {
      clearTimeout(timer)
    }
  }

  return async function resolveAddresses(force=false) {
    if (pending) return [...await pending]
    if (!force && cache && now() < cache.expires) return [...cache.addresses]
    cache = undefined
    pending = refresh().finally(() => { pending = undefined })
    return [...await pending]
  }
}
