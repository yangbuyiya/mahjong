import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWinEvent } from '../server/win-event.js'

test('只公布本次裁决及实际分差，保留牌值 0 和起手无唯一摸牌的区别', () => {
  for (const tile of [0, null]) {
    const winners = [1]
    const result = createWinEvent({
      call: { seq: 8, type: 'zimo', internal: true }, tile, from: null, winners,
      before: [6, -2, -2, -2], after: [2, 6, -4, -4], hand: [0, 1, 2],
    })
    winners.push(3)
    assert.deepEqual(result, {
      seq: 8, type: 'zimo', tile, from: null, winners: [1], deltas: [-4, 8, -2, -2],
    })
    assert.throws(() => result.winners.push(2), TypeError)
    assert.throws(() => result.deltas.fill(0), TypeError)
  }
})

test('点炮和多人抢杠保留同一来源及一批赢家，分差包含各笔鸟分', () => {
  for (const [type, winners, after, deltas] of [
    ['hu', [2], [1, -1, 1, -1], [-2, 0, 2, 0]],
    ['qiangganghu', [1, 2], [-3, 3, 1, -1], [-6, 4, 2, 0]],
  ]) {
    const result = createWinEvent({
      call: { seq: 10, type }, tile: 4, from: 0, winners, before: [3, -1, -1, -1], after,
    })
    assert.deepEqual(result, { seq: 10, type, tile: 4, from: 0, winners, deltas })
  }
})
