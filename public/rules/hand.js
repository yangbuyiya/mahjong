// Pure rules shared by the server and local discard preview. Never inspect
// another player's hand or the draw pile to judge a proposed hand.
export const dragon = 27
export const suitOf = t => Math.floor(t / 9)
const isJiang = t => [1, 4, 7].includes(t % 9)

export function counts(tiles) {
  const bins = Array(28).fill(0)
  for (const tile of tiles) bins[tile]++
  return bins
}

export function runs(t) {
  const starts = []
  for (let s = t - 2; s <= t; s++) {
    if (suitOf(s) === suitOf(t) && s % 9 <= 6) starts.push(s)
  }
  return starts
}

// Resolve the first remaining natural tile. A wildcard may fill the beginning,
// middle or end of a run, but a run must stay in one suit.
function sets(bins, wild) {
  const t = bins.findIndex(n => n > 0)
  if (t === -1) return wild % 3 === 0
  const n = Math.min(3, bins[t])
  if (n + wild >= 3) {
    const rest = bins.slice()
    rest[t] -= n
    if (sets(rest, wild - (3 - n))) return true
  }
  for (const start of runs(t)) {
    if (t !== start && !wild) continue
    const rest = bins.slice()
    let left = wild
    for (let j = start; j < start + 3; j++) {
      if (rest[j]) rest[j]--
      else left--
    }
    if (left >= 0 && sets(rest, left)) return true
  }
  return false
}

function normalHand(bins, wild, requireJiang) {
  if (wild >= 2 && sets(bins, wild - 2)) return true
  for (let t = 0; t < bins.length; t++) {
    if (!bins[t] || bins[t] + wild < 2 || (requireJiang && !isJiang(t))) continue
    const rest = bins.slice()
    const n = Math.min(2, bins[t])
    rest[t] -= n
    if (sets(rest, wild - (2 - n))) return true
  }
  return false
}

export function winningHand(variant, player, tiles) {
  if (tiles.length !== 14 - 3 * player.melds.length ||
      tiles.some(t => suitOf(t) === player.lack)) return null
  const bins = counts(tiles)
  const wild = bins.pop()
  const pairs = !player.melds.length && bins.filter(n => n % 2).length <= wild
  if (variant === 'hongzhong') {
    if (!pairs && !normalHand(bins, wild, false)) return null
    return { base: 2, multiplier: 1, label: pairs ? '七对' : '平胡' }
  }
  const suit = suitOf(tiles[0])
  const pure = tiles.every(t => suitOf(t) === suit) && player.melds.every(m => suitOf(m.tile) === suit)
  const pungs = !player.melds.some(m => m.type === 'chi') &&
    bins.every(n => [0, 2, 3].includes(n)) && bins.filter(n => n === 2).length === 1
  if (variant === 'changsha') {
    const jiang = tiles.every(isJiang) && player.melds.every(m => m.type !== 'chi' && isJiang(m.tile))
    if (!jiang && !pairs && !normalHand(bins, 0, !pure && !pungs)) return null
    const big = jiang ? '将将胡' : pairs ? '七对' : pure ? '清一色' : pungs ? '碰碰胡' : ''
    return { base: big ? 6 : 1, multiplier: 1, label: big ? '大胡 · ' + big : '小胡' }
  }
  if (!pairs && !normalHand(bins, 0, false)) return null
  const base = pairs ? 4 : pungs ? 2 : 1
  let label = pairs ? '七对' : pungs ? '碰碰胡' : '平胡'
  if (pure) {
    label = label === '平胡' ? '清一色' : '清一色' + label
  }
  return { base, multiplier: pure ? 4 : 1, label }
}
