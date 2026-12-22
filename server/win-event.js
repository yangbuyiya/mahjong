// The same immutable, public result is shared by all seat views. Only include
// payments from this batch of wins, never kong scores from earlier in the hand.
export function createWinEvent({ call, tile, from, winners, before, after }) {
  return Object.freeze({
    seq: call.seq,
    type: call.type,
    tile,
    from,
    winners: Object.freeze([...winners]),
    deltas: Object.freeze(after.map((score, i) => score - before[i])),
  })
}
