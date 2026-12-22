import { mkdirSync, openSync, closeSync } from 'node:fs'
import { dirname } from 'node:path'
import { createAuth } from './auth.js'
import { createHistory } from './history.js'

function json(res, status, value) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value))
}

export function openAccounts(options, onRevoke) {
  const {dbPath,origin,sendCode,now} = options
  // The guest-only server can still run on early Node 22 builds.
  const sqlite = process.getBuiltinModule('node:sqlite')
  if (!sqlite) throw new Error('启用账号需要 Node.js 22.13 或更高版本')
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), {recursive:true,mode:0o700})
    closeSync(openSync(dbPath,'a',0o600))
  }
  const db = new sqlite.DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;')
  const auth = createAuth({db,sendCode,origin,onRevoke,now})
  const history = createHistory(db)
  return {
    auth,history,
    async handle(req,res) {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      try {
        const url = new URL(req.url,'http://localhost')
        if (url.pathname !== '/api/account/history') return await auth.handle(req,res)
        if (req.method!=='GET') return json(res,405,{error:'请求方法无效'})
        const session = auth.session(req)
        if (!session) return json(res,401,{error:'请先登录'})
        const query = url.searchParams
        if ([...query.keys()].some(k=>!['mode','page'].includes(k))) return json(res,400,{error:'查询条件无效'})
        const data = history.list(session.user.uid, query.get('mode') ?? 'all', Number(query.get('page') ?? 1))
        if (!data) return json(res,400,{error:'查询条件无效'})
        return json(res,200,data)
      } catch {
        if (!res.headersSent && !res.destroyed) json(res,500,{error:'账号服务暂时不可用'})
      }
    },
    close() {
      auth.close?.()
      db.close()
    },
  }
}
