import { createCleanup } from './cleanup.js'
import { snapshot, restoreRoom, playedTime } from './snapshot.js'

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
  const current = db.prepare('SELECT hand_id FROM game_snapshots WHERE code=?')
  const settled = db.prepare('SELECT 1 FROM game_settlements WHERE hand_id=?')
  const settle = db.prepare('INSERT INTO game_settlements VALUES (?,?) ON CONFLICT(hand_id) DO NOTHING')
  const all = db.prepare(`SELECT code,info,seats,series,hand FROM game_rooms
    LEFT JOIN game_seats USING(code) LEFT JOIN game_series USING(code) LEFT JOIN game_snapshots USING(code)`)

  return {
    // Waiting rooms have no unsettled hand to dissolve. In particular a
    // completed table must never activate a second, "dissolved" outcome.
    removeWaitingInTransaction(room) {
      const saved=current.get(room.code)
      if (room.game ? room.game.phase!=='over' || saved?.hand_id!==room.handId || !settled.get(room.handId)
        : !!saved) throw Error('等待桌状态与持久记录不符')
      cleanup.remove(room.code)
    },
    // The caller owns the write transaction. Socket effects must wait for
    // COMMIT, including when an administrator also records a dissolution.
    removeInTransaction(code) {
      const handId = current.get(code)?.hand_id
      const after = handId && this.onHandEnd?.(handId,'dissolved')
      cleanup.remove(code)
      return after
    },
    remove(code) {
      let after
      db.exec('BEGIN IMMEDIATE')
      try {
        after = this.removeInTransaction(code)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      after?.()
    },
    // A seat can be released by immediate moderation or during recovery of
    // an older snapshot. The frozen hand and series must stay untouched.
    updateSeatsInTransaction(room) {
      if (room.players.every(p=>p.bot)) return this.removeInTransaction(room.code)
      const {info,seats} = snapshot(room,Date.now())
      putRoom.run(room.code,info)
      putSeats.run(room.code,seats)
    },
    save(room,now=Date.now(),removeAfter=false) {
      const {code,game,handId,roster} = room
      const state = removeAfter ? null : snapshot(room,now)
      const elapsed = game?.phase==='over' ? playedTime(room,now) : undefined
      let after
      db.exec('BEGIN IMMEDIATE')
      try {
        if (game?.phase==='over' && settle.run(handId,now).changes) {
          if (roster && !history) throw new Error('已登录玩家缺少战绩存储')
          history?.save(roster,game,handId,now)
          this.onGameHistory?.(room,now)
          this.onSettlement?.(game.variant,now,elapsed)
          after = this.onHandEnd?.(handId,'settled')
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
      if (elapsed!=null) {
        room.playedMs = elapsed
        delete room.playingSince
      }
      after?.()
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
