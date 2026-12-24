import { isIP } from 'node:net'
import { resolve } from 'node:path'
import nodemailer from 'nodemailer'
import { createMailResolver, MAIL_HOST } from './mail-dns.js'
import { addressHistory, autoSocket, directTls } from './mail-route.js'

export class MailError extends Error {}

function invalid(field) {
  throw new MailError('请检查账号配置 ' + field)
}

function site(value, production) {
  const url = URL.parse(value)
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value)) invalid('GAME_ORIGIN')
  const local = ['127.0.0.1','[::1]','localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && (production || !local)) invalid('GAME_ORIGIN')
  return url.origin
}

// Only bare, single mailboxes are allowed. Do not interpret the submitted
// address as a display name, a group, or a comma-separated recipient list.
export function mailbox(value) {
  if (typeof value !== 'string' || value.length > 254 || /[^!-~]/.test(value)) return false
  const parts = value.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  return local.length <= 64 && local.split('.').every(p => /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i.test(p)) &&
    domain.includes('.') && domain.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(p))
}

export function maskedAddress(email) {
  const domain = email.slice(email.indexOf('@'))
  const masked = email[0] + '***' + domain
  // Asterisks are legal in the local part of a mailbox.
  return masked===email ? email[0]+'…'+domain : masked
}

// Only copy controlled categories out of the transport. A dropped socket may
// have carried a complete DATA command even when nodemailer reports CONN.
function category(error, checking) {
  const {code,originalCode,command,responseCode,timeoutType} = error ?? {}
  if (code === 'EAUTH') return 'auth'
  if (code === 'EDNS') return 'dns'
  if (/CERT|TLS|SSL|ISSUER/.test(code) || /CERT|TLS|SSL|ISSUER/.test(originalCode)) return 'tls'
  if (!checking && (code === 'EENVELOPE' || responseCode >= 400 && ['MAIL FROM','RCPT TO','DATA'].includes(command))) return 'rejected'
  if (!checking && (command === 'DATA' || timeoutType === 'SOCKET_TIMEOUT')) return 'unknown'
  if (code === 'ETIMEDOUT') return 'timeout'
  if (checking || ['ECONNREFUSED','EHOSTUNREACH','ENETUNREACH'].includes(originalCode ?? code) ||
      ['EHLO','HELO','MAIL FROM','RCPT TO'].includes(command) || code === 'ESOCKET' && !command) return 'connect'
  return 'unknown'
}

function explanation(reason,auto,fresh) {
  switch (reason) {
    case 'auth': return 'SMTP 认证失败，请检查发信账号和授权码'
    case 'timeout': return 'SMTP 连接超时，请检查地址、端口和服务器出站网络'
    case 'dns': return auto
      ? 'SMTP 自动解析失败，'+(fresh ? '本次已忽略备用地址。' : '暂无可用备用地址。')+'请检查服务器到公共 DNS 的 HTTPS 连接'
      : 'SMTP 域名解析失败，请检查 SMTP_HOST 和 DNS'
    case 'tls': return 'SMTP 加密连接失败，请检查端口、TLS 模式和证书'
    default: return 'SMTP 检查失败，请检查发信配置、证书和服务器网络'
  }
}

const backupReasons = new Map(Object.entries({
  memory:'内存数据库', unsupported:'运行环境不支持', path:'目录异常', space:'空间不足',
  timeout:'操作超时', integrity:'完整性异常', foreign_key:'外键异常', schema:'表结构异常',
  io:'存储读写失败', interrupted:'任务中断', forbidden:'授权失效', missing:'文件缺失',
  replaced:'文件不匹配', cleanup:'清理失败', unavailable:'服务不可用'
}))

