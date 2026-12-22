import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, createGame } from '../server/game.js'
import { Rooms } from '../server/rooms.js'
import { createWinWindow } from '../server/win-window.js'

test('展示窗口按局号、步号和阶段匹配，默认两秒，剩余时间不为负', () => {
  const window = createWinWindow(2, 7, 1000)
  const game = { phase: 'win', step: 7 }
  assert.equal(window.endsAt, 3000)
  assert.equal(window.remaining(2999), 1)
  assert.equal(window.remaining(3001), 0)
  assert.ok(window.matches(2, game))
  assert.ok(!window.matches(1, game))
  assert.ok(!window.matches(2, { ...game, step: 9 }))
  assert.ok(!window.matches(2, { ...game, phase: 'turn' }))
  assert.ok(!window.matches(2, null))
  assert.equal(createWinWindow(2, 7, 1000, 5).endsAt, 1005)
})

function winningRoom(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const rooms = new Rooms()
  t.after(() => rooms.dispose())
  const game = createGame()
  game.phase = 'turn'
  game.wall = [25, 26]
  for (const p of game.players) {
    p.hand = []
    p.lack = 2
  }
  game.players[0].hand = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12]
  act(game, 0, { type: 'hu' })
  const players = [{ bot: false }, { bot: true }, { bot: true }, { bot: true }]
  const room = { mode: 'practice', code: '123456', round: 1, players, game }
  players[0].room = room
  rooms.rooms.set(room.code, room)
  rooms.refresh(room)
  return { rooms, room, game, window: room.winWindow }
}

test('提前唤醒和重复刷新不延时，过期只摸一次，真人从恢复时起有完整时限', t => {
  const { rooms, room, game, window } = winningRoom(t)
  const id = room.id
  const refresh = t.mock.method(rooms, 'refresh')
  room.players[1].bot = false
  t.mock.timers.tick(700)
  rooms.advance(room, window)
  assert.equal(refresh.mock.callCount(), 0)
  t.mock.timers.tick(1299)
  rooms.refresh(room)
  assert.equal(room.winWindow, window)
  assert.equal(room.deadline, null)
  assert.equal(room.botAt, null)
  assert.equal(game.phase, 'win')
  assert.deepEqual(game.wall, [25, 26])
  t.mock.timers.tick(1)
  assert.equal(game.phase, 'turn')
  assert.notEqual(room.id, id)
  assert.equal(room.winWindow, null)
  assert.equal(room.deadline, 23000)
  const count = refresh.mock.callCount()
  rooms.advance(room)
  rooms.advance(room, window)
  assert.equal(refresh.mock.callCount(), count)
  t.mock.timers.tick(19999)
  assert.deepEqual(game.wall, [25])
  assert.equal(game.drawn, 26)
  assert.deepEqual(game.players.map(p => p.score), [6, -2, -2, -2])
  t.mock.timers.tick(1)
  assert.equal(game.turn, 2)
})

for (const operator of ['电脑', '托管']) {
  test(operator + '在展示后才开始计算 700 毫秒行动间隔', t => {
    const { rooms, room, game } = winningRoom(t)
    if (operator === '托管') {
      const p = room.players[1]
      p.bot = false
      p.room = room
      rooms.setTrustee(p, { code: room.code, round: room.round, enabled: true })
    }
    t.mock.timers.tick(2000)
    assert.equal(room.botAt, 3700)
    t.mock.timers.tick(699)
    assert.equal(game.turn, 1)
    assert.equal(game.drawn, 26)
    t.mock.timers.tick(1)
    assert.equal(game.turn, 2)
    assert.deepEqual(game.players[1].discards, [26])
  })
}

for (const action of ['最后一人离桌', '服务关闭']) {
  test(action + '时取消计时，残留回调不能再摸牌', t => {
    const { rooms, room, game, window } = winningRoom(t)
    const advance = t.mock.method(rooms, 'advance')
    if (action === '最后一人离桌') rooms.leave(room.players[0])
    else rooms.dispose()
    assert.equal(rooms.rooms.size, 0)
    t.mock.timers.tick(2000)
    assert.equal(advance.mock.callCount(), 0)
    rooms.advance(room, window)
    assert.equal(game.phase, 'win')
    assert.deepEqual(game.wall, [25, 26])
  })
}
