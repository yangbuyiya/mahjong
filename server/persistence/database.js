import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'

// Use one connection for the table, the series report and personal history.
// Creating the file privately also sets the default permissions of WAL files.
export function openDatabase(path) {
  const sqlite = process.getBuiltinModule('node:sqlite')
  if (!sqlite) throw new Error('持久化牌局需要 Node.js 22.13 或更高版本')
  if (path !== ':memory:') {
    mkdirSync(dirname(path), {recursive:true,mode:0o700})
    closeSync(openSync(path,'a',0o600))
  }
  const db = new sqlite.DatabaseSync(path)
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;')
    if (path !== ':memory:') {
      const {journal_mode} = db.prepare('PRAGMA journal_mode = WAL').get()
      if (journal_mode !== 'wal') throw new Error('牌局数据库无法启用 WAL')
      db.exec('PRAGMA synchronous = FULL')
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
