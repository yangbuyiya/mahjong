import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGame, view } from '../server/game.js'
import { waitHints } from '../public/rules/waits.js'

const waiting = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12]

function turn(variant, hand, melds = []) {
  const g = createGame(variant)
  g.phase = 'turn'
  g.players[0].hand = hand
  g.players[0].melds = melds
  if (variant === 'sichuan') g.players[0].lack = 2
  g.drawn = hand.at(-1)
  return view(g, 0)
}

test('只有本人合法选牌后显示听口，缺门未清、托管和没有余牌均无提示', () => {
  const g = turn('sichuan', [...waiting, 18])
  assert.deepEqual(waitHints(g, 0, 13), [{ tile: 2, remaining: 4 }])
  for (const i of [0, -1, 14, undefined, null, '13']) assert.deepEqual(waitHints(g, 0, i), [])
  assert.deepEqual(waitHints(g, 1, 13), [])
  assert.deepEqual(waitHints({ ...g, options: null }, 0, 13), [])
  assert.deepEqual(waitHints({ ...g, remaining: 0 }, 0, 13), [])
  for (const phase of ['exchange', 'lack', 'claim', 'win', 'over']) {
    assert.deepEqual(waitHints({ ...g, phase }, 0, 13), [])
  }
  const missing = turn('sichuan', [...waiting.slice(0, 11), 18, 18, 19])
  assert.deepEqual(waitHints(missing, 0, 13), [])
})

test('刚摸入的待弃牌和最近弃牌各只算一次，不读取暗手、牌墙或修改快照', () => {
  const g = turn('sichuan', [...waiting, 2])
  g.players[1].discards = [2]
  g.last = { seat: 1, tile: 2 }
  const before = structuredClone(g)
  Object.defineProperty(g, 'wall', { get() { throw Error('读取牌墙') } })
  Object.defineProperty(g.players[1], 'hand', { get() { throw Error('读取对手暗手') } })
  assert.deepEqual(waitHints(g, 0, 13), [{ tile: 2, remaining: 2 }])
  assert.deepEqual(g, before)
  g.players[2].selfDraw = 2
  g.players[2].won = true
  assert.deepEqual(waitHints(g, 0, 13), [{ tile: 2, remaining: 1 }])
})

test('碰、吃与三类杠按公开张数扣减，已全见的听口标为零', () => {
  const hand = [0, 1, 3, 4, 5, 6, 7, 8, 13, 13, 18]
  const g = turn('sichuan', hand, [{ type: 'peng', tile: 2 }])
  assert.deepEqual(waitHints(g, 0, 10), [{ tile: 2, remaining: 1 }])
  for (const type of ['gang', 'anGang', 'buGang']) {
    const k = turn('sichuan', [...waiting, 18])
    k.players[1].melds = [{ type, tile: 2 }]
    assert.deepEqual(waitHints(k, 0, 13), [{ tile: 2, remaining: 0 }])
  }
  const c = turn('changsha', hand, [{ type: 'chi', tile: 0 }])
  c.players[2].melds = [{ type: 'chi', tile: 1 }]
  assert.deepEqual(waitHints(c, 0, 10), [{ tile: 2, remaining: 2 }])
})

test('长沙小胡需要二五八将，红中可补顺子，牌值 0 的一万可作为听牌', () => {
  assert.deepEqual(waitHints(turn('changsha', [...waiting, 18]), 0, 13), [])
  const small = [...waiting.slice(0, 11), 13, 13, 18]
  assert.deepEqual(waitHints(turn('changsha', small), 0, 13), [{ tile: 2, remaining: 4 }])
  const red = turn('hongzhong', [...waiting, 18])
  red.players[2].discards = [27]
  assert.deepEqual(waitHints(red, 0, 13), [{ tile: 2, remaining: 4 }, { tile: 27, remaining: 3 }])
  const one = turn('sichuan', [1, 2, ...waiting.slice(2), 18])
  one.players[3].selfDraw = 0
  assert.ok(waitHints(one, 0, 13).some(w => w.tile === 0 && w.remaining === 3))
})
