import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, autoAction, createGame, resumeWin, view } from '../server/game.js'

const seats = [0, 1, 2, 3]
const waiting = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 13]
const discard = tile => ({ type: 'discard', tile })
const hu = { type: 'hu' }
const pass = { type: 'pass' }
const gang = { type: 'gang', tile: 2 }

function turn(variant, ...hands) {
  const g = createGame(variant)
  g.phase = 'turn'
  g.wall = [26, 25, 24, 23]
  for (const i of seats) g.players[i].hand = hands[i]?.slice() ?? []
  return g
}

function checkCall(g, call) {
  for (const i of seats) assert.deepEqual(view(g, i).call, call)
}

test('换三张、定缺和非法动作不播报，电脑打出的全部牌值对四家一致', () => {
  const game = createGame()
  for (const phase of ['exchange', 'lack']) {
    assert.equal(game.phase, phase)
    for (const i of seats) {
      act(game, i, autoAction(game, i))
      checkCall(game, null)
    }
  }
  assert.throws(() => act(game, 1, discard(1)))
  checkCall(game, null)
  for (let tile = 0; tile <= 27; tile++) {
    const g = turn('hongzhong', [tile])
    act(g, 0, autoAction(g, 0))
    checkCall(g, { seq: 1, ...discard(tile) })
  }
})

test('过牌和私有摸牌保留上次播报，连打两张一万有各自序号', () => {
  const g = turn('sichuan', [0], [0, 0])
  act(g, 0, discard(0))
  checkCall(g, { seq: 1, ...discard(0) })
  act(g, 1, pass)
  assert.equal(view(g, 1).drawn, 23)
  checkCall(g, { seq: 1, ...discard(0) })
  act(g, 1, discard(0))
  checkCall(g, { seq: 2, ...discard(0) })
})

test('长沙吃、碰和明杠只播报被采纳的一项', () => {
  for (const [choice, type] of [[pass, 'chi'], [{ type: 'peng' }, 'peng'], [gang, 'gang']]) {
    const g = turn('changsha', [2], [0, 1], [2, 2, 2])
    act(g, 0, discard(2))
    act(g, 1, { type: 'chi', tile: 0 })
    checkCall(g, { seq: 1, ...discard(2) })
    act(g, 2, choice)
    checkCall(g, { seq: 2, type })
  }
})

test('一炮多响只报一次胡，未成立的碰和未收齐的胡不提前播报', () => {
  const g = turn('sichuan', [2], waiting, waiting, [2, 2])
  act(g, 0, discard(2))
  act(g, 3, { type: 'peng' })
  checkCall(g, { seq: 1, ...discard(2) })
  act(g, 1, hu)
  checkCall(g, { seq: 1, ...discard(2) })
  act(g, 2, hu)
  assert.equal(g.win.seq, 2)
  checkCall(g, { seq: 2, type: 'hu' })
  resumeWin(g)
  checkCall(g, { seq: 2, type: 'hu' })
})

test('暗杠不报牌值，补杠等抢杠结果明确才播报', () => {
  const dark = turn('sichuan', [2, 2, 2, 2])
  act(dark, 0, gang)
  checkCall(dark, { seq: 1, type: 'anGang' })
  for (const [choice, type] of [[pass, 'gang'], [hu, 'qiangganghu']]) {
    const g = turn('sichuan', [2], waiting)
    g.players[0].melds.push({ type: 'peng', tile: 2 })
    act(g, 0, gang)
    checkCall(g, null)
    act(g, 1, choice)
    checkCall(g, { seq: 1, type })
  }
})

test('三种玩法的自摸均只报一次，继续摸牌或抓鸟结算后保留同一序号', () => {
  for (const variant of ['sichuan', 'changsha', 'hongzhong']) {
    const g = turn(variant, [...waiting, 2])
    act(g, 0, hu)
    assert.equal(g.phase, 'win')
    checkCall(g, { seq: 1, type: 'zimo' })
    resumeWin(g)
    assert.equal(view(g, 1).players[0].won, true)
    assert.equal(g.phase, variant === 'sichuan' ? 'turn' : 'over')
    checkCall(g, { seq: 1, type: 'zimo' })
  }
})
