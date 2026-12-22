import { counts, suitOf, winningHand } from './hand.js'

function countMelds(bins, melds) {
  for (const m of melds) {
    if (m.type === 'chi') {
      for (let t = m.tile; t < m.tile + 3; t++) bins[t]++
    } else bins[m.tile] += m.type === 'peng' ? 3 : 4
  }
}

// Only the acting player's tiles. Bots keep their existing hand-only estimate.
export function handWaits(variant, player, hand, index) {
  const tiles = hand.slice()
  const [discard] = tiles.splice(index, 1)
  if (tiles.some(t => suitOf(t) === player.lack)) return []
  const held = counts(tiles)
  countMelds(held, player.melds)
  const result = []
  const types = variant === 'hongzhong' ? 28 : 27
  for (let tile = 0; tile < types; tile++) {
    if (held[tile] === 4 || !winningHand(variant, player, [...tiles, tile])) continue
    result.push({ tile, remaining: 4 - held[tile] - Number(tile === discard) })
  }
  return result
}

// Use the seat projection only. drawn and last are aliases of tiles already
// present in hand and discards. Never infer a count from the actual wall.
export function waitHints(game, seat, index) {
  if (game?.phase !== 'turn' || game.turn !== seat || game.remaining === 0 ||
      !Number.isInteger(index) || index < 0 || index >= game.hand.length ||
      !game.options?.discard?.includes(game.hand[index])) return []
  const player = game.players[seat]
  if (player.won) return []
  const waits = handWaits(game.variant, player, game.hand, index)
  if (!waits.length) return []
  const seen = counts(game.players.flatMap(p => p.discards))
  for (const [i, p] of game.players.entries()) {
    if (i === seat) continue
    countMelds(seen, p.melds)
    if (p.selfDraw != null) seen[p.selfDraw]++
  }
  return waits.map(({ tile, remaining }) => ({ tile, remaining: Math.max(0, remaining - seen[tile]) }))
}
