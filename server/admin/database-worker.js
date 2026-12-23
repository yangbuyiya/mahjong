import { parentPort, workerData } from 'node:worker_threads'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import {
  accessSync, closeSync, constants, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readSync, readdirSync, realpathSync, rmdirSync, statfsSync, unlinkSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { verifyRuntime } from './runtime-store.js'

const sqlite=process.getBuiltinModule('node:sqlite')
const {file,identity,kind,row,allowBackup,reserve}=workerData
const base=dirname(file), folder=join(base,'backups')
const tables=['accounts','account_sessions','friend_pairs','game_rooms','game_seats','game_snapshots',
  'game_series','game_settlements','history','admin_roles','admin_player_bans','admin_audit','admin_db_jobs']
const identityOf=s=>s.dev+':'+s.ino
const owned=s=>!process.getuid || s.uid===BigInt(process.getuid())
const privateMode=s=>!process.getuid || !(s.mode & 0o077n)
const regular=s=>s?.isFile() && owned(s) && s.nlink===1n
const size=s=>Number(s.size)
const stat=path=>lstatSync(path,{bigint:true,throwIfNoEntry:false})
const space=()=>{
  const s=statfsSync(base,{bigint:true})
  return Number(s.bavail*s.bsize)
}
function reject(reason) {
  throw Object.assign(new Error(),{reason})
}
function category(e) {
  if (e.reason) return e.reason
  const code=e.errcode & 255
  if (['ENOSPC','EDQUOT'].includes(e.code) || code===13) return 'space'
  if (['EACCES','EPERM','EEXIST','EROFS','ENOENT','ENOTDIR','ELOOP'].includes(e.code)) return 'path'
  if (code===5 || code===6) return 'timeout'
  if (code===11 || code===26) return 'integrity'
  return 'io'
}
async function checkpoint(phase,data) {
  parentPort.postMessage({phase,data})
  const [ok]=await once(parentPort,'message')
  if (!ok) reject('unavailable')
}
function directory(path,restricted=true) {
  const s=stat(path)
  if (!s?.isDirectory() || !owned(s) || (restricted && !privateMode(s)) ||
      relative(resolve(path),realpathSync.native(path))) reject('path')
  return s
}
function writable(path) {
  const dir=directory(path,path!==base)
  if (process.getuid && !(dir.mode & 0o200n)) reject('path')
  accessSync(path,constants.W_OK)
}
function source() {
  if (!file) reject('memory')
  directory(base,false)
  const s=stat(file)
  if (!regular(s) || identityOf(s)!==identity) reject('path')
  for (const suffix of ['-wal','-shm','-journal']) {
    const side=stat(file+suffix)
    if (side && !regular(side)) reject('path')
  }
  return s
}
function target(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) reject('path')
  return join(folder,id+'.sqlite')
}
function isolated(path) {
  for (const suffix of ['-wal','-shm','-journal']) if (stat(path+suffix)) reject('path')
}
function readOnly(path) {
  const db=new sqlite.DatabaseSync(path,{readOnly:true})
  try {
    db.exec('PRAGMA busy_timeout=1200; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    return db
  } catch (err) {
    db.close()
    throw err
  }
}
function validate(db,id) {
  db.exec('BEGIN')
  try {
    const missing=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    if (!tables.every(table=>missing.get(table))) reject('schema')
    try { verifyRuntime(db) } catch { reject('schema') }
    // A published file must belong to this very task, even if other valid
    // SQLite files exist in the directory. No application initializer runs.
    if (id && !db.prepare("SELECT 1 FROM admin_db_jobs WHERE id=? AND type='backup' AND status='running'").get(id)) reject('replaced')
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check!=='ok') reject('integrity')
    if (db.prepare('PRAGMA foreign_key_check').get()) reject('foreign_key')
  } finally { db.exec('ROLLBACK') }
}
function check(path,id) {
  if (id) isolated(path)
  const db=readOnly(path)
  try { validate(db,id) } finally { db.close() }
}
function digest(path) {
  const hash=createHash('sha256'), buffer=Buffer.allocUnsafe(256*1024)
  const fd=openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    for (;;) {
      const n=readSync(fd,buffer)
      if (!n) return hash.digest('hex')
      hash.update(buffer.subarray(0,n))
    }
  } finally { closeSync(fd) }
}
function verify(item,full=true) {
  if (!stat(folder)) reject('missing')
  directory(folder)
  const path=target(item.id), s=stat(path)
  if (!s) reject('missing')
  if (!regular(s) || !privateMode(s) || identityOf(s)!==item.identity || size(s)!==item.bytes ||
      String(s.mtimeNs)!==item.modified || digest(path)!==item.fingerprint) reject('replaced')
  if (full) check(path,item.id)
  return path
}
function sample() {
  const data={mainBytes:null,walBytes:null,backupBytes:null,freeBytes:null,tables:[],
    checkError:null,backupError:null,changes:[]}
  try {
    data.mainBytes=size(source())
    data.walBytes=Number(stat(file+'-wal')?.size ?? 0n)
    const db=readOnly(file)
    try {
      db.exec('BEGIN')
      const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      data.tables=tables.map(name=>({name,count:exists.get(name)
        ? db.prepare('SELECT COUNT(*) n FROM '+name).get().n : null}))
      if (data.tables.some(t=>t.count===null)) data.checkError='schema'
      const rows=db.prepare("SELECT id,identity,bytes,modified FROM admin_db_jobs WHERE file='available'").all()
      data.freeBytes=space()
      if (stat(folder)) {
        directory(folder)
        data.backupBytes=0
        for (const entry of readdirSync(folder)) {
          const s=stat(join(folder,entry))
          if (s?.isFile()) data.backupBytes+=size(s)
        }
        for (const item of rows) {
          const s=stat(target(item.id))
          if (!regular(s) || !privateMode(s) || size(s)!==item.bytes || identityOf(s)!==item.identity ||
              String(s.mtimeNs)!==item.modified)
            data.changes.push({id:item.id,file:s?'unverified':'missing'})
        }
        writable(folder)
      } else {
        data.backupBytes=0
        data.changes=rows.map(({id})=>({id,file:'missing'}))
        writable(base)
      }
      if (!allowBackup || !sqlite.backup) data.backupError='unsupported'
      else if (data.freeBytes<estimate(db)+reserve) data.backupError='space'
      else data.backupError=data.checkError
    } finally { db.close() }
  } catch (error) {
    data.backupError=category(error)
    if (!data.tables.length) data.checkError=data.backupError
  }
  return data
}
function estimate(db) {
  return db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size
}
function flush(path) {
  if (!process.getuid && path===folder) return
  const fd=openSync(path,path===folder?'r':'r+')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function discard(item) {
  if (!item.stage) return
  // Only release this job's private staging inode. Never recurse or remove a
  // similarly named directory, an unknown file, or a foreign hard link.
  const final=target(item.id), dir=join(folder,'.stage-'+item.id), tmp=join(dir,'snapshot')
  if (!stat(folder)) return
  directory(folder)
  if (!stat(dir)) return
  if (identityOf(directory(dir))!==item.stage) reject('path')
  const s=stat(tmp)
  if (s) {
    const published=stat(final)
    const pair=s.nlink===2n && published?.isFile() && identityOf(published)===item.identity
    if (!s.isFile() || !owned(s) || identityOf(s)!==item.identity || (!pair && s.nlink!==1n)) reject('path')
    unlinkSync(tmp)
  }
  for (const suffix of ['-wal','-shm','-journal']) {
    if (regular(stat(tmp+suffix))) unlinkSync(tmp+suffix)
  }
  if (!readdirSync(dir).length) rmdirSync(dir)
}
async function backup() {
  if (!allowBackup || !sqlite.backup) reject('unsupported')
  const final=target(row.id), dir=join(folder,'.stage-'+row.id), tmp=join(dir,'snapshot')
  if (!stat(folder)) {
    writable(base)
    mkdirSync(folder,{mode:0o700})
  }
  writable(folder)
  if (stat(final)) reject('path')
  isolated(final)
  const db=readOnly(file)
  const stage={id:row.id}
  try {
    try {
      if (space()<estimate(db)+reserve) reject('space')
      mkdirSync(dir,{mode:0o700})
      stage.stage=identityOf(directory(dir))
      closeSync(openSync(tmp,'wx',0o600))
      stage.identity=identityOf(stat(tmp))
      await checkpoint('stage',stage)
      directory(folder)
      if (identityOf(directory(dir))!==stage.stage || identityOf(stat(tmp))!==stage.identity) reject('path')
      // Pin a committed WAL view before copying the first batch. The game
      // keeps its own connection and may continue committing transactions.
      db.exec('BEGIN')
      db.prepare('SELECT count(*) FROM sqlite_master').get()
      await sqlite.backup(db,tmp,{rate:128,progress:()=>{
        if (space()<reserve) reject('space')
      }})
    } finally { db.close() }
    if (space()<reserve) reject('space')
    const copied=new sqlite.DatabaseSync(tmp)
    try {
      if (copied.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete') reject('io')
    } finally { copied.close() }
    check(tmp,row.id)
    flush(tmp)
    const s=stat(tmp)
    if (!regular(s) || !privateMode(s) || identityOf(s)!==stage.identity) reject('path')
    const info={fingerprint:digest(tmp),bytes:size(s),modified:String(s.mtimeNs)}
    await checkpoint('verified',info)
    source()
    directory(folder)
    if (identityOf(directory(dir))!==stage.stage || identityOf(stat(tmp))!==stage.identity) reject('path')
    isolated(final)
    // link() is atomic and fails on EEXIST. The private link is dropped
    // before the public file can be registered as available.
    linkSync(tmp,final)
    unlinkSync(tmp)
    flush(folder)
    verify({...stage,...info},false)
    return {reason:'ok',copy:{...stage,...info}}
  } finally { discard(stage) }
}
function recover() {
  discard(row)
  if (!row.fingerprint) reject('interrupted')
  verify(row)
  return {reason:'ok'}
}
async function cleanup() {
  const db=readOnly(file)
  try {
    const parent=db.prepare("SELECT * FROM admin_db_jobs WHERE id=? AND file='available'").get(row.parent)
    if (!parent) reject('cleanup')
    verify(parent,false)
    const policy=db.prepare('SELECT enabled,retention FROM admin_backup_policy WHERE id=1')
    const candidates=db.prepare(`SELECT * FROM admin_db_jobs WHERE day IS NOT NULL AND day<?
      AND file='available' AND type='backup' AND status='success' AND seq<?`)
      .all(row.day-policy.get().retention+1,parent.seq)
    let reason='ok'
    for (const old of candidates) {
      let state
      try {
        const path=verify(old,false)
        const {enabled,retention}=policy.get()
        if (!enabled) break
        if (old.day>=row.day-retention+1) continue
        const latest=stat(target(parent.id))
        if (!regular(latest) || identityOf(latest)!==parent.identity || String(latest.mtimeNs)!==parent.modified)
          reject('cleanup')
        unlinkSync(path)
        state='removed'
      } catch (error) {
        reason=category(error)
        if (reason==='missing') state='missing'
        else if (reason==='replaced') state='unverified'
        else break
      }
      await checkpoint('cleaned',{id:old.id,file:state})
    }
    return {reason}
  } finally { db.close() }
}
async function run() {
  if (kind==='sample') return sample()
  source()
  if (kind==='check') {
    check(file)
    source()
    return {reason:'ok'}
  }
  if (kind==='backup') return backup()
  if (kind==='recover') return recover()
  if (kind==='cleanup') return cleanup()
  reject('unavailable')
}
run().then(data=>parentPort.postMessage({data}),err=>parentPort.postMessage({data:{reason:category(err)}}))
