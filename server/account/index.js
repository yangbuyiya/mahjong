import { openDatabase } from '../persistence/database.js'
import { createAuth } from './auth.js'
import { createHistory } from './history.js'

function json(res, status, value) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value))
}

export function openAccounts(options, onRevoke) {
  const {dbPath,origin,sendCode,now} = options
  const db = openDatabase(dbPath)
  const auth = createAuth({db,sendCode,origin,onRevoke,now,onLogin:options.onLogin,onActivity:options.onActivity})
  const history = createHistory(db)
  return {
    db,auth,history,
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
