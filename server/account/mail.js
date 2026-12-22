import { isIP } from 'node:net'
import { resolve } from 'node:path'
import nodemailer from 'nodemailer'
import { MAIL_HOST } from './mail-dns.js'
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
function mailbox(value) {
  if (typeof value !== 'string' || value.length > 254 || /[^!-~]/.test(value)) return false
  const parts = value.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  return local.length <= 64 && local.split('.').every(p => /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i.test(p)) &&
    domain.includes('.') && domain.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(p))
}

export function accountConfig(env = process.env, {fresh = false} = {}) {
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
  let source
  const transport = nodemailer.createTransport({
    host:auto ? MAIL_HOST : address || env.SMTP_HOST,
    port:Number(port), secure:ssl === 'true', requireTLS:ssl === 'false',
    tls:address ? {...directTls} : {rejectUnauthorized:true, minVersion:'TLSv1.2'},
    ...(auto && {getSocket:autoSocket(history,{selected:value=>{source=value}})}),
    auth:{user:env.SMTP_USER, pass:env.SMTP_PASSWORD},
    connectionTimeout:10000, greetingTimeout:7000, socketTimeout:15000,
    disableFileAccess:true, disableUrlAccess:true
  })

  // Only invoked by the operator's explicit check. No email or verification code.
  async function verifyMail() {
    try {
      if (!await transport.verify()) throw new Error()
      if (address && !auto) history.remember(address)
      if (auto) return source
    } catch (error) {
      switch (error?.code) {
        case 'EAUTH': throw new MailError('SMTP 认证失败，请检查发信账号和授权码')
        case 'ETIMEDOUT': throw new MailError('SMTP 连接超时，请检查地址、端口和服务器出站网络')
        case 'EDNS': throw new MailError(auto
          ? 'SMTP 自动解析失败，'+(fresh ? '本次已忽略备用地址。' : '暂无可用备用地址。')+'请检查服务器到公共 DNS 的 HTTPS 连接'
          : 'SMTP 域名解析失败，请检查 SMTP_HOST 和 DNS')
        case 'ETLS': throw new MailError('SMTP 加密连接失败，请检查端口、TLS 模式和证书')
        default: throw new MailError('SMTP 检查失败，请检查发信配置、证书和服务器网络')
      }
    }
  }

  async function sendCode({email, code, purpose}) {
    if (!mailbox(email) || typeof code !== 'string' || !/^\d{6}$/.test(code) ||
        !['register','reset'].includes(purpose)) throw new Error('验证码邮件参数无效')
    const action = purpose === 'register' ? '注册账号' : '重置密码'
    try {
      // SMTP_TO is intentionally ignored. Verification is private to this user.
      const result = await transport.sendMail({
        from:{name:'川湘麻将',address:from}, to:{address:email}, envelope:{from,to:[email]},
        subject:'川湘麻将 · '+action+'验证码',
        text:`你正在川湘麻将${action}。\n\n验证码  ${code}\n\n请在 10 分钟内使用，仅限本次${action}。请勿转发验证码。如非本人操作，可忽略这封邮件。`
      })
      if (result.accepted?.length !== 1) throw new Error()
    } catch {
      // SMTP errors can contain recipients and server responses.
      throw new Error('验证码邮件发送失败')
    }
  }

  return {dbPath:resolve(dir,'mahjong.sqlite'),origin,sendCode,verifyMail}
}
