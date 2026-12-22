import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, autoAction, createGame, resumeWin, view } from '../server/game.js'

const seats = [0, 1, 2, 3]
const hu = { type: 'hu' }
const pass = { type: 'pass' }
const discard = tile => ({ type: 'discard', tile })
const gang = tile => ({ type: 'gang', tile })
const result = g => g.players.map(p => p.score)
const suit = t => Math.floor(t / 9)

function invalid(g, i, action) {
  const snapshot = structuredClone(g)
  assert.throws(() => act(g, i, action), Error)
  assert.deepEqual(g, snapshot)
}

function checkTiles(g) {
  const tiles = [...g.wall]
  for (const p of g.players) {
    tiles.push(...p.hand, ...p.discards)
    for (const m of p.melds) {
      tiles.push(...Array(m.type === 'peng' ? 3 : 4).fill(m.tile))
    }
  }
  const counts = Array(27).fill(0)
  for (const t of tiles) counts[t]++
  assert.deepEqual(counts, Array(27).fill(4))
  assert.equal(result(g).reduce((a, b) => a + b), 0)
}

// Partial hands isolate a decision without accidentally giving bystanders a claim.
function turn(...hands) {
  const g = createGame()
  g.phase = 'turn'
  for (const i of seats) {
    g.players[i].hand = hands[i]?.slice() ?? []
    g.players[i].lack = 2
  }
  g.wall = [20, 22, 24, 26]
  return g
}

test('108 张牌与庄家分配；换牌同向、同时、不能多交或窥看', () => {
  for (const direction of [1, 2, 3]) {
    const g = createGame()
    g.direction = direction
    const before = g.players.map(p => p.hand.slice())
    assert.deepEqual(before.map(h => h.length), [14, 13, 13, 13])
    assert.equal(g.wall.length, 55)
    checkTiles(g)
    invalid(g, 0, { type: 'exchange', tiles: [0, 9, 18] })
    invalid(g, 0, { type: 'exchange', tiles: [1, 2] })
    invalid(g, 0, { type: 'exchange', tiles: [27, 27, 27] })
    const absent = g.wall.find(t => !before[0].includes(t))
    invalid(g, 0, { type: 'exchange', tiles: [absent, absent, absent] })
    const choices = seats.map(i => autoAction(g, i))
    for (const i of seats) {
      act(g, i, choices[i])
      if (i !== 3) {
        assert.equal(g.step, 1)
        const snapshot = view(g, 3)
        assert.deepEqual(snapshot.hand, before[3])
        assert.equal(snapshot.players[i].ready, true)
        assert.equal('wall' in snapshot, false)
        assert.equal('choice' in snapshot.players[i], false)
        assert.equal('hand' in snapshot.players[i], false)
        assert.equal(view(g, i).options, null)
        invalid(g, i, choices[i])
      }
    }
    assert.equal(g.phase, 'lack')
    assert.equal(g.step, 2)
    checkTiles(g)
    invalid(g, 0, { type: 'lack', suit: '0' })
    for (const i of seats) {
      const expected = before[i].slice()
      choices[i].tiles.forEach(t => expected.splice(expected.indexOf(t), 1))
      expected.push(...choices[(4 + i - direction) % 4].tiles)
      assert.deepEqual(g.players[i].hand, expected.sort((a, b) => a - b))
      act(g, i, { type: 'lack', suit: i % 3 })
      if (i !== 3) assert.equal(view(g, 3).players[i].lack, null)
    }
    assert.deepEqual(g.players.map(p => p.lack), [0, 1, 2, 0])
    assert.equal(g.phase, 'turn')
    assert.equal(g.turn, 0)
    assert.equal(g.step, 3)
  }
})

test('定缺先打、不能碰杠胡缺门；非法输入和越权不改变局面', () => {
  const g = turn([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 18, 18, 18, 18])
  assert.deepEqual(view(g, 0).options, { discard: [18] })
  invalid(g, 1, discard(18))
  invalid(g, 0, discard(1))
  invalid(g, 0, gang(18))
  invalid(g, 0, hu)
  for (const payload of [null, true, {}, { type: 'constructor' }, { type: '__proto__' }, discard('18')]) {
    invalid(g, 0, payload)
  }
  const table = turn([18], [18, 18, 18])
  act(table, 0, discard(18))
  assert.equal(table.phase, 'turn')
  assert.equal(table.turn, 1)
  assert.equal(view(table, 0).drawn, null)
  assert.equal(view(table, 1).drawn, 26)
  assert.equal(view(table, 1).hand.at(-1), 26)
})

const waitForThree = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12]
const anotherWait = [0, 1, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16, 16]

