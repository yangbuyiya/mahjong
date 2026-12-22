export function reject(status, message) {
  throw new RequestError(message, { cause: status })
}

class RequestError extends Error {}

export function replyError(req, res, err) {
  req.resume()
  const known = err instanceof RequestError
  res.statusCode = known ? err.cause : 503
  res.end(JSON.stringify({ error: known ? err.message : '账号服务暂时不可用，请稍后再试' }))
}

export function originCheck(origin) {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i
  if (origin) {
    const site = new URL(origin)
    const loopback = site.protocol === 'http:' && local.test(site.host)
    if ((!loopback && site.protocol !== 'https:') || site.origin !== origin) throw Error('请检查 GAME_ORIGIN')
  }
  return req => {
    const { host, origin: source, upgrade } = req.headers
    if (!host) return false
    if (!origin && !local.test(host)) return false
    const expected = (origin?.startsWith('https:') ? 'https://' : 'http://') + host.toLowerCase()
    if (origin && expected !== origin) return false
    if (source !== undefined) return source === expected
    // Navigating to a same-origin GET can omit Origin. A WebSocket cannot.
    return req.method === 'GET' && !upgrade && req.url !== '/ws' &&
      (!req.headers['sec-fetch-site'] || ['none', 'same-origin'].includes(req.headers['sec-fetch-site']))
  }
}

export async function readJson(req, fields) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) {
    reject(415, '请使用 JSON 提交')
  }
  const chunks = []
  let bytes = 0
  if (Number(req.headers['content-length']) > 4096) reject(413, '请求过大')
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > 4096) reject(413, '请求过大')
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    reject(400, '请求格式错误')
  }
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).length !== fields.length || fields.some(k => typeof body[k] !== 'string')) {
    reject(400, '请核对提交内容')
  }
  return body
}

export function address(input) {
  const email = input.trim().toLowerCase()
  const [local, domain, extra] = email.split('@')
  if (email.length > 254 || /[\p{Cc}]/u.test(input) || !domain?.includes('.') || extra !== undefined ||
      local.length > 64 || !/^[a-z0-9!#$%&'*+/=?^_{|}~.-]+$/.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
      domain.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    reject(400, '请输入有效邮箱')
  }
  return email
}

export function nickname(input) {
  const name = input.replace(/[\p{Cc}\p{Cf}<>&"']/gu, '').trim()
  if (!name || !name.isWellFormed() || [...name].length > 12) reject(400, '昵称需要 1 至 12 个字')
  return name
}
