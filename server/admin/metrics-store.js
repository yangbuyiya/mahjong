import { transaction } from './store.js'

// All recorded instants are Unix milliseconds. A day number uses Beijing midnight
// regardless of the Docker host's timezone.
export const dayMs = 86400000
const offset = 8 * 3600000
export const dayOf = time => Math.floor((time + offset) / dayMs)
export const midnight = day => day * dayMs - offset
export const dateOf = day => new Date(day * dayMs).toISOString().slice(0,10)

// Do not add columns to game_settlements. The previous release inserts exactly
// two values and must be able to run against an upgraded database.
function install(db, time) {
  const day = dayOf(time)
  transaction(db,()=>{
    db.exec(`
      CREATE TABLE IF NOT EXISTS ops_state (
        id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL,
        total_games INTEGER NOT NULL DEFAULT 0, gaps INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ops_days (
        day INTEGER PRIMARY KEY, complete INTEGER NOT NULL DEFAULT 0,
        baseline INTEGER NOT NULL DEFAULT 0, registered INTEGER NOT NULL DEFAULT 0,
        logins INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 0,
        peak INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ops_account_activity (
        uid INTEGER PRIMARY KEY REFERENCES accounts(uid),
        registered_at INTEGER, last_login_at INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ops_daily_accounts (
        day INTEGER NOT NULL, uid INTEGER NOT NULL REFERENCES accounts(uid),
        logged_in INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(day,uid)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ops_daily_games (
        day INTEGER NOT NULL, variant TEXT NOT NULL,
        games INTEGER NOT NULL, duration_samples INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL, PRIMARY KEY(day,variant)
      ) STRICT;
    `)
    const first = db.prepare('INSERT OR IGNORE INTO ops_state(id,started_at) VALUES(1,?)').run(time)
    if (first.changes) {
      // Only this local day's existing markers can seed a known count.
      db.prepare(`INSERT INTO ops_days(day,baseline)
        SELECT ?, COUNT(*) FROM game_settlements WHERE ended>=? AND ended<=?`)
        .run(day,midnight(day),time)
    } else {
      // The previous process may have been a release without collection.
      db.exec('UPDATE ops_state SET gaps=1 WHERE id=1')
      db.prepare('INSERT OR IGNORE INTO ops_days(day) VALUES(?)').run(day)
    }
  })
}

export function metricsStore(db,time) {
  install(db,time)
  const openDay = db.prepare('INSERT OR IGNORE INTO ops_days(day) VALUES(?)')
  const complete = db.prepare('UPDATE ops_days SET complete=1 WHERE day=?')
  const prune = db.prepare('DELETE FROM ops_daily_accounts WHERE day < ?')
  const peak = db.prepare('UPDATE ops_days SET peak=? WHERE day=? AND peak<?')
  const registration = db.prepare(`INSERT INTO ops_account_activity(uid,registered_at) VALUES(?,?)
    ON CONFLICT(uid) DO UPDATE SET registered_at=excluded.registered_at WHERE registered_at IS NULL`)
  const login = db.prepare(`INSERT INTO ops_account_activity(uid,last_login_at) VALUES(?,?)
    ON CONFLICT(uid) DO UPDATE SET last_login_at=excluded.last_login_at`)
  const newAccount = db.prepare('UPDATE ops_days SET registered=registered+1 WHERE day=?')
  function unique(flag,counter) {
    const mark = db.prepare(`INSERT INTO ops_daily_accounts(day,uid,${flag}) VALUES(?,?,1)
      ON CONFLICT(day,uid) DO UPDATE SET ${flag}=1 WHERE ${flag}=0`)
    const increase = db.prepare(`UPDATE ops_days SET ${counter}=${counter}+1 WHERE day=?`)
    return (day,uid) => {
      if (mark.run(day,uid).changes) increase.run(day)
    }
  }
  const loggedIn = unique('logged_in','logins')
  const active = unique('active','active')
  const game = db.prepare(`INSERT INTO ops_daily_games(day,variant,games,duration_samples,duration_ms)
    VALUES(?,?,1,?,?) ON CONFLICT(day,variant) DO UPDATE SET
    games=games+1, duration_samples=duration_samples+excluded.duration_samples,
    duration_ms=duration_ms+excluded.duration_ms`)
  const total = db.prepare('UPDATE ops_state SET total_games=total_games+1 WHERE id=1')
  const state = db.prepare(`SELECT started_at AS startedAt,total_games AS totalGames,gaps FROM ops_state WHERE id=1`)
  const daily = db.prepare('SELECT * FROM ops_days WHERE day BETWEEN ? AND ?')
  const games = db.prepare('SELECT * FROM ops_daily_games WHERE day BETWEEN ? AND ?')
  const registered = db.prepare('SELECT COUNT(*) AS count FROM accounts')

  return {
    // Called before COMMIT in the credential rotation transaction.
    accountActivity(action,uid,at) {
      if (action!=='register' && action!=='login') return
      const day = dayOf(at)
      openDay.run(day)
      if (action==='register') {
        if (registration.run(uid,at).changes) newAccount.run(day)
      } else {
        login.run(uid,at)
        loggedIn(day,uid)
      }
    },
    // Called in the same transaction as the first game_settlements insert.
    settlement(variant,at,playedMs) {
      const day = dayOf(at)
      openDay.run(day)
      game.run(day,variant,Number(playedMs!=null),playedMs ?? 0)
      total.run()
    },
    sample(day,uids,count,{first,finished,gap}) {
      transaction(db,()=>{
        if (first) {
          openDay.run(day)
          prune.run(day-1)
        }
        if (finished!=null) complete.run(finished)
        if (gap) db.exec('UPDATE ops_state SET gaps=1 WHERE id=1')
        for (const uid of uids) active(day,uid)
        peak.run(count,day,count)
      })
    },
    registered:()=>registered.get().count,
    state:()=>state.get(),
    daily:(from,to)=>daily.all(from,to),
    games:(from,to)=>games.all(from,to),
  }
}
