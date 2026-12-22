import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGame, act, autoAction, resumeWin, view } from '../server/game.js'

const seats = [0, 1, 2, 3]
const hu = { type: 'hu' }
const pass = { type: 'pass' }
const peng = { type: 'peng' }
const gang = tile => ({ type: 'gang', tile })
const chi = tile => ({ type: 'chi', tile })
const discard = tile => ({ type: 'discard', tile })
const scores = g => g.players.map(p => p.score)
const threeRuns = [0, 1, 2, 3, 4, 5, 6, 7, 8]
const fourRuns = [...threeRuns, 9, 10, 11]
const small = [...fourRuns, 13, 13]
const wait = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 13]

// Short hands keep irrelevant seats from interfering with the tested call.
function turn(variant, ...hands) {
  const g = createGame(variant)
  g.wall = [3, 2, 1, 0]
  for (const i of seats) g.players[i].hand = hands[i]?.slice() || []
  return g
}

function reject(g, i, action) {
  const before = structuredClone(g)
  assert.throws(() => act(g, i, action))
  assert.deepEqual(g, before)
}

function conserved(g) {
  const bins = Array(g.variant === 'hongzhong' ? 28 : 27).fill(0)
  for (const tile of [...g.wall, ...g.birds]) bins[tile]++
  for (const p of g.players) {
    for (const t of [...p.hand, ...p.discards]) bins[t]++
    for (const m of p.melds) {
      if (m.type === 'chi') {
        assert.ok(m.tile % 9 <= 6)
        for (let t = m.tile; t < m.tile + 3; t++) bins[t]++
      } else {
        assert.notEqual(m.tile, 27)
        bins[m.tile] += m.type === 'peng' ? 3 : 4
      }
    }
  }
  assert.deepEqual(bins, Array(bins.length).fill(4))
  assert.equal(scores(g).reduce((a, b) => a + b), 0)
}

test('湖南两玩法直接进入庄家出牌，长沙 108 张、红中 112 张，四川仍默认换三张', () => {
  assert.equal(createGame().phase, 'exchange')
  assert.throws(() => createGame('unknown'))
  for (const variant of ['changsha', 'hongzhong']) {
    const g = createGame(variant)
    const s = view(g, 0)
    assert.equal(s.variant, variant)
    assert.equal(s.phase, 'turn')
    assert.equal(s.turn, 0)
    assert.equal(s.remaining, variant === 'changsha' ? 55 : 59)
    assert.deepEqual(s.players.map(p => p.count), [14, 13, 13, 13])
    assert.ok(s.players.every(p => p.lack === null))
    assert.deepEqual(s.options.discard, [...new Set(s.hand)])
    assert.deepEqual(s.birds, [])
    reject(g, 0, { type: 'lack', suit: 0 })
    conserved(g)
  }
})

test('长沙只许下家同门吃牌，可选择多组合法顺子，吃后不摸牌', () => {
  const g = turn('changsha', [2], [0, 1, 3, 4, 9], [0, 1, 3, 4])
  act(g, 0, discard(2))
  assert.deepEqual(view(g, 1).options.chi, [0, 1, 2])
  assert.equal(view(g, 2).options, null)
  reject(g, 2, chi(0))
  reject(g, 1, chi(3))
  act(g, 1, chi(1))
  assert.deepEqual(g.players[1].hand, [0, 4, 9])
  assert.deepEqual(g.players[1].melds, [{ type: 'chi', tile: 1 }])
  assert.deepEqual(g.players[0].discards, [])
  assert.equal(g.turn, 1)
  assert.equal(g.drawn, null)
  assert.deepEqual(view(g, 1).options, { discard: [0, 4, 9] })
  const edge = turn('changsha', [8], [7, 9])
  act(edge, 0, discard(8))
  assert.equal(edge.phase, 'turn')
  assert.equal(edge.drawn, 0)
  const wrap = turn('changsha', [0, 1, 13], [], [], [2])
  wrap.turn = 3
  act(wrap, 3, discard(2))
  assert.deepEqual(autoAction(wrap, 0), chi(0))
})

