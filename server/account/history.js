const pageSize = 10
const kinds = new Set(['private', 'practice', 'match'])

// Freeze the opening identities. Stand-ins and later changes to room.variant cannot rewrite a hand.
export function captureSeats(room) {
  if (!room.players.some(p => p.uid)) return null
  const seats = room.players.map(({uid,name,bot}) => ({uid,name,bot:!!bot}))
  const {mode,round} = room
  if (!room.series) return {seats,mode,round}
  const {number,index,length} = room.series.view(room.players,false)
  return {seats,mode,round,series:{number,index,length}}
}

function results(seats, game) {
  const {winners,transfers} = game.statement
  return seats.map(({name,bot},seat) => {
    const winner = winners.find(w => w.seat === seat)
    const kongs = transfers.filter(t => t.to === seat && ['gang','anGang','buGang'].includes(t.type))
    return {
      name, bot, score:game.players[seat].score, won:!!winner,
      hu:winner?.type ?? null, tile:winner?.tile ?? null, label:winner?.label ?? '',
      gang:new Set(kongs.map(t => t.seq)).size,
    }
  })
}

export function createHistory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS history (
    uid INTEGER NOT NULL REFERENCES accounts(uid), event TEXT NOT NULL,
    ended INTEGER NOT NULL, mode TEXT NOT NULL, seat INTEGER NOT NULL,
    score INTEGER NOT NULL, zimo INTEGER NOT NULL, detail TEXT NOT NULL,
    PRIMARY KEY (uid,event,seat)
  );
  CREATE INDEX IF NOT EXISTS history_user ON history(uid,ended DESC,event DESC);
  CREATE INDEX IF NOT EXISTS history_mode ON history(uid,mode,ended DESC,event DESC);`)
  const insert = db.prepare(`INSERT INTO history (uid,event,ended,mode,seat,score,zimo,detail)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(uid,event,seat) DO NOTHING`)
  const queries = [false,true].map(filtered => {
    const where = ' FROM history WHERE uid=?' + (filtered ? ' AND mode=?' : '')
    return {
      stats:db.prepare('SELECT COUNT(*) count, COUNT(CASE WHEN score>0 THEN 1 END) wins, ' +
        'COALESCE(SUM(score),0) score, COALESCE(SUM(zimo),0) zimo' + where),
      items:db.prepare('SELECT ended AS endedAt,mode,seat,detail'+where+
        ' ORDER BY ended DESC,event DESC,seat LIMIT ? OFFSET ?'),
    }
  })
  return {
    save(roster,game,event,endedAt) {
      if (!roster || game.phase !== 'over') return
      const {seats,round,mode,series} = roster
      const players = results(seats,game)
      const detail = JSON.stringify({round,variant:game.variant,players,reason:game.reason || '',series})
      // A savepoint works both standalone and inside the room transaction.
      db.exec('SAVEPOINT save_history')
      try {
        for (const [seat,{uid}] of seats.entries()) {
          if (uid) insert.run(uid,event,endedAt,mode,seat,players[seat].score,Number(players[seat].hu==='zimo'),detail)
        }
        db.exec('RELEASE save_history')
      } catch (err) {
        db.exec('ROLLBACK TO save_history; RELEASE save_history')
        throw err
      }
    },
    list(uid,mode='all',page=1) {
      if ((mode!=='all' && !kinds.has(mode)) || !Number.isSafeInteger(page) || page<1 || page>1e7) return null
      const args = mode==='all' ? [uid] : [uid,mode]
      const query = queries[args.length-1]
      const stats = query.stats.get(...args)
      const items = query.items.all(...args,pageSize,(page-1)*pageSize)
        .map(({detail,...row})=>({...row,...JSON.parse(detail)}))
      return {page,pageSize,stats,items}
    },
  }
}