export function accountConfig(env = process.env, {fresh = false, resolver = createMailResolver, open} = {}) {
  if (env.SMTP_ENABLED !== 'true') return
  for (const field of ['GAME_ORIGIN','MAHJONG_DATA_DIR','SMTP_HOST','SMTP_USER','SMTP_PASSWORD','SMTP_FROM']) {
    if (typeof env[field] !== 'string' || !env[field].trim() || /[\x00-\x1f\x7f]/.test(env[field])) invalid(field)
  }
  const origin = site(env.GAME_ORIGIN, env.NODE_ENV === 'production')
  const from = env.SMTP_FROM
  if (!mailbox(from)) invalid('SMTP_FROM')
  if (!/^[a-z0-9.-]+$/i.test(env.SMTP_HOST)) invalid('SMTP_HOST')
  const ssl = env.SMTP_SSL ?? 'true'
  if (!['true','false'].includes(ssl)) invalid('SMTP_SSL')
  const port = env.SMTP_PORT ?? (ssl === 'true' ? '465' : '587')
  if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) invalid('SMTP_PORT')
  const address = env.SMTP_CONNECT_IP ?? ''
  const auto = address === 'auto'
  if (fresh && !auto) throw new MailError('--fresh 巡检需要 SMTP_CONNECT_IP=auto')
  const dir = resolve(env.MAHJONG_DATA_DIR)
  if (address !== '' && (env.SMTP_HOST.toLowerCase() !== MAIL_HOST || ssl !== 'true' || Number(port) !== 465 ||
      typeof address !== 'string' || (!auto && (!isIP(address) || address.includes('%'))))) invalid('SMTP_CONNECT_IP')
  const history = address && !fresh ? addressHistory(dir) : undefined
  const lookup = auto && !fresh ? resolver() : undefined
  const options = {
    host:auto ? MAIL_HOST : address || env.SMTP_HOST,
    port:Number(port), secure:ssl === 'true', requireTLS:ssl === 'false',
    tls:address ? {...directTls} : {rejectUnauthorized:true, minVersion:'TLSv1.2'},
    auth:{user:env.SMTP_USER, pass:env.SMTP_PASSWORD}, forceAuth:true,
    connectionTimeout:10000, greetingTimeout:7000, socketTimeout:15000,
    disableFileAccess:true, disableUrlAccess:true
  }
  const mode = auto ? 'auto' : address ? 'fixed' : 'system'
  const config = Object.freeze({host:env.SMTP_HOST,port:options.port,tls:options.secure?'TLS':'STARTTLS',
    from:maskedAddress(from),mode})

  function connection(cold) {
    const attempt = {source:auto ? null : mode}
    const getSocket = auto && autoSocket(cold ? undefined : history, {
      lookup:cold ? resolver() : lookup, open, selected:value=>{attempt.source=value}
    })
    attempt.transport = nodemailer.createTransport({...options, ...(auto && {getSocket})})
    return attempt
  }
  // Construct the first transport eagerly, as before. No socket is opened
  // until verify/sendMail. Never reuse a selection callback across requests.
  let first = connection(fresh)
  async function run(cold,message) {
    const attempt = cold === fresh && first ? first : connection(cold)
    if (attempt === first) first = undefined
    try {
      if (!message) {
        if (!await attempt.transport.verify()) throw new Error()
        if (address && !auto) history.remember(address)
      } else {
        const result = await attempt.transport.sendMail(message)
        if (result.rejected?.length) throw Object.assign(new Error(),{code:'EENVELOPE'})
        const accepted = result.accepted?.[0]
        const requested = message.to.address
        // SMTP domains are case insensitive. Preserve the local part exactly.
        if (result.accepted?.length !== 1 || typeof accepted !== 'string' ||
            accepted.split('@')[0] !== requested.split('@')[0] || accepted.toLowerCase() !== requested.toLowerCase()) throw new Error()
      }
      return {source:attempt.source}
    } catch (error) {
      const reason = category(error,!message)
      throw Object.assign(new MailError(message ? '邮件发送失败' : explanation(reason,auto,cold)),{reason,source:attempt.source})
    } finally {
      try { attempt.transport.close?.() } catch { /* Do not undo a successful delivery. */ }
    }
  }

  async function check(kind) {
    if (!['normal','fresh'].includes(kind)) throw new MailError('巡检模式无效')
    if (kind === 'fresh' && !auto) throw new MailError('--fresh 巡检需要 SMTP_CONNECT_IP=auto')
    return run(fresh || kind === 'fresh')
  }
  async function verifyMail() {
    const result = await check(fresh ? 'fresh' : 'normal')
    if (auto) return result.source
  }

  async function send(email,subject,text) {
    if (!mailbox(email)) throw new MailError('收件地址无效')
    // SMTP_TO is intentionally ignored. No public API accepts custom content.
    return run(fresh,{from:{name:'川湘麻将',address:from},to:{address:email},envelope:{from,to:[email]},subject,text})
  }
  async function test(email) {
    return send(email,'川湘麻将 · 邮件测试','这是一封川湘麻将后台发出的测试邮件。收到后请告知发起测试的管理员，无需回复此邮件。')
  }
  async function alert(email,{jobId,at,reason}) {
    if (!/^[a-z0-9_-]{1,64}$/i.test(jobId) || !Number.isSafeInteger(at)) throw new MailError('备份提醒参数无效')
    const time = new Date(at+8*3600000).toISOString().slice(0,19).replace('T',' ')
    const problem = backupReasons.get(reason) ?? '备份未完成'
    return send(email,'川湘麻将 · 数据库备份失败',
      `北京时间 ${time}\n任务编号 ${jobId}\n失败原因 ${problem}\n\n请在后台数据库管理页核对最近可用备份，检查存储空间与服务状态，排除故障后重新备份。`)
  }

  async function sendCode({email, code, purpose}) {
    if (!mailbox(email) || typeof code !== 'string' || !/^\d{6}$/.test(code) ||
        !['register','reset'].includes(purpose)) throw new Error('验证码邮件参数无效')
    const action = purpose === 'register' ? '注册账号' : '重置密码'
    try {
      return await send(email,'川湘麻将 · '+action+'验证码',
        `你正在川湘麻将${action}。\n\n验证码  ${code}\n\n请在 10 分钟内使用，仅限本次${action}。请勿转发验证码。如非本人操作，可忽略这封邮件。`)
    } catch (error) {
      throw Object.assign(new Error('验证码邮件发送失败'),{reason:error.reason,source:error.source})
    }
  }

  return {dbPath:resolve(dir,'mahjong.sqlite'),origin,sendCode,verifyMail,mail:{config,check,test,alert}}
}
