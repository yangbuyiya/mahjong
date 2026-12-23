import metadata from '../../package.json' with { type: 'json' }
import { dateOf, dayOf, midnight, metricsStore } from './metrics-store.js'

const timezone = 'Asia/Shanghai'
const average = (sum,count) => count ? Math.round(sum/count) : null

export function connections(hub) {
  let count = 0
  if (hub) for (const ws of hub.clients) if (ws.readyState===1) count++
  return count
}

// Never call auth.valid() here. Its expiry path can revoke a player's session.
function livePlayers(rooms,findSession,time) {
  const uids = new Set()
  const online = new Set()
  const tables = new Set()
  let guests = 0, queued = 0
  for (const p of rooms.sessions.values()) {
    if (p.bot || p.ws?.readyState!==1) continue
    if (p.uid) {
      if (!p.ws.accountKey || findSession.get(p.ws.accountKey,time)?.uid!==p.uid) continue
      uids.add(p.uid)
    } else guests++
    online.add(p)
    if (p.room) tables.add(p.room)
  }
  for (const queue of rooms.queues) {
    for (const p of queue.waiting) if (online.has(p)) queued++
  }
  return {uids,guests,queued,activeRooms:tables.size}
}

function seriesFor(store,from,to) {
  const daily = new Map(store.daily(from,to).map(row=>[row.day,row]))
  const variants = {sichuan:0,changsha:0,hongzhong:0}
  const totals = new Map()
  let classifiedGames = 0, durationSamples = 0, duration = 0
  for (const row of store.games(from,to)) {
    const sum = totals.get(row.day) ?? {games:0,ms:0,samples:0}
    sum.games += row.games
    sum.samples += row.duration_samples
    sum.ms += row.duration_ms
    totals.set(row.day,sum)
    if (Object.hasOwn(variants,row.variant)) {
      variants[row.variant] += row.games
      classifiedGames += row.games
    }
    duration += row.duration_ms
    durationSamples += row.duration_samples
  }
  const series = []
  for (let day=from;day<=to;day++) {
    const row = daily.get(day)
    const sum = totals.get(day)
    series.push({
      date:dateOf(day),coverage:!row ? 'missing' : row.complete ? 'complete' : 'partial',
      registered:row?.registered ?? null,logins:row?.logins ?? null,
      active:row?.active ?? null,peak:row?.peak ?? null,
      games:row ? row.baseline + (sum?.games ?? 0) : null,
      avgDurationMs:average(sum?.ms,sum?.samples),
    })
  }
  return {series,variants,classifiedGames,durationSamples,avgDurationMs:average(duration,durationSamples)}
}

export function createMetrics({db,rooms,hub,now=Date.now}) {
  const start = now()
  const store = metricsStore(db,start)
  const session = db.prepare('SELECT uid FROM account_sessions WHERE key=? AND expires>?')
  let day, timer, peak = 0
  let incomplete = start!==midnight(dayOf(start)), missed = false

  // Only a successful hello can increase the peak. Disconnects and seat changes
  // are reflected in the live projection. Also count sessions spanning midnight.
  function collect(player) {
    const time = now(), current = dayOf(time)
    const first = day!==current
    const skipped = first && day!=null && current!==day+1
    try {
      const {uids,guests} = livePlayers(rooms,session,time)
      const count = uids.size+guests
      const joined = uids.has(player?.uid) ? [player.uid] : []
      // A guest reconnect below the existing peak needs no write transaction.
      if (first || missed || count>peak || joined.length) {
        store.sample(current,first || missed ? uids : joined,count,{
          first,finished:first && !incomplete && !skipped ? day : null,gap:missed || skipped,
        })
        peak = first ? count : Math.max(peak,count)
      }
      if (day!=null && first) incomplete = missed || skipped
      day = current
      missed = false
    } catch {
      if (!missed) console.error('在线统计采样失败，相关日期标为部分覆盖')
      incomplete = missed = true
    }
    if (first || missed || !timer) {
      clearTimeout(timer)
      const untilMidnight = midnight(current+1)-time
      timer = setTimeout(()=>{
        timer = null
        collect()
      },missed ? Math.min(untilMidnight,60000) : untilMidnight).unref()
    }
  }
  rooms.onMetricsJoin = collect
  rooms.store.onSettlement = store.settlement
  collect()

  function coverage(time) {
    const {startedAt,totalGames,gaps} = store.state()
    const today = dayOf(time)
    const todayBaseline = store.daily(today,today)[0]?.baseline ?? 0
    return {generatedAt:time,timezone,startedAt,totalGames,hasGaps:missed || !!gaps,todayBaseline}
  }
  return {
    accountActivity:store.accountActivity,
    online() {
      const {uids,guests}=livePlayers(rooms,session,now())
      return {onlineAccounts:uids.size,onlineGuests:guests}
    },
    overview() {
      const time = now(), today = dayOf(time)
      const {uids,guests,queued,activeRooms} = livePlayers(rooms,session,time)
      const summary = coverage(time)
      return {
        ...summary,version:metadata.version,service:rooms.failed ? 'unavailable' : 'ok',database:'ok',
        registered:store.registered(),onlineAccounts:uids.size,onlineGuests:guests,queued,activeRooms,
        gameConnections:connections(hub),voiceConnections:connections(rooms.voice?.hub),
        todayGames:store.games(today,today).reduce((sum,row)=>sum+row.games,summary.todayBaseline),
      }
    },
    trends(days) {
      if (days!==7 && days!==30) throw new RangeError('仅支持近 7 天或 30 天')
      const time = now(), to = dayOf(time), from = to-days+1
      return {...coverage(time),days,from:dateOf(from),to:dateOf(to),...seriesFor(store,from,to)}
    },
    close() {
      clearTimeout(timer)
      delete rooms.onMetricsJoin
      delete rooms.store.onSettlement
    },
  }
}
