import { createCleanup } from './cleanup.js'
import { snapshot, restoreRoom } from './snapshot.js'

// Each table holds at most one version per room. Keep the seat list in seat
// order as a unit so a waiting-room reshuffle cannot overwrite a neighbour.
export function createRoomStore(db,history) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_rooms (
      code TEXT PRIMARY KEY, info TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS game_seats (
      code TEXT PRIMARY KEY REFERENCES game_rooms(code) ON DELETE CASCADE, seats TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS game_series (
      code TEXT PRIMARY KEY REFERENCES game_rooms(code) ON DELETE CASCADE, series TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS game_snapshots (
      code TEXT PRIMARY KEY REFERENCES game_rooms(code) ON DELETE CASCADE, hand_id TEXT UNIQUE NOT NULL, hand TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS game_settlements (
      hand_id TEXT PRIMARY KEY, ended INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS game_settlement_age ON game_settlements(ended);
  `)
  const cleanup = createCleanup(db)
  const insert = (table,field) => db.prepare(`INSERT INTO ${table} (code,${field}) VALUES (?,?)
    ON CONFLICT(code) DO UPDATE SET ${field}=excluded.${field} WHERE ${field}<>excluded.${field}`)
  const putRoom = insert('game_rooms','info')
  const putSeats = insert('game_seats','seats')
  const putSeries = insert('game_series','series')
  const putHand = db.prepare(`INSERT INTO game_snapshots VALUES (?,?,?)
    ON CONFLICT(code) DO UPDATE SET hand_id=excluded.hand_id,hand=excluded.hand WHERE hand<>excluded.hand`)
  const clearHand = db.prepare('DELETE FROM game_snapshots WHERE code=?')
  const settle = db.prepare('INSERT INTO game_settlements VALUES (?,?) ON CONFLICT(hand_id) DO NOTHING')
  const all = db.prepare(`SELECT code,info,seats,series,hand FROM game_rooms
    LEFT JOIN game_seats USING(code) LEFT JOIN game_series USING(code) LEFT JOIN game_snapshots USING(code)`)

  return {
    remove:cleanup.remove,
    save(room,now=Date.now(),removeAfter=false) {
      const {code,game,handId,roster} = room
      const state = removeAfter ? null : snapshot(room,now)
      db.exec('BEGIN IMMEDIATE')
      try {
        if (game?.phase==='over' && settle.run(handId,now).changes) {
          if (roster && !history) throw new Error('已登录玩家缺少战绩存储')
          history?.save(roster,game,handId,now)
          cleanup.prune(now)
        }
        if (removeAfter) cleanup.remove(code)
        else {
          putRoom.run(code,state.info)
          putSeats.run(code,state.seats)
          if (state.series) putSeries.run(code,state.series)
          if (state.hand) putHand.run(code,handId,state.hand)
          else clearHand.run(code)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    load(now=Date.now()) {
      try {
        return all.all().map(row=>restoreRoom(row,now))
      } catch {
        // JSON.parse errors can contain a preview of private game data.
        throw new Error('无法读取已保存的牌局，请保留数据库并检查版本及备份')
      }
    },
  }
}