test('长沙碰杠优先于吃，不能提前看到他人的响应，过后可吃', () => {
  for (const action of [peng, gang(2), pass]) {
    const g = turn('changsha', [2], [0, 1, 9], [2, 2, 2, 7])
    act(g, 0, discard(2))
    const snapshot = view(g, 2)
    act(g, 1, chi(0))
    assert.deepEqual(view(g, 2), snapshot)
    reject(g, 1, pass)
    act(g, 2, action)
    const seat = action === pass ? 1 : 2
    assert.equal(g.turn, seat)
    assert.equal(g.players[seat].melds[0].type, action === pass ? 'chi' : action.type)
    assert.equal(g.players[3 - seat].melds.length, 0)
    assert.equal(g.drawn, action.type === 'gang' ? 0 : null)
  }
})

test('长沙小胡 258 将且按落鸟双方分别翻倍，混色非将对子不胡', () => {
  for (const pair of [10, 13, 16]) {
    const g = turn('changsha', [...fourRuns, pair, pair])
    act(g, 0, hu)
    assert.equal(g.phase, 'win')
    assert.deepEqual(g.win, { seq: 1, type: 'zimo', tile: null, from: null, winners: [0], deltas: [8, -4, -2, -2] })
    resumeWin(g)
    assert.equal(g.phase, 'over')
    assert.deepEqual(g.birds, [0, 1])
    assert.deepEqual(scores(g), [8, -4, -2, -2])
    assert.match(g.logs.join('，'), /小胡/)
  }
  reject(turn('changsha', [...fourRuns, 12, 12]), 0, hu)
  const called = turn('changsha', [0, 0, 0, 1, 1, 1, 3, 3, 3, 6, 6])
  called.players[0].melds = [chi(9)]
  reject(called, 0, hu)
})

test('长沙大胡免将限制，七对、清一色、碰碰胡和将将胡按同一档结算', () => {
  for (const [hand, label] of [
    [[0, 0, 1, 1, 3, 3, 5, 5, 6, 6, 8, 8, 9, 9], '七对'],
    [[...threeRuns, 0, 1, 2, 6, 6], '清一色'],
    [[0, 0, 0, 1, 1, 1, 3, 3, 3, 9, 9, 9, 12, 12], '碰碰胡'],
    [[1, 1, 1, 4, 4, 4, 7, 10, 13, 16, 19, 22, 25, 25], '将将胡'],
  ]) {
    const g = turn('changsha', hand)
    g.wall = []
    act(g, 0, hu)
    assert.deepEqual(scores(g), [18, -6, -6, -6])
    assert.ok(g.logs.some(line => line.includes(label)))
    assert.deepEqual(g.birds, [])
  }
})

test('长沙一炮多响共用两鸟，压过碰杠，抢补杠后不收杠分', () => {
  const second = [0, 1, 3, 4, 5, 6, 7, 8, 12, 13, 14, 16, 16]
  const g = turn('changsha', [2], wait, second, [2, 2])
  act(g, 0, discard(2))
  act(g, 3, peng)
  act(g, 1, hu)
  assert.equal(g.phase, 'claim')
  assert.equal(view(g, 2).win, null)
  assert.deepEqual(g.birds, [])
  act(g, 2, hu)
  assert.equal(g.phase, 'win')
  assert.deepEqual(g.win, { seq: 2, type: 'hu', tile: 2, from: 0, winners: [1, 2], deltas: [-6, 4, 2, 0] })
  assert.deepEqual(g.birds, [0, 1])
  resumeWin(g)
  assert.deepEqual(g.wall, [3, 2])
  assert.equal(g.phase, 'over')
  assert.equal(g.reason, '一炮多响')
  assert.deepEqual(g.birds, [0, 1])
  assert.deepEqual(scores(g), [-6, 4, 2, 0])
  assert.deepEqual(g.players[3].melds, [])
  const rob = turn('changsha', [2], wait)
  rob.wall = [3]
  rob.players[0].melds = [{ type: 'peng', tile: 2 }]
  act(rob, 0, gang(2))
  assert.deepEqual(view(rob, 1).options, { hu: true, pass: true })
  act(rob, 1, hu)
  assert.deepEqual(rob.win, { seq: 1, type: 'qiangganghu', tile: 2, from: 0, winners: [1], deltas: [-1, 1, 0, 0] })
  resumeWin(rob)
  assert.equal(rob.phase, 'over')
  assert.deepEqual(scores(rob), [-1, 1, 0, 0])
  assert.equal(rob.players[0].melds[0].type, 'peng')
  assert.deepEqual(rob.birds, [3])
})

