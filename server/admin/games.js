import { setImmediate as yieldToGame } from 'node:timers/promises'
import { fail } from './errors.js'
import { gameIndex, modes, variants, wins } from './games-index.js'

const pageSize=20, limit=5000, batchSize=64
const fields='id,ended,mode,variant,round,reason,anomaly'
const order='ORDER BY ended DESC,id DESC'
const dayMs=86400000, zone=8*3600000

function number(value,zero=false) {
  if (zero && value==='0') return 0
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) fail('invalid')
  return Number(value)
}

function date(input) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) fail('invalid')
  const stamp=Date.parse(input+'T00:00:00Z')
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10)!==input) fail('invalid')
  return stamp-zone
}

// The same source, time bounds and high-water mark drive list, detail and CSV.
export function gameFilter(query,snapshot) {
  const conditions=['id<=?'], args=[snapshot]
  if (query.has('uid')) {
    conditions.push('event IN (SELECT event FROM history WHERE uid=?)')
    args.push(number(query.get('uid')))
  }
  const from=query.has('from') ? date(query.get('from')) : null
  const to=query.has('to') ? date(query.get('to')) : null
  if (from!=null && to!=null && from>to) fail('invalid')
  if (from!=null) { conditions.push('ended>=?'); args.push(from) }
  if (to!=null) { conditions.push('ended<?'); args.push(to+dayMs) }
  for (const [key,values] of [['variant',variants],['mode',modes]]) {
    if (!query.has(key)) continue
    if (!Object.hasOwn(values,query.get(key))) fail('invalid')
    conditions.push(key+'=?')
    args.push(query.get(key))
  }
  return {where:'FROM admin_game_index WHERE '+conditions.join(' AND '),args,from,to}
}

function summary(row) {
  return {id:row.id,endedAt:row.ended,mode:row.mode,variant:row.variant,round:row.round,
    reason:row.reason,anomaly:!!row.anomaly}
}

function cell(value) {
  if (value==null) return ''
  if (Number.isSafeInteger(value)) return String(value)
  const text=String(value)
  const prefix=/^[\s\x00-\x1f]*[=+@-]/u.test(text) ? "'" : ''
  return '"' + prefix + text.replaceAll('"','""') + '"'
}
const heading=['结算时间（北京时间）','模式','玩法','局次',
  ...[1,2,3,4].flatMap(i=>['得分','胡牌','杠次数'].map(label=>'座位'+i+label))].join(',')

function csvLine(row,players) {
  const stamp=new Date(row.ended+zone).toISOString().slice(0,19).replace('T',' ')
  return [stamp,modes[row.mode],variants[row.variant],row.round,
    ...players.flatMap(p=>[p.score,p.won===false?'未胡':wins[p.hu],p.gang])].map(cell).join(',')
}

export function createGames({db,rooms}) {
  const index=gameIndex(db)
  const max=db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM admin_game_index')
  rooms.store.onGameHistory=index.settlement
  let closed=false
  function scope(query,initial=false) {
    const latest=max.get().id
    const snapshot=initial && !query.has('snapshot') ? latest : number(query.get('snapshot'),true)
    if (snapshot>latest) fail('game_conflict')
    return {...gameFilter(query,snapshot),snapshot}
  }
  function list({query}) {
    const page=number(query.get('page') ?? '1')
    if (page>1000000) fail('invalid')
    const {where,args,snapshot}=scope(query,page===1)
    const progress=index.progress()
    if (progress) return {items:[],total:0,page,pageSize,snapshot:0,progress}
    const {total}=db.prepare('SELECT COUNT(*) AS total '+where).get(...args)
    const items=db.prepare(`SELECT ${fields} ${where} ${order} LIMIT ? OFFSET ?`)
      .all(...args,pageSize,(page-1)*pageSize).map(summary)
    return {items,total,page,pageSize,snapshot,progress:null}
  }
  function detail({query}) {
    if (index.progress()) fail('game_progress')
    const {where,args}=scope(query)
    const row=db.prepare(`SELECT * ${where} AND id=?`).get(...args,number(query.get('id')))
    if (!row) fail('missing')
    return {game:{...summary(row),...index.result(row)}}
  }

  async function download({body,req,user,access,mutate}) {
    if (user.role!=='super') fail('forbidden')
    if (index.progress()) fail('game_progress')
    const query=new URLSearchParams()
    for (const key of ['uid','from','to','variant','mode','snapshot']) {
      if (body[key]!=='') query.set(key,body[key])
    }
    const {where,args,from,to}=scope(query)
    const count=number(body.total,true)
    if (from==null || to==null || to-from>=31*dayMs || !count || count>limit) fail('export_limit')
    const ids=db.prepare(`SELECT id ${where} ${order} LIMIT ?`).all(...args,limit+1)
    if (ids.length>limit) fail('export_limit')
    if (ids.length!==count) fail('game_conflict')
    const read=db.prepare('SELECT event,ended,mode,variant,round FROM admin_game_index WHERE id=?')
    const lines=[heading]
    // No response bytes are sent until every batch and the final audit succeed.
    for (let i=0;i<ids.length;i+=batchSize) {
      await yieldToGame()
      if (closed || req.socket?.destroyed) fail('unavailable')
      const current=access.identify(req)
      if (current.role!=='super' || current.uid!==user.uid) fail('forbidden')
      for (const {id} of ids.slice(i,i+batchSize)) {
        const row=read.get(id)
        if (!row) fail('game_conflict')
        lines.push(csvLine(row,index.result(row).players))
      }
    }
    const csv='\uFEFF'+lines.join('\r\n')+'\r\n'
    const filename='mahjong-'+body.from+'-'+body.to+'.csv'
    return mutate({count,from:body.from,to:body.to},()=>({result:{csv,filename}}))
  }
  return {
    list,detail,export:download,
    close() {
      if (closed) return
      closed=true
      if (rooms.store.onGameHistory===index.settlement) delete rooms.store.onGameHistory
      index.close()
    },
  }
}
