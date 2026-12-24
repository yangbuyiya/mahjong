import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { audit, digest, failedAudit, fileIdentity, random, transaction } from './store.js'

// The CLI shares the running container's PID namespace and SQLite file.
// Opening the setup URL alone can never issue a code.
export function issueCode(db, now = Date.now()) {
  return transaction(db, () => {
    const state = db.prepare('SELECT * FROM admin_state WHERE id=1').get()
    if (state.initialized || db.prepare('SELECT 1 FROM admin_roles LIMIT 1').get()) {
      failedAudit(db, now, {action:'issue', result:'denied', reason:'closed'})
      return null
    }
    if (!state.pid || !state.generation) throw Error('未启用')
    process.kill(state.pid, 0)
    const code = random(16)
    db.prepare("REPLACE INTO admin_setup(id,kind,key,expires) VALUES(1,'code',?,?)")
      .run(digest(code), now + 600000)
    audit(db, now, {action:'issue'})
    return code
  })
}

function main() {
  const {SMTP_ENABLED, MAHJONG_DATA_DIR} = process.env
  if (SMTP_ENABLED !== 'true' || !MAHJONG_DATA_DIR || process.argv.length !== 2) {
    throw Error('无效环境')
  }
  const file = join(MAHJONG_DATA_DIR, 'mahjong.sqlite')
  if (!lstatSync(file).isFile()) throw Error('未找到数据库')
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=1500')
    const {identity} = db.prepare('SELECT identity FROM admin_state WHERE id=1').get()
    if (identity !== fileIdentity(file)) throw Error('数据库不匹配')
    const code = issueCode(db)
    if (code) console.log('初始化码 ' + code + '（10 分钟内有效，请勿分享）')
    else {
      console.error('后台已初始化，无法重新取码。')
      process.exitCode = 1
    }
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() } catch {
    console.error('无法取得初始化码，请确认在启用账号的运行中游戏容器内执行，并检查数据库。')
    process.exitCode = 1
  }
}