test('一炮多响优先于先报的碰，保密到最后一人响应，之后跳过胡家', () => {
  const g = turn([2], waitForThree, anotherWait, [2, 2])
  act(g, 0, discard(2))
  assert.equal(g.phase, 'claim')
  const step = g.step
  const otherView = view(g, 2)
  act(g, 3, { type: 'peng' })
  act(g, 1, hu)
  assert.equal(g.step, step)
  assert.deepEqual(view(g, 2), otherView)
  assert.equal(otherView.win, null)
  assert.deepEqual(result(g), [0, 0, 0, 0])
  invalid(g, 1, pass)
  act(g, 2, hu)
  assert.deepEqual(result(g), [-2, 1, 1, 0])
  assert.deepEqual(g.players[3].melds, [])
  assert.deepEqual(g.players[0].discards, [2])
  assert.equal(g.phase, 'win')
  assert.equal(g.wall.length, 4)
  assert.deepEqual(g.win, { seq: 2, type: 'hu', tile: 2, from: 0, winners: [1, 2], deltas: [-2, 1, 1, 0] })
  for (const i of seats) {
    assert.equal(view(g, i).options, null)
    assert.deepEqual(view(g, i).win, g.win)
    assert.equal(autoAction(g, i), null)
    assert.equal(g.players[i].choice, null)
    invalid(g, i, hu)
  }
  resumeWin(g)
  resumeWin(g)
  assert.equal(g.win, null)
  assert.equal(g.wall.length, 3)
  assert.deepEqual(result(g), [-2, 1, 1, 0])
  assert.equal(g.turn, 3)
  assert.equal(g.phase, 'turn')
  assert.equal(autoAction(g, 1), null)
  assert.equal(g.players[3].hand.at(-1), 26)
})

test('主动过胡允许下家碰；碰后必须出牌，不摸牌', () => {
  const g = turn([2], waitForThree, [2, 2, 9])
  act(g, 0, discard(2))
  act(g, 1, pass)
  act(g, 2, { type: 'peng' })
  assert.deepEqual(g.players[2].melds, [{ type: 'peng', tile: 2 }])
  assert.deepEqual(g.players[0].discards, [])
  assert.deepEqual(g.players[2].hand, [9])
  assert.equal(g.drawn, null)
  assert.equal(g.turn, 2)
  assert.equal(g.last, null)
  assert.deepEqual(view(g, 2).options, { discard: [9] })
})

test('平胡、碰碰胡、七对和清一色乘分，不能跨花色拼顺子', () => {
  const cases = [
    [[...waitForThree, 2], 1],
    [[0, 0, 0, 3, 3, 3, 9, 9, 9, 10, 10, 10, 12, 12], 2],
    [[0, 0, 1, 1, 2, 2, 5, 5, 6, 6, 7, 7, 9, 9], 4],
    [[0, 0, 0, 0, 2, 2, 3, 3, 5, 5, 6, 6, 7, 7], 16],
    [[0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 4, 5, 6, 6], 4],
  ]
  for (const [hand, points] of cases) {
    const g = turn(hand)
    act(g, 0, hu)
    const cost = points + 1
    assert.deepEqual(result(g), [3 * cost, -cost, -cost, -cost])
    assert.equal(g.win.tile, null)
    assert.match(g.logs.at(-1), /起手自摸/)
    resumeWin(g)
    assert.equal(g.turn, 1)
  }
  const g = turn([0, 1, 2, 3, 4, 5, 7, 8, 9, 11, 12, 13, 16, 16])
  invalid(g, 0, hu)
})

test('杠后补摸一万自摸，公开实际摸牌，分差不混入杠分，后续胡牌独立展示', () => {
  const g = turn([4, 4, 4, 4, 1, 2, 5, 6, 7, 9, 10, 11, 13, 13], anotherWait)
  g.wall = [26, 2, 0]
  act(g, 0, gang(4))
  assert.equal(g.win, null)
  assert.equal(view(g, 1).drawn, null)
  assert.deepEqual(result(g), [6, -2, -2, -2])
  act(g, 0, hu)
  assert.deepEqual(g.win, { seq: 2, type: 'zimo', tile: 0, from: null, winners: [0], deltas: [6, -2, -2, -2] })
  assert.deepEqual(result(g), [12, -4, -4, -4])
  assert.match(g.logs.at(-1), /自摸一万/)
  resumeWin(g)
  assert.equal(g.turn, 1)
  act(g, 1, hu)
  assert.deepEqual(view(g, 0).win, { seq: 3, type: 'zimo', tile: 2, from: null, winners: [1], deltas: [0, 4, -2, -2] })
  resumeWin(g)
  assert.equal(g.turn, 2)
  assert.equal(g.drawn, 26)
})

