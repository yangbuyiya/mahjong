// Offline only. Never invoke an application initializer on a recovery input.
import {
  chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, readdirSync, realpathSync, renameSync, writeSync
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { jobAudit } from './job-audit.js'
import { random, transaction } from './store.js'
import { interruptConfirmation } from './service-mode.js'
import { modeReader } from './service-mode-store.js'
import { verifyRuntime } from './runtime-store.js'

const name='mahjong.sqlite'
const core=['accounts','account_sessions','friend_pairs','game_rooms','game_seats','game_snapshots',
  'game_series','game_settlements','history','admin_state','admin_roles','admin_sessions',
  'admin_setup','admin_player_bans','admin_audit','admin_operations']

function requireCopy(condition) {
  if (!condition) throw Error('恢复副本不符合隔离、结构或完整性要求')
}
function directory(input) {
  const dir=resolve(input)
  requireCopy(lstatSync(dir).isDirectory() && !relative(dir,realpathSync.native(dir)))
  return dir
}

// Open only plain, unlinked files from a stopped, read-only input. Never
// open the source through SQLite, which could create or checkpoint a WAL.
function copy(source,target) {
  const before=lstatSync(source,{bigint:true})
  requireCopy(before.isFile() && before.nlink===1n)
  const input=openSync(source,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current=fstatSync(input,{bigint:true})
    requireCopy(current.dev===before.dev && current.ino===before.ino)
    const output=openSync(target,'wx',0o600)
    try {
      const buf=Buffer.allocUnsafe(256*1024)
      let count
      while ((count=readSync(input,buf))) {
        let offset=0
        while (offset<count) offset+=writeSync(output,buf,offset,count-offset)
      }
      fsyncSync(output)
    } finally { closeSync(output) }
    const after=fstatSync(input,{bigint:true})
    requireCopy(before.size===after.size && before.mtimeNs===after.mtimeNs)
  } finally { closeSync(input) }
}

function validate(db) {
  requireCopy(db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check==='ok')
  requireCopy(!db.prepare('PRAGMA foreign_key_check').get())
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name))
  requireCopy(core.every(table=>tables.has(table)))
  verifyRuntime(db)
  const state=db.prepare('SELECT initialized FROM admin_state WHERE id=1').get()
  requireCopy(state && (!state.initialized || db.prepare("SELECT 1 FROM admin_roles WHERE role='super'").get()))
  return tables
}

function invalidate(db,tables,mode) {
  const at=Date.now()
  db.exec(`DELETE FROM account_sessions;
    DELETE FROM admin_sessions;
    DELETE FROM admin_setup;
    UPDATE admin_state SET generation=NULL,pid=NULL,identity=NULL;`)
  const save=db.prepare('UPDATE game_seats SET seats=? WHERE code=?')
  for (const {code,seats} of db.prepare('SELECT code,seats FROM game_seats').all()) {
    const players=JSON.parse(seats)
    requireCopy(Array.isArray(players) && players.length>0 && players.length<=4)
    for (const player of players) if (!player.bot) player.tokenHash=random()
    save.run(JSON.stringify(players),code)
  }

  // A pre-maintenance release can have no policy, jobs or mail tables.
  if (tables.has('admin_backup_policy')) {
    db.prepare(`UPDATE admin_backup_policy SET enabled=0,first_day=NULL,changed_at=?,version=version+1
      WHERE enabled<>0`).run(at)
  }
  if (tables.has('admin_db_jobs')) {
    // An online snapshot includes its own running backup. Cancelling it
    // prevents the game from interpreting a restored copy as a failed backup.
    const interrupted=db.prepare(`UPDATE admin_db_jobs SET status='cancelled',reason='interrupted',
      ended_at=?,file=NULL,stage=NULL WHERE status IN ('pending','running') RETURNING id,type,actor`).all(at)
    for (const row of interrupted) {
      jobAudit(db,at,{action:'db_'+row.type,jobId:row.id,actor:row.actor,
        phase:'completed',result:'failure',reason:'interrupted'})
    }
    db.exec(`UPDATE admin_db_jobs SET file='missing' WHERE type='backup' AND file IN ('available','unverified');
      INSERT OR IGNORE INTO admin_db_alerts(job_id,at,reason,registered)
        SELECT id,COALESCE(ended_at,created_at),COALESCE(reason,'interrupted'),1
        FROM admin_db_jobs WHERE type='backup' AND status IN ('failed','interrupted');
      UPDATE admin_db_alerts SET registered=1 WHERE registered=0;`)
  }
  if (mode?.phase==='preparing' && mode.jobId && !mode.outcome) {
    interruptConfirmation(db,mode,at)
  }
  if (tables.has('admin_mail_events')) {
    const unfinished=db.prepare(`SELECT id,purpose,actor,recipient,status FROM admin_mail_events
      WHERE status IN ('queued','running')`).all()
    const actions={test:'mail_test',check:'mail_check',alert:'backup_alert'}
    const finish=db.prepare('UPDATE admin_mail_events SET status=?,reason=? WHERE id=?')
    for (const row of unfinished) {
      const status=row.purpose==='check' || row.status==='queued' ? 'interrupted' : 'unknown'
      finish.run(status,status,row.id)
      if (actions[row.purpose]) jobAudit(db,at,{action:actions[row.purpose],jobId:row.id,
        phase:'completed',actor:row.actor,target:row.recipient,result:'failure',reason:status})
    }
    db.exec('UPDATE admin_mail_daily SET unknown=total-accepted-failed')
  }
}

export function prepareRestore(sourceFolder,restoreRoot) {
  const source=directory(sourceFolder), root=directory(restoreRoot)
  const path=relative(source,root)
  requireCopy(!readdirSync(root).length && (isAbsolute(path) || path.startsWith('..'+sep)))
  const entries=readdirSync(source,{withFileTypes:true})
  requireCopy(entries.every(entry=>!entry.isSymbolicLink()))
  const files=new Set(entries.map(entry=>entry.name))
  requireCopy(files.has(name) && !files.has(name+'-journal'))
  for (const suffix of ['','-wal','-shm']) {
    if (!files.has(name+suffix)) continue
    const stat=lstatSync(join(source,name+suffix))
    requireCopy(stat.isFile() && stat.nlink===1 && (suffix || stat.size>0))
  }
  const output=join(root,'account')
  mkdirSync(output,{mode:0o700})
  const temp=join(output,'.preparing.sqlite'), file=join(output,name)
  copy(join(source,name),temp)
  if (files.has(name+'-wal')) copy(join(source,name+'-wal'),temp+'-wal')
  // SHM is a transient index. Let SQLite rebuild it from the matching WAL.
  const db=new DatabaseSync(temp)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL')
    const tables=validate(db)
    const mode=tables.has('admin_service_mode') || tables.has('admin_service_cycles') ||
      tables.has('admin_service_attempts') || tables.has('admin_site_audit') ? modeReader(db)() : null
    transaction(db,()=>invalidate(db,tables,mode))
    requireCopy(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy===0)
    validate(db)
  } finally { db.close() }
  requireCopy(readdirSync(output).length===1)
  chmodSync(temp,0o600)
  renameSync(temp,file)
  return file
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    requireCopy(process.argv.length===3 && process.argv[2]==='--prepare-copy')
    prepareRestore('/source','/restore')
    console.log('隔离副本校验通过，已停用计划、清除会话并处理未完成任务。')
  } catch {
    console.error('隔离恢复失败。请核对只读来源、空白目标、存储权限和数据库版本，勿启动未通过校验的副本。')
    process.exitCode=1
  }
}
