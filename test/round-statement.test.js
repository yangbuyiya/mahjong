import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, createGame, resumeWin, view } from '../server/game.js'

const seats = [0, 1, 2, 3]
const hu = { type: 'hu' }
const gang = tile => ({ type: 'gang', tile })
const discard = tile => ({ type: 'discard', tile })
const wait = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 13]
const second = [0, 1, 3, 4, 5, 6, 7, 8, 12, 13, 14, 16, 16]

function turn(variant, wall, ...hands) {
  const g = createGame(variant)
  g.phase = 'turn'
  g.wall = wall
  for (const i of seats) {
    g.players[i].hand = hands[i]?.slice() ?? []
    if (variant === 'sichuan') g.players[i].lack = 2
  }
  return g
}

function privateHands(g) {
  for (const i of seats) {
    const state = view(g, i)
    assert.ok(!('statement' in state))
    assert.ok(state.players.every(p => !('hand' in p)))
  }
}

function statement(g) {
  assert.equal(g.phase, 'over')
  const result = view(g, 0).statement
  for (const i of seats) {
    const state = view(g, i)
    assert.deepEqual(state.statement, result)
    assert.ok(state.players.every(p => !('hand' in p)))
    assert.equal(result.winners.some(w => w.seat === i), g.players[i].won)
  }
  const net = [0, 0, 0, 0]
  for (const t of result.transfers) {
    assert.equal(t.amount, t.base * t.multiplier + t.bonus)
    net[t.from] -= t.amount
    net[t.to] += t.amount
  }
  assert.deepEqual(net, g.players.map(p => p.score))
  return result
}

test('起手清一色七对按基础分、倍数、自摸加分列账，终局投影与引擎隔离', () => {
  const hand = [0, 0, 0, 0, 2, 2, 3, 3, 5, 5, 6, 6, 7, 7]
  const g = turn('sichuan', [], hand)
  act(g, 0, hu)
  privateHands(g)
  resumeWin(g)
  const { winners, transfers } = statement(g)
  assert.deepEqual(winners, [{
    seq: 1, seat: 0, type: 'zimo', tile: null, hand, melds: [], label: '清一色七对', base: 4, multiplier: 4,
  }])
  assert.deepEqual(transfers.map(t => [t.from, t.to, t.bonus, t.amount]), [[1, 0, 1, 17], [2, 0, 1, 17], [3, 0, 1, 17]])
  winners[0].hand.pop()
  transfers[0].amount = -1
  assert.deepEqual(statement(g).winners[0].hand, hand)
  assert.ok(!('statement' in view(createGame(), 0)))
})

test('暗杠后补摸一万，血战中仅公开该张，之前已胡者不参与之后的自摸收付', () => {
  const g = turn('sichuan', [2, 0], [4, 4, 4, 4, 1, 2, 5, 6, 7, 9, 10, 11, 13, 13], second)
  act(g, 0, gang(4))
  privateHands(g)
  act(g, 0, hu)
  resumeWin(g)
  privateHands(g)
  assert.equal(view(g, 1).players[0].selfDraw, 0)
  act(g, 1, hu)
  privateHands(g)
  resumeWin(g)
  const { winners, transfers } = statement(g)
  assert.deepEqual(winners.map(w => [w.seat, w.hand.at(-1), w.tile]), [[0, 0, 0], [1, 2, 2]])
  assert.deepEqual(winners[0].melds, [{ type: 'anGang', tile: 4 }])
  assert.deepEqual(transfers.map(t => t.seq), [1, 1, 1, 2, 2, 2, 3, 3])
  assert.ok(transfers.slice(0, 3).every(t => t.type === 'anGang' && t.amount === 2))
  assert.deepEqual(transfers.slice(6).map(t => t.from), [2, 3])
})

test('流局保留明杠、补杠实际收付，无杠无人胡时明细为空', () => {
  const g = turn('sichuan', [26], [4], [4, 4, 4])
  act(g, 0, discard(4))
  act(g, 1, gang(4))
  act(g, 1, discard(26))
  assert.deepEqual(statement(g).transfers.map(t => [t.type, t.from, t.to, t.amount]), [['gang', 0, 1, 2]])
  const b = turn('sichuan', [26], [2])
  b.players[0].melds = [{ type: 'peng', tile: 2 }]
  act(b, 0, gang(2))
  act(b, 0, discard(26))
  assert.equal(statement(b).transfers.length, 3)
  assert.ok(statement(b).transfers.every(t => t.type === 'buGang' && t.amount === 1))
  const empty = turn('sichuan', [], [8])
  act(empty, 0, discard(8))
  assert.deepEqual(statement(empty), { winners: [], transfers: [] })
})

test('多人抢补杠并继续血战，只有胡牌支付，不能从其他座位提前看到牌列', () => {
  const g = turn('sichuan', [26], [2], wait, second)
  g.players[0].melds = [{ type: 'peng', tile: 2 }]
  act(g, 0, gang(2))
  act(g, 2, hu)
  privateHands(g)
  act(g, 1, hu)
  resumeWin(g)
  privateHands(g)
  act(g, 3, discard(26))
  const { winners, transfers } = statement(g)
  assert.deepEqual(winners.map(w => w.hand), [[...wait, 2], [...second, 2]])
  assert.deepEqual(transfers.map(t => [t.type, t.from, t.to]), [['qiangganghu', 0, 1], ['qiangganghu', 0, 2]])
})

test('长沙多响共用两鸟、逐笔翻倍，红中自摸命中两鸟逐笔加分', () => {
  const g = turn('changsha', [8, 1, 0], [2], wait, second)
  act(g, 0, discard(2))
  act(g, 1, hu)
  act(g, 2, hu)
  privateHands(g)
  resumeWin(g)
  assert.deepEqual(g.birds, [0, 1])
  const cs = statement(g)
  assert.deepEqual(cs.transfers.map(t => [t.type, t.hits, t.multiplier, t.bonus, t.amount]), [
    ['hu', 2, 4, 0, 4], ['hu', 1, 2, 0, 2],
  ])
  const red = turn('hongzhong', [8, 27], [...wait, 27])
  red.drawn = 27
  act(red, 0, hu)
  resumeWin(red)
  const hz = statement(red)
  assert.equal(hz.winners[0].tile, 27)
  assert.equal(hz.transfers.length, 3)
  assert.ok(hz.transfers.every(t => t.base === 2 && t.hits === 2 && t.multiplier === 1 && t.bonus === 2 && t.amount === 4))
})