test('明杠由点杠者付，暗杠和补杠跳过已胡玩家，杠后补摸', () => {
  const g = turn([4], [4, 4, 4])
  act(g, 0, discard(4))
  invalid(g, 1, gang(2))
  act(g, 1, gang(4))
  assert.deepEqual(result(g), [-2, 2, 0, 0])
  assert.equal(g.drawn, 26)
  assert.equal(g.turn, 1)
  assert.deepEqual(g.players[1].melds, [{ type: 'gang', tile: 4 }])
  const other = turn([4, 4, 4, 4, 2])
  other.players[0].melds.push({ type: 'peng', tile: 2 })
  other.players[2].won = true
  act(other, 0, gang(4))
  assert.deepEqual(result(other), [4, -2, 0, -2])
  act(other, 0, gang(2))
  assert.deepEqual(result(other), [6, -3, 0, -3])
  assert.deepEqual(other.players[0].melds.map(m => m.type), ['buGang', 'anGang'])
  assert.equal(other.drawn, 24)
})

test('抢补杠胡保留原碰，放弃后完成补杠', () => {
  for (const choice of [hu, pass]) {
    const g = turn([2], waitForThree)
    g.players[0].melds.push({ type: 'peng', tile: 2 })
    act(g, 0, gang(2))
    assert.deepEqual(view(g, 1).options, { hu: true, pass: true })
    act(g, 1, choice)
    if (choice === hu) {
      assert.deepEqual(result(g), [-1, 1, 0, 0])
      assert.equal(g.players[0].melds[0].type, 'peng')
      assert.deepEqual(g.players[0].discards, [2])
      resumeWin(g)
      assert.equal(g.turn, 2)
    } else {
      assert.deepEqual(result(g), [3, -1, -1, -1])
      assert.equal(g.players[0].melds[0].type, 'buGang')
      assert.equal(g.turn, 0)
    }
  }
})

test('多人抢补杠共用一批，后续无人胡的最后一张直接结算', () => {
  const g = turn([2], waitForThree, anotherWait)
  g.players[0].melds = [{ type: 'peng', tile: 2 }]
  g.wall = [26]
  act(g, 0, gang(2))
  act(g, 2, hu)
  assert.equal(view(g, 1).win, null)
  act(g, 1, hu)
  assert.deepEqual(g.win, { seq: 1, type: 'qiangganghu', tile: 2, from: 0, winners: [1, 2], deltas: [-2, 1, 1, 0] })
  assert.equal(g.players[0].melds[0].type, 'peng')
  assert.equal(g.wall.length, 1)
  resumeWin(g)
  assert.equal(g.turn, 3)
  assert.equal(g.drawn, 26)
  act(g, 3, discard(26))
  assert.equal(g.phase, 'over')
  assert.equal(g.win, null)
  assert.deepEqual(result(g), [-2, 1, 1, 0])
})

test('最后一张先处理胡再结束，三家胡后不能再操作', () => {
  const g = turn([2], waitForThree, [2, 2])
  g.wall.length = 0
  act(g, 0, discard(2))
  assert.equal(g.phase, 'claim')
  assert.equal(view(g, 2).options, null)
  act(g, 1, hu)
  assert.equal(g.phase, 'win')
  assert.equal(g.reason, undefined)
  resumeWin(g)
  assert.equal(g.reason, '牌墙已空')
  assert.deepEqual(result(g), [-1, 1, 0, 0])
  const other = turn([...waitForThree, 2])
  other.players[1].won = other.players[3].won = true
  act(other, 0, hu)
  assert.equal(other.phase, 'win')
  resumeWin(other)
  assert.equal(other.wall.length, 4)
  assert.equal(other.reason, '三家已胡')
  assert.deepEqual(result(other), [2, 0, -2, 0])
  assert.equal(other.phase, 'over')
  invalid(other, 0, hu)
})

test('50 局四家托管，逐步验证 108 张守恒、净分为零、每局可达结算', () => {
  for (let n = 0; n < 50; n++) {
    const g = createGame()
    for (let k = 0; g.phase !== 'over' && k < 400; k++) {
      const eligible = seats.filter(i => view(g, i).options)
      assert.ok(eligible.length, '牌局不能停滞')
      const i = eligible[k % eligible.length]
      const action = autoAction(g, i)
      if (action.type === 'discard') {
        const p = g.players[i]
        if (p.hand.some(t => suit(t) === p.lack)) assert.equal(suit(action.tile), p.lack)
      }
      act(g, i, action)
      checkTiles(g)
      if (g.phase === 'win') {
        resumeWin(g)
        checkTiles(g)
      }
    }
    assert.equal(g.phase, 'over')
    assert.ok(!g.wall.length || g.players.filter(p => p.won).length === 3)
    for (const i of seats) assert.equal(autoAction(g, i), null)
  }
})
