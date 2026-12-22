// Foreign key cascades remove all private data with the parent room. Only an
// opaque hand id and timestamp survive removal for duplicate settlement checks.
export function createCleanup(db) {
  const remove = db.prepare('DELETE FROM game_rooms WHERE code=?')
  const prune = db.prepare(`DELETE FROM game_settlements WHERE ended < ?
    AND NOT EXISTS (SELECT 1 FROM game_snapshots WHERE hand_id=game_settlements.hand_id)`)
  const day = 24 * 3600000
  let nextPrune = 0
  return {
    remove(code) { remove.run(code) },
    prune(now) {
      if (now < nextPrune) return
      prune.run(now-7*day)
      nextPrune = now+day
    },
  }
}
