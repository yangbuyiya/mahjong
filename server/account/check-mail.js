// Run manually inside the game container. Does not open SQLite or send mail.
import { accountConfig, MailError } from './mail.js'

try {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--fresh')) {
    throw new MailError('用法 node server/account/check-mail.js [--fresh]')
  }
  const fresh = args[0] === '--fresh'
  const config = accountConfig(process.env,{fresh})
  if (!config) throw new MailError('当前使用游客模式，启用 SMTP_ENABLED=true 后可检查邮件服务')
  if (fresh) console.log('本次巡检仅使用实时解析，不读写备用地址。')
  const source = await config.verifyMail()
  if (source === 'doh') console.log('自动选址成功，使用加密 DNS 返回的地址。')
  if (source === 'fallback') console.log('实时解析未取得可用连接，已使用最近验证成功的备用地址。')
  console.log('SMTP 加密连接和认证通过，未发送邮件。')
} catch (error) {
  console.error(error instanceof MailError ? error.message : '无法检查邮件服务，请核对配置')
  process.exitCode = 1
}
