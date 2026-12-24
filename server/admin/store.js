import { createHash, randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { errors } from './errors.js'

export const jobActions = ['db_check','db_backup','db_schedule','db_cleanup',
  'mail_check','mail_test','mail_confirm','backup_alert']
export const actions = ['issue', 'verify', 'confirm', 'cancel', 'login', 'logout', 'change', 'access',
  'note','rename','disconnect','ban','unban','activate','notify','dissolve','export',...jobActions,
  'notice_save','notice_publish','notice_unschedule','notice_withdraw','notice_start','notice_expire',
  'mode_prepare','mode_update','mode_confirm','mode_cancel','mode_reopen','mode_enter','settings_save','voice_toggle']
export const results = ['success', 'failure', 'denied']
export const roles = ['super', 'admin', 'viewer']
export const reasons = ['appointment', 'transfer', 'departure', 'correction']
const codes = [...reasons, ...Object.keys(errors), 'ok', 'inappropriate', 'security', 'cheating', 'abuse',
  'disruption','appeal','settled','dissolved','recovered','stuck','violation','requested','other',
  'memory','unsupported','path','space','timeout','integrity','foreign_key','schema','io','interrupted',
  'replaced','cleanup','unknown','dns','tls','auth','connect','connection','rejected','smtp','revoked']

export const digest = value => createHash('sha256').update(value).digest('hex')
export const random = (size = 32) => randomBytes(size).toString('hex')

export function transaction(db, write) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

// Do not let a copied database inherit a live instance's setup eligibility.
export function fileIdentity(path) {
  const {dev, ino} = statSync(path, {bigint: true})
  return String(dev) + ':' + String(ino)
}

export function initialize(db, enabled) {
  if (!enabled && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='admin_state'").get()) return
  const generation = random()
  const file = db.prepare('PRAGMA database_list').get().file
  const identity = file ? fileIdentity(file) : ''
  transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS admin_state (
        id INTEGER PRIMARY KEY CHECK(id=1), initialized INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 0, generation TEXT, pid INTEGER, identity TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS admin_setup (
        id INTEGER PRIMARY KEY CHECK(id=1), kind TEXT NOT NULL CHECK(kind IN ('code','pending')),
        key TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        uid INTEGER, revision INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS admin_roles (
        uid INTEGER PRIMARY KEY REFERENCES accounts(uid),
        role TEXT NOT NULL CHECK(role IN ('super','admin','viewer')), version INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS admin_sessions (
        key TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES accounts(uid),
        revision INTEGER NOT NULL, version INTEGER NOT NULL,
        issued INTEGER NOT NULL, active INTEGER NOT NULL, expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS admin_sessions_user ON admin_sessions(uid);
      CREATE INDEX IF NOT EXISTS admin_sessions_expiry ON admin_sessions(expires);
      CREATE TABLE IF NOT EXISTS admin_audit (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actorType TEXT NOT NULL,
        actor INTEGER, target INTEGER, action TEXT NOT NULL, result TEXT NOT NULL,
        reason TEXT NOT NULL, before TEXT, after TEXT, count INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS admin_audit_time ON admin_audit(at,id);
      CREATE INDEX IF NOT EXISTS admin_audit_actor ON admin_audit(actor,at,id);
      CREATE INDEX IF NOT EXISTS admin_audit_target ON admin_audit(target,at,id);
      CREATE TABLE IF NOT EXISTS admin_site_audit (
        audit_id INTEGER PRIMARY KEY REFERENCES admin_audit(id),
        notice_id TEXT, edition INTEGER, cycle TEXT, job_id TEXT,
        from_phase TEXT, to_phase TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS site_audit_notice ON admin_site_audit(notice_id,edition);
      CREATE INDEX IF NOT EXISTS site_audit_cycle ON admin_site_audit(cycle);
      CREATE TABLE IF NOT EXISTS admin_operations (
        audit_id INTEGER PRIMARY KEY REFERENCES admin_audit(id),
        request_key TEXT UNIQUE, room_code TEXT, round INTEGER, duration INTEGER,
        rows INTEGER, from_date TEXT, to_date TEXT, delivered INTEGER
      ) STRICT;
      INSERT OR IGNORE INTO admin_state(id) VALUES(1);
      DELETE FROM admin_sessions;
      DELETE FROM admin_setup;
    `)
    db.prepare('UPDATE admin_state SET generation=?,pid=?,identity=? WHERE id=1')
      .run(generation, enabled ? process.pid : null, identity)
  })
  return generation
}

export function audit(db, at, {action, actor = null, target = null, result = 'success',
  reason = 'ok', before = null, after = null, count = 1, system = false}) {
  if (!actions.includes(action) || !results.includes(result) || !codes.includes(reason) ||
      ![before, after].every(role => role === null || roles.includes(role)) ||
      ![actor, target].every(uid => uid === null || (Number.isSafeInteger(uid) && uid > 0))) {
    throw Error('无效的审计字段')
  }
  const actorType = system || ['issue','activate'].includes(action) ? 'system' : actor === null ? 'anonymous' : 'account'
  return db.prepare(`INSERT INTO admin_audit(at,actorType,actor,target,action,result,reason,before,after,count)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(at, actorType, actor, target, action, result, reason, before, after, count)
    .lastInsertRowid
}

export function auditActivation(db, at, {target,reason,duration}) {
  const id = audit(db,at,{action:'activate',target,reason})
  db.prepare('INSERT INTO admin_operations(audit_id,duration) VALUES(?,?)').run(id,duration)
}

export function failedAudit(db, at, event) {
  try {
    audit(db, at, event)
  } catch {
    console.error('后台审计记录写入失败')
  }
}

export function publicUser({uid, name, email, role}) {
  const [local, domain] = email.split('@')
  return {uid, name, email: local[0] + '***@' + domain, role}
}
