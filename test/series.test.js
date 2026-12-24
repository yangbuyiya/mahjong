import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, createGame, resumeWin } from '../server/game.js'
import { FriendSeries } from '../server/series.js'

test('运营默认值仅在开房时复制，续组继承、房主改约及快照恢复互不覆盖',()=>{
  const defaults={rounds:1,turnSeconds:15}
  const series=new FriendSeries(defaults)
  defaults.rounds=8
  defaults.turnSeconds=30
  assert.equal(series.turnTime(20000),15000)
  const players=Array.from({length:4},(_,i)=>({name:'玩家'+i}))
  for (const p of players) series.join(p)
  series.begin(players)
  series.settle(1,{phase:'over',players:players.map(()=>({score:0})),statement:{winners:[],transfers:[]}})
  assert.deepEqual(series.next,{length:1,seconds:15})
  const saved=FriendSeries.restore(structuredClone(series.snapshot()))
  saved.advance()
  assert.deepEqual([saved.number,saved.length,saved.seconds],[2,1,15])
  assert.ok(series.configure({length:4,seconds:20},{game:{phase:'over'},players}))
  series.advance()
  assert.deepEqual([series.length,series.seconds],[4,20])
  const fresh=new FriendSeries(defaults)
  assert.deepEqual([fresh.length,fresh.seconds],[8,30])
})

function mixedTable() {
  const series = new FriendSeries()
  const players = [
    { name: '雨', bot: false }, { name: '雨', bot: false },
    { name: '青城', bot: true, filler: true }, { name: '锦里', bot: true, filler: true },
  ]
  for (const p of players) series.join(p)
  series.begin(players)
  return { series, players }
}

test('同组暗杠即使三家支付也只计一次，多响各计一次，补位电脑沿用原成绩', () => {
  const { series, players } = mixedTable()
  const g = createGame()
  g.phase = 'turn'
  g.wall = [26, 2]
  for (const p of g.players) p.lack = 2
  g.players[0].hand = [17, 17, 17, 17]
  g.players[1].hand = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12]
  g.players[2].hand = [0, 1, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16, 16]
  g.players[3].hand = []
  act(g, 0, { type: 'gang', tile: 17 })
  act(g, 0, { type: 'discard', tile: 2 })
  for (const i of [1, 2]) act(g, i, { type: 'hu' })
  series.settle(1, g)
  assert.ok(series.view(players, false).members.every(m => m.hu === 0 && m.gang === 0))
  resumeWin(g)
  act(g, 3, { type: 'discard', tile: 26 })
  assert.equal(g.phase, 'over')
  series.settle(1, g)
  series.settle(1, g)
  const { history, members } = series.view(players, true)
  assert.equal(history.length, 1)
  assert.deepEqual(members.map(m => m.gang), [1, 0, 0, 0])
  assert.deepEqual(members.map(m => m.hu), [0, 1, 1, 0])
  assert.deepEqual(members.map(m => m.total), [4, -1, -1, -2])
  series.advance()
  series.begin(players)
  assert.deepEqual(series.view(players, false).members, members)
  const red = createGame('hongzhong')
  red.turn = 2
  red.players[2].hand = [...g.players[2].hand, 2]
  red.drawn = 2
  red.wall = []
  act(red, 2, { type: 'hu' })
  resumeWin(red)
  series.settle(2, red)
  const result = series.view(players, true)
  assert.deepEqual(result.members.map(m => m.hu), [0, 1, 2, 0])
  assert.deepEqual(result.members.map(m => m.zimo), [0, 0, 1, 0])
  assert.deepEqual(result.members.map(m => m.total), [2, -3, 5, -4])
  assert.deepEqual(result.history.map(h => h.variant), ['sichuan', 'hongzhong'])
})

test('流局也算一局，满四局后全员续组才清零，旧局不能计入新组', () => {
  const { series, players } = mixedTable()
  const g = createGame()
  g.phase = 'turn'
  g.wall = [26]
  for (const p of g.players) p.hand = []
  g.players[0].melds = [{ type: 'peng', tile: 0 }]
  g.players[0].hand = [0]
  act(g, 0, { type: 'gang', tile: 0 })
  act(g, 0, { type: 'discard', tile: 26 })
  assert.equal(g.phase, 'over')
  for (let round = 1; round <= 4; round++) {
    if (round > 1) {
      series.advance()
      series.begin(players)
    }
    const before = series.view(players, false)
    assert.equal(before.index, round)
    assert.equal(before.finished, false)
    series.settle(round, g)
    const over = series.view(players, true)
    assert.equal(over.index, round)
    assert.equal(over.finished, round === 4)
    assert.equal(over.history.length, round)
    assert.equal(over.members[0].gang, round)
    assert.equal(over.members[0].total, 3 * round)
  }
  series.advance()
  series.begin(players)
  series.settle(4, g)
  const fresh = series.view(players, false)
  assert.deepEqual([fresh.number, fresh.index, fresh.length, fresh.seconds], [2, 1, 4, 20])
  assert.ok(fresh.members.every(m => !m.gang && !m.total && !m.hu))
})