test('红中补顺子首尾和中间、刻子、将、七对，拒绝不能组牌的四红中', () => {
  for (const hand of [
    [7, 8, 27, 9, 10, 11, 12, 13, 14, 18, 19, 20, 21, 21],
    [0, 2, 27, 9, 10, 11, 12, 13, 14, 18, 19, 20, 21, 21],
    [0, 1, 27, 9, 10, 11, 12, 13, 14, 18, 19, 20, 21, 21],
    [...threeRuns, 17, 17, 27, 20, 20],
    [...fourRuns, 18, 27],
    [...fourRuns, 27, 27],
    [0, 0, 2, 2, 5, 5, 7, 7, 10, 10, 12, 15, 27, 27],
  ]) {
    const g = turn('hongzhong', hand)
    g.wall = [7, 27, 8]
    assert.deepEqual(autoAction(g, 0), hu)
    act(g, 0, hu)
    assert.equal(g.phase, 'win')
    assert.deepEqual(g.win.deltas, [12, -4, -4, -4])
    assert.deepEqual(view(g, 1).birds, [8, 27])
    resumeWin(g)
    assert.equal(g.phase, 'over')
    assert.deepEqual(view(g, 0).birds, [8, 27])
    assert.deepEqual(scores(g), [12, -4, -4, -4])
  }
  reject(turn('hongzhong', [0, 2, 4, 6, 8, 9, 11, 13, 15, 17, 27, 27, 27, 27]), 0, hu)
})

test('红中只可自摸，不吃、不抢杠，红中本身可打出但不能作碰杠', () => {
  const g = turn('hongzhong', [2], wait, [2, 27], [2, 2])
  act(g, 0, discard(2))
  assert.equal(view(g, 1).options, null)
  assert.equal(view(g, 2).options, null)
  assert.deepEqual(view(g, 3).options, { peng: true, pass: true })
  reject(g, 1, hu)
  reject(g, 1, chi(0))
  reject(g, 2, peng)
  act(g, 3, peng)
  assert.equal(g.turn, 3)
  const add = turn('hongzhong', [2], wait)
  add.players[0].melds = [{ type: 'peng', tile: 2 }]
  act(add, 0, gang(2))
  assert.equal(add.phase, 'turn')
  assert.equal(add.drawn, 0)
  assert.deepEqual(scores(add), [3, -1, -1, -1])
  reject(turn('hongzhong', [27, 27, 27, 27]), 0, gang(27))
  const toss = turn('hongzhong', [27], [27, 27, 27])
  act(toss, 0, discard(27))
  assert.equal(toss.phase, 'turn')
  assert.equal(toss.turn, 1)
  assert.equal(toss.drawn, 0)
})

for (const variant of ['changsha', 'hongzhong']) {
  test(variant + ' 25 局自动对战，每步验证牌数和计分，首次胡牌或流局即结束', () => {
    for (let n = 0; n < 25; n++) {
      const g = createGame(variant)
      for (let k = 0; g.phase !== 'over' && k < 400; k++) {
        assert.ok(!g.players.some(p => p.won))
        const i = seats.find(s => view(g, s).options)
        assert.notEqual(i, undefined)
        act(g, i, autoAction(g, i))
        conserved(g)
        if (g.phase === 'win') {
          resumeWin(g)
          conserved(g)
        }
      }
      assert.equal(g.phase, 'over')
      assert.ok(!g.wall.length || g.players.some(p => p.won))
      if (variant === 'hongzhong') assert.ok(g.players.filter(p => p.won).length <= 1)
      for (const i of seats) assert.equal(autoAction(g, i), null)
    }
  })
}
