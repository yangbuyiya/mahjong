// Run manually inside the game container. Does not open SQLite or send mail.
import { accountConfig, MailError } from './mail.js'

try {
  const config = accountConfig()
  if (!config) throw new MailError('当前使用游客模式，启用 SMTP_ENABLED=true 后可检查邮件服务')
  await config.verifyMail()
  console.log('SMTP 加密连接和认证通过，未发送邮件。')
} catch (error) {
  console.error(error instanceof MailError ? error.message : '无法检查邮件服务，请核对配置')
  process.exitCode = 1
}
