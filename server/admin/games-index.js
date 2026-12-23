import { transaction } from './store.js'

export const modes = {private:'好友房',match:'全球匹配',practice:'人机练习'}
export const variants = {sichuan:'四川麻将',changsha:'长沙麻将',hongzhong:'红中麻将'}
export const wins = {hu:'胡牌',zimo:'自摸',qiangganghu:'抢杠胡'}
const reasons = new Set(['胡牌结算','三家已胡','一炮多响','牌墙已空'])
const integer = Number.isSafeInteger
const positive = n => integer(n) && n>0
const nonnegative = n => integer(n) && n>=0
const bool = value => typeof value==='boolean'
const name = value => typeof value==='string' && value.length>0 && value.length<=48 &&
  !/[\p{Cc}\p{Cf}<>]/u.test(value)
const known = dict => value => typeof value==='string' && Object.hasOwn(dict,value)

// History rows repeat the same game JSON. Decode distinct payloads only, and
// never copy unchecked fields from a payload into a response or into the index.
function project(rows) {
  let anomaly = rows.length>4 || rows.some(r=>!nonnegative(r.seat) || r.seat>3)
  const seen = new Set(), details = []
  let representative, best = -1
  for (const row of rows) {
    if (seen.has(row.detail)) continue
    seen.add(row.detail)
    try {
      const detail = JSON.parse(row.detail)
      if (!detail || typeof detail!=='object' || Array.isArray(detail)) { anomaly=true; continue }
      if (!Array.isArray(detail.players) || detail.players.length!==4) anomaly=true
      const quality = [0,1,2,3].filter(i=>integer(detail.players?.[i]?.score)).length
      if (quality>best) { representative=row; best=quality }
      details.push(detail)
    } catch {
      anomaly=true
    }
  }
  function agreed(values,valid) {
    let chosen = null
    for (const value of values) {
      if (value==null) continue
      if (!valid(value)) { anomaly=true; continue }
      if (chosen!=null && chosen!==value) { anomaly=true; return null }
      chosen=value
    }
    return chosen
  }
  const endedAt=agreed(rows.map(r=>r.ended),v=>nonnegative(v) && v<253402271999999)
  const mode=agreed(rows.map(r=>r.mode),known(modes))
  const variant=agreed(details.map(d=>d.variant),known(variants))
  const round=agreed(details.map(d=>d.round),positive)
  const reason=agreed(details.map(d=>d.reason || null),v=>reasons.has(v))
  const players=[0,1,2,3].map(seat=>{
    const owners=rows.filter(r=>r.seat===seat)
    const values=key=>details.map(d=>d.players?.[seat]?.[key])
    const uid=agreed(owners.map(r=>r.uid),positive)
    const statuses=values('won')
    let won=agreed(statuses,bool)
    let hu=agreed(values('hu'),known(wins))
    if (statuses.includes(false) && hu) { anomaly=true; won=null; hu=null }
    return {
      uid,name:agreed(values('name'),name),bot:agreed(values('bot'),bool),
      score:agreed([...values('score'),...owners.map(r=>r.score)],integer),
      won,hu,gang:agreed(values('gang'),nonnegative),
    }
  })
  const series=mode==='private' && details.some(d=>d.series) ? {
    number:agreed(details.map(d=>d.series?.number),positive),
    index:agreed(details.map(d=>d.series?.index),positive),
    length:agreed(details.map(d=>d.series?.length),positive),
  } : null
  return {endedAt,mode,variant,round,reason,players,series,anomaly,representative}
}

// Snapshot member IDs, never seat numbers or nicknames, survive replacements.
function totals(room) {
  if (!room?.series) return null
  const group=room.series.snapshot()
  const last=group.history.at(-1)
  if (last?.round!==room.round || group.number!==room.roster.series?.number) return null
  return JSON.stringify(group.members.map(({id,name,bot,total,hu,zimo,gang})=>
    ({id,name,bot,total,hu,zimo,gang})))
}

function members(data) {
  if (!data) return null
  try {
    const list=JSON.parse(data)
    if (!Array.isArray(list) || list.length>64 || list.some(m=>!positive(m?.id))) return null
    return list.map(m=>({
      id:m.id,name:name(m.name)?m.name:null,bot:bool(m.bot)?m.bot:null,
      total:integer(m.total)?m.total:null,hu:nonnegative(m.hu)?m.hu:null,
      zimo:nonnegative(m.zimo)?m.zimo:null,gang:nonnegative(m.gang)?m.gang:null,
    }))
  } catch {
    return null
  }
}

export function gameIndex(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_game_index (
      id INTEGER PRIMARY KEY, event TEXT NOT NULL UNIQUE, ended INTEGER,
      mode TEXT, variant TEXT, round INTEGER, reason TEXT, uid INTEGER, seat INTEGER,
      anomaly INTEGER NOT NULL, members TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS history_event ON history(event,seat,uid);
    CREATE INDEX IF NOT EXISTS admin_game_time ON admin_game_index(ended DESC,id DESC);
    CREATE INDEX IF NOT EXISTS admin_game_mode ON admin_game_index(mode,ended DESC,id DESC);
    CREATE INDEX IF NOT EXISTS admin_game_variant ON admin_game_index(variant,ended DESC,id DESC);
    CREATE TABLE IF NOT EXISTS admin_game_progress (
      id INTEGER PRIMARY KEY CHECK(id=1), through INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO admin_game_progress VALUES(1,0);
  `)
  // A legacy SQLite integer outside JavaScript's safe range must not abort
  // conversion of every other game in the same batch.
  const history=db.prepare(`SELECT rowid,uid,seat,score,detail,ended,mode
    FROM history WHERE event=? ORDER BY seat,uid LIMIT 5`)
  history.setReadBigInts(true)
  function load(event) {
    const rows=history.all(event)
    for (const row of rows) for (const key of ['rowid','uid','seat','score','ended']) {
      if (typeof row[key]==='bigint') row[key]=Number(row[key])
    }
    return rows
  }
  const known=db.prepare('SELECT 1 FROM admin_game_index WHERE event=?')
  const insert=db.prepare(`INSERT INTO admin_game_index(event,ended,mode,variant,round,reason,uid,seat,anomaly,members)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event) DO NOTHING`)
  const tail=db.prepare('SELECT COALESCE(MAX(rowid),0) AS n FROM history')
  const advance=db.prepare('UPDATE admin_game_progress SET through=? WHERE id=1')
  const append=db.prepare('UPDATE admin_game_progress SET through=? WHERE id=1 AND through=?')
  const batch=db.prepare(`SELECT rowid,event FROM history
    WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 128`)
  let through=db.prepare('SELECT through FROM admin_game_progress WHERE id=1').get().through
  const target=tail.get().n
  let pending, retry, failed=false

  function record(event,room) {
    const rows=load(event)
    if (!rows.length) return
    const g=project(rows)
    const {uid,seat}=g.representative ?? {}
    insert.run(event,g.endedAt,g.mode,g.variant,g.round,g.reason,positive(uid)?uid:null,
      nonnegative(seat) && seat<4?seat:null,Number(g.anomaly),totals(room))
    // Advance only across a contiguous fresh append. If a backfill is still
    // running it owns the cursor, and a restart can skip already indexed events.
    if (room && through>=target) {
      const end=Math.max(...rows.map(r=>r.rowid))
      append.run(end,end-rows.length)
    }
  }
  function fill() {
    try {
      // The old version appends to history too. Persist the row high-water mark
      // in the same batch transaction; splitting a four-seat game is harmless.
      through=transaction(db,()=>{
        const rows=batch.all(through,target)
        for (const event of new Set(rows.map(row=>row.event))) if (!known.get(event)) record(event)
        const end=rows.at(-1)?.rowid ?? target
        advance.run(end)
        return end
      })
      failed=false
      if (through<target) pending=setImmediate(fill)
    } catch {
      if (!failed) console.error('战绩索引补录失败，将自动重试')
      failed=true
      retry=setTimeout(fill,10000).unref()
    }
  }
  if (through<target) {
    if (target-through<=128) fill()
    else pending=setImmediate(fill)
  }
  return {
    settlement(room) {
      if (room.roster?.seats.some(p=>p.uid) && room.game?.phase==='over') record(room.handId,room)
    },
    result(row) {
      const value=project(load(row.event))
      if (value.series) value.series.members=members(row.members)
      return {players:value.players,series:value.series}
    },
    progress() {
      if (failed) throw Error('战绩索引暂不可用')
      return through<target ? {processed:through,total:target} : null
    },
    close() { clearImmediate(pending); clearTimeout(retry) },
  }
}
