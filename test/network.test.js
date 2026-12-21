import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'

// Drive the public WebSocket protocol without inspecting any server-side state.
async function service(t, timings) {
  const server = createServer({ timings })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const sockets = []
  const host = '127.0.0.1:' + server.address().port
  const url = 'ws://' + host + '/ws'
  const origin = 'http://' + host
  t.after(async () => {
    for (const ws of sockets) ws.terminate()
    await new Promise(resolve => server.close(resolve))
  })

  async function connect(name, token) {
    const ws = new WebSocket(url, { origin })
    sockets.push(ws)
    const inbox = []
    const send = (type, fields) => ws.send(JSON.stringify({ type, ...fields }))
    ws.on('message', data => inbox.push(JSON.parse(data)))
    function next(type, check = () => true) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          ws.off('message', receive)
          reject(new Error(name + ' 等待 ' + type + ' 超时，最新消息 ' + JSON.stringify(inbox.at(-1))))
        }, 5000)
        function receive() {
          while (inbox.length) {
            const msg = inbox.shift()
            if (msg.type !== type || !check(msg)) continue
            clearTimeout(timer)
            ws.off('message', receive)
            resolve(msg)
            break
          }
        }
        ws.on('message', receive)
        receive()
      })
    }
    const state = (screen, check = () => true) => next('state', s => s.screen === screen && check(s))
    await once(ws, 'open')
    send('hello', { name, token })
    const welcome = await next('welcome')
    return { ws, send, next, state, token: welcome.token }
  }
  const group = n => Promise.all(Array.from({ length: n }, (_, i) => connect('牌友' + i)))
  return { connect, group, url, origin }
}

test('健康检查、静态资源白名单及跨站 WebSocket 拒绝', async t => {
  const { origin, url } = await service(t)
  const get = path => fetch(origin + path)
  assert.deepEqual(await (await get('/healthz')).json(), { ok: true })
  const page = await fetch(origin + '/?room=123456', { method: 'HEAD' })
  assert.match(page.headers.get('content-type'), /text\/html/)
  const cached = await fetch(origin + '/', { headers: { 'If-None-Match': page.headers.get('etag') } })
  assert.equal(cached.status, 304)
  for (const file of ['three.module.js', 'three.core.js', 'RoundedBoxGeometry.js']) {
    const res = await get('/vendor/' + file + '?v=1')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /javascript/)
    await res.body.cancel()
  }
  for (const path of ['/server/index.js', '/package.json', '/..%2fserver%2findex.js', '/..%5cserver%5cindex.js']) {
    assert.equal((await get(path)).status, 404)
  }
  const ws = new WebSocket(url, { origin: 'https://other.example' })
  assert.match((await once(ws, 'error'))[0].message, /403/)
})

function exchange(hand) {
  const suit = [0, 1, 2].map(s => hand.filter(v => Math.floor(v / 9) === s))
  return { type: 'exchange', tiles: suit.find(group => group.length >= 3).slice(0, 3) }
}

test('好友房只收四人，隔离暗手、并行选择及行动权限', async t => {
  const { group } = await service(t)
  const [a, b, c, d, outside] = await group(5)
  const table = [a, b, c, d]
  a.send('create')
  const { code } = await a.state('room')
  assert.match(code, /^\d{6}$/)
  for (const [i, p] of table.entries()) {
    if (!i) continue
    p.send('join', { code })
    if (i < 3) await p.state('room')
  }
  const snapshots = await Promise.all(table.map(p => p.state('game')))
  assert.equal(new Set(snapshots.map(s => s.id)).size, 1)
  for (const [seat, s] of snapshots.entries()) {
    assert.equal(s.code, code)
    assert.equal(s.variant, 'sichuan')
    assert.equal(s.seat, seat)
    assert.equal(s.game.phase, 'exchange')
    assert.equal(s.game.hand.length, seat ? 13 : 14)
    assert.deepEqual(s.players, snapshots[0].players)
    assert.deepEqual(s.game.players.map(p => p.count), [14, 13, 13, 13])
    assert.doesNotMatch(JSON.stringify(s), /"(token|wall|choice|direction)":/)
    assert.equal(JSON.stringify(s).match(/"hand":/g).length, 1)
  }
  outside.send('join', { code })
  assert.match((await outside.next('error')).message, /满/)
  a.send('leave', { code, screen: 'room' })
  assert.match((await a.next('error')).message, /重新确认/)
  a.send('again', { code, round: 1, ready: true })
  await a.next('error')
  const { id, deadline } = snapshots[0]
  const action = exchange(snapshots[0].game.hand)
  a.send('act', { id, action })
  a.send('act', { id, action })
  const hidden = await b.state('game')
  assert.equal(hidden.game.players[0].ready, true)
  assert.equal(hidden.id, id)
  assert.equal(hidden.deadline, deadline)
  assert.doesNotMatch(JSON.stringify(hidden), /"(choice|tiles)":/)
  await a.next('error')
  for (let i = 1; i < 4; i++) table[i].send('act', { id, action: exchange(snapshots[i].game.hand) })
  const lack = await a.state('game', s => s.game.phase === 'lack')
  a.send('act', { id, action: { type: 'lack', suit: 0 } })
  assert.match((await a.next('error')).message, /过期/)
  for (const p of table) p.send('act', { id: lack.id, action: { type: 'lack', suit: 1 } })
  const turn = await a.state('game', s => s.game.phase === 'turn')
  const play = { id: turn.id, action: { type: 'discard', tile: turn.game.options.discard[0] } }
  b.send('act', { ...play, seat: 0 })
  await b.next('error')
  b.send('act', play)
  await b.next('error')
  a.send('act', play)
  const updated = await a.state('game', s => s.id !== turn.id)
  assert.deepEqual(updated.game.players[0].discards, [play.action.tile])
  a.send('act', play)
  await a.next('error')
})

test('取消、断线、重复请求以及迟到的取消不会破坏真人队列', async t => {
  const { group } = await service(t)
  const [a, b, c, d, e, f, stranger] = await group(7)
  for (const [i, p] of [a, b, c].entries()) {
    p.send('match')
    assert.equal((await p.state('queue', s => s.count === i + 1)).variant, 'sichuan')
  }
  a.send('match')
  await a.next('error')
  c.send('cancel')
  await c.state('lobby')
  b.ws.close()
  await a.state('queue', s => s.count === 1)
  for (const p of [d, e, f]) p.send('match')
  const games = await Promise.all([a, d, e, f].map(p => p.state('game')))
  assert.equal(new Set(games.map(s => s.code)).size, 1)
  assert.deepEqual(games[0].players.map(p => p.name).sort(), ['牌友0', '牌友3', '牌友4', '牌友5'])
  assert.ok(games[0].players.every(p => !p.bot && p.online))
  assert.equal(games[0].mode, 'match')
  f.send('cancel')
  await f.next('error')
  stranger.send('join', { code: games[0].code })
  await stranger.next('error')
  a.send('leave', { code: games[0].code, screen: 'game' })
  await a.state('lobby')
  assert.equal((await f.state('game')).players[0].bot, true)
})

test('八人并发匹配只产生两个互斥的四人桌', async t => {
  const { group } = await service(t)
  const users = await group(8)
  for (const p of users) p.send('match')
  const games = await Promise.all(users.map(p => p.state('game')))
  assert.equal(new Set(games.map(s => s.code)).size, 2)
  assert.equal(new Set(games.map(s => s.code + ':' + s.seat)).size, 8)
})

test('只在省略玩法时默认四川，非法玩法不会占位或入队', async t => {
  const { connect } = await service(t)
  const p = await connect('新人')
  for (const type of ['create', 'practice', 'match']) {
    for (const variant of ['', null, 1, ['sichuan'], 'Changsha', '__proto__']) {
      p.send(type, { variant })
      assert.match((await p.next('error')).message, /玩法/)
    }
  }
  p.send('create')
  assert.equal((await p.state('room')).variant, 'sichuan')
})

test('三种玩法交错入队，人数独立统计且同玩法满四人才分桌', async t => {
  const { group } = await service(t)
  const users = await group(12)
  const variants = ['sichuan', 'changsha', 'hongzhong']
  for (let i = 0; i < 9; i++) {
    const variant = variants[i % 3]
    users[i].send('match', { variant })
    const state = await users[i].state('queue')
    assert.equal(state.variant, variant)
    assert.equal(state.count, Math.floor(i / 3) + 1)
  }
  users[0].send('match', { variant: 'changsha' })
  await users[0].next('error')
  users[1].send('cancel')
  await users[1].state('lobby')
  users[1].send('match', { variant: 'changsha' })
  assert.equal((await users[1].state('queue')).count, 3)
  for (let i = 9; i < 12; i++) users[i].send('match', { variant: variants[i % 3] })
  const tables = await Promise.all(users.map(p => p.state('game')))
  assert.equal(new Set(tables.map(s => s.code)).size, 3)
  for (const [i, s] of tables.entries()) {
    assert.equal(s.variant, variants[i % 3])
    assert.equal(s.game.variant, s.variant)
    assert.equal(s.code, tables[i % 3].code)
    assert.ok(s.players.every(p => p.online && !p.bot))
  }
})

test('刷新接管旧连接，掉线恢复同一座位、手牌和期限', async t => {
  const { connect } = await service(t, { bot: 5000 })
  const p = await connect('小明')
  p.send('practice', { variant: 'hongzhong' })
  const game = await p.state('game')
  const closed = once(p.ws, 'close')
  const refreshed = await connect('改名', p.token)
  assert.equal((await closed)[0], 4001)
  const first = await refreshed.state('game')
  assert.equal(first.name, '小明')
  assert.equal(first.code, game.code)
  refreshed.ws.close()
  await once(refreshed.ws, 'close')
  const resumed = await connect('另一个设备', p.token)
  const latest = await resumed.state('game')
  assert.equal(latest.variant, 'hongzhong')
  assert.equal(latest.seat, game.seat)
  assert.equal(latest.deadline, game.deadline)
  assert.equal(latest.id, game.id)
  assert.deepEqual(latest.game.hand, game.game.hand)
  const other = await connect('外人', 'unknown')
  await other.state('lobby')
  assert.notEqual(other.token, 'unknown')
})

test('离线宽限期结束后释放等待席位并注销旧会话', async t => {
  const { connect } = await service(t, { grace: 60 })
  const a = await connect('甲')
  const b = await connect('乙')
  a.send('create')
  const { code } = await a.state('room')
  b.send('join', { code })
  await b.state('room')
  b.ws.terminate()
  await a.state('room', s => s.players[1]?.online === false)
  await a.state('room', s => s.players.length === 1)
  const back = await connect('乙', b.token)
  assert.notEqual(back.token, b.token)
  await back.state('lobby')
})

test('好友房等待离线牌友恢复后才开局，开局后离线超时由电脑接手', async t => {
  const { group, connect } = await service(t, { grace: 400, bot: 10 })
  const [a, b, c, d] = await group(4)
  a.send('create')
  const { code } = await a.state('room')
  b.send('join', { code })
  await b.state('room')
  b.ws.terminate()
  await a.state('room', s => s.players[1]?.online === false)
  c.send('join', { code })
  d.send('join', { code })
  await a.state('room', s => s.players.length === 4)
  const back = await connect('乙', b.token)
  const start = await back.state('game')
  assert.equal(start.seat, 1)
  assert.ok(start.players.every(m => !m.bot && m.online))
  back.ws.terminate()
  const takeover = await a.state('game', s => s.players[1].bot && s.game.players[1].ready)
  assert.equal(takeover.deadline, start.deadline)
})

test('人机练习无操作可自动结算，再练一局换桌后可退出', async t => {
  const { connect } = await service(t, { bot: 2, exchange: 20, lack: 20, turn: 3, claim: 3 })
  const p = await connect('练习')
  p.send('practice')
  const start = await p.state('game')
  assert.equal(start.mode, 'practice')
  assert.equal(start.variant, 'sichuan')
  assert.deepEqual(start.players.map(m => m.bot), [false, true, true, true])
  const end = await p.state('game', s => s.game.phase === 'over')
  assert.equal(end.game.players.reduce((total, m) => total + m.score, 0), 0)
  assert.equal(end.deadline, null)
  p.send('again', { code: end.code })
  const restart = await p.state('game')
  assert.notEqual(restart.code, end.code)
  assert.equal(restart.mode, 'practice')
  assert.equal(restart.variant, 'sichuan')
  assert.equal(restart.game.phase, 'exchange')
  p.send('leave', { code: restart.code, screen: 'game' })
  await p.state('lobby')
})

test('湖南练习桌直接摸打，连接对应牌墙且再练一局保留玩法', async t => {
  const { connect } = await service(t, { bot: 2, turn: 5, claim: 3 })
  async function practice(variant, remaining) {
    const p = await connect(variant)
    p.send('practice', { variant })
    const first = await p.state('game')
    assert.equal(first.variant, variant)
    assert.equal(first.game.phase, 'turn')
    assert.equal(first.game.remaining, remaining)
    assert.equal(first.game.hand.length, 14)
    assert.equal(first.game.players.some(m => 'hand' in m), false)
    const end = await p.state('game', s => s.game.phase === 'over')
    assert.equal(end.game.players.reduce((sum, m) => sum + m.score, 0), 0)
    p.send('again', { code: end.code, variant: 'sichuan' })
    const next = await p.state('game')
    assert.notEqual(next.code, end.code)
    assert.equal(next.variant, variant)
    assert.equal(next.game.phase, 'turn')
    assert.equal(next.game.remaining, remaining)
  }
  await Promise.all([practice('changsha', 55), practice('hongzhong', 59)])
})

test('重复再次匹配和迟到的离桌请求不会误退新桌或取消排队', async t => {
  const { group } = await service(t, { exchange: 10, lack: 10, turn: 3, claim: 3 })
  const [a, b, c, d, e, f, g] = await group(7)
  for (const p of [a, b, c, d]) p.send('match', { variant: 'hongzhong' })
  const { code, round } = await a.state('game', s => s.game.phase === 'over')
  for (const p of [e, f, g]) p.send('match', { variant: 'hongzhong' })
  await g.state('queue', s => s.count === 3)
  a.send('rematch', { code, round })
  a.send('rematch', { code, round })
  a.send('leave', { code, round, screen: 'game' })
  const restart = await a.state('game')
  assert.notEqual(restart.code, code)
  assert.equal(restart.round, 1)
  assert.equal(restart.mode, 'match')
  assert.equal(restart.variant, 'hongzhong')
  await a.next('error')
  await a.next('error')
  const stillPlaying = await a.state('game')
  assert.equal(stillPlaying.code, restart.code)
  assert.ok(stillPlaying.players.every(p => !p.bot))
  b.send('rematch', { code, round })
  b.send('leave', { code, round, screen: 'game' })
  b.send('rematch', { code, round })
  assert.equal((await b.state('queue', s => s.count === 1)).variant, 'hongzhong')
  await b.next('error')
  await b.next('error')
  c.send('rematch', { code, round })
  await b.state('queue', s => s.count === 2)
})

async function startTable(group, mode = 'private', variant = 'sichuan') {
  const table = await group(4)
  let code
  for (const [i, p] of table.entries()) {
    if (mode === 'match') {
      p.send('match', { variant })
      if (i < 3) await p.state('queue')
    } else {
      if (i === 0) p.send('create', { variant })
      else p.send('join', { code, variant: 'hongzhong' })
      if (i < 3) code = (await p.state('room')).code
    }
  }
  const first = await Promise.all(table.map(p => p.state('game')))
  for (const [seat, s] of first.entries()) {
    assert.equal(s.seat, seat)
    assert.equal(s.round, 1)
    assert.equal(s.variant, variant)
    assert.ok(s.players.every(m => m.trustee === false && m.nextReady === false))
  }
  return { table, first, ref: { code: first[0].code, round: 1 } }
}

async function rejected(p, type, fields) {
  p.send(type, fields)
  await p.next('error')
}

test('主动托管只作用于自己，重连保留、接管不延时、服务端在截止前代行', async t => {
  const { group, connect } = await service(t, { bot: 1200, exchange: 30000 })
  const { table: [a, b], first: [s], ref } = await startTable(group)
  const enable = { ...ref, enabled: true }
  for (const bad of [{ seat: 1 }, { code: '000000' }, { round: 2 }, { round: undefined }, { enabled: 1 }]) {
    await rejected(a, 'trustee', { ...enable, ...bad })
  }
  const action = { id: s.id, action: exchange(s.game.hand) }
  a.send('trustee', enable)
  const auto = await a.state('game')
  assert.equal(auto.game.options, null)
  const peer = await b.state('game')
  assert.deepEqual(peer.players.map(m => m.trustee), [true, false, false, false])
  assert.deepEqual(peer.game.options, { exchange: true })
  await rejected(a, 'act', action)
  a.ws.terminate()
  await b.state('game', state => !state.players[0].online)
  const back = await connect('回来', a.token)
  const resumed = await back.state('game')
  assert.equal(resumed.players[0].trustee, true)
  assert.equal(resumed.game.options, null)
  back.send('trustee', { ...ref, enabled: false })
  const manual = await back.state('game')
  assert.equal(manual.players[0].trustee, false)
  assert.deepEqual(manual.game.options, s.game.options)
  for (const state of [auto, resumed, manual]) {
    assert.equal(state.deadline, s.deadline)
    assert.equal(state.id, s.id)
  }
  back.send('act', action)
  await back.state('game', state => state.game.players[0].ready)
  b.send('trustee', enable)
  const acted = await back.state('game', state => state.game.players[1].ready)
  assert.ok(acted.now < s.deadline)
  assert.equal(acted.id, s.id)
  assert.equal(acted.deadline, s.deadline)
  assert.equal(acted.players[1].trustee, true)
  b.send('leave', { ...ref, screen: 'game' })
  await b.state('lobby')
  b.send('practice')
  assert.equal((await b.state('game')).players[0].trustee, false)
})

// Speed up only the automatic seats. A new hand cannot advance on its own
// during the checks below, even on slower machines.
async function settled(t, mode = 'private', timings = {}) {
  const { group, connect } = await service(t, { bot: 3, ...timings })
  const setup = await startTable(group, mode, mode === 'private' ? 'changsha' : 'sichuan')
  const { table, ref } = setup
  for (const p of table) p.send('trustee', { ...ref, enabled: true })
  const ends = await Promise.all(table.map(p => p.state('game', s => s.game.phase === 'over')))
  for (const s of ends) assert.ok(s.players.every(m => m.trustee === false && m.nextReady === false))
  return { ...setup, connect, ready: { ...ref, ready: true } }
}

function checkNewHand(s, old) {
  assert.equal(s.round, old.round + 1)
  assert.equal(s.code, old.code)
  assert.equal(s.mode, old.mode)
  assert.equal(s.variant, old.variant)
  assert.notEqual(s.id, old.id)
  assert.equal(s.game.phase, old.game.phase)
  assert.equal(s.game.logs.length, 1)
  assert.equal(s.game.call, null)
  assert.ok(s.players.every((m, i) => m.online && m.bot === old.players[i].bot && m.trustee === false && m.nextReady === false))
  assert.ok(s.game.players.every(m => m.score === 0 && !m.won && !m.discards.length && !m.melds.length))
}

for (const mode of ['private', 'match']) {
  test(mode + ' 桌可取消准备，四人确认后原位续局一次，上一局的迟到操作失效', async t => {
    const { table, first, ref, ready } = await settled(t, mode)
    const [a, b, c, d] = table
    await rejected(a, 'trustee', { ...ref, enabled: true })
    await rejected(a, 'again', { ...ready, code: '000000' })
    await rejected(a, 'again', { ...ready, ready: 1 })
    await rejected(a, 'again', { ...ready, round: 0 })
    await rejected(a, 'again', { ...ready, seat: 1 })
    if (mode === 'private') await rejected(a, 'rematch', ref)
    a.send('again', ready)
    await a.state('game', s => s.players[0].nextReady)
    a.send('again', { ...ref, ready: false })
    await a.state('game', s => !s.players[0].nextReady)
    for (const p of [b, c, d]) p.send('again', ready)
    const waiting = await a.state('game', s => s.players.slice(1).every(m => m.nextReady))
    assert.equal(waiting.game.phase, 'over')
    assert.equal(waiting.players[0].nextReady, false)
    a.send('again', ready)
    a.send('again', ready)
    const next = await Promise.all(table.map(p => p.state('game', s => s.round === 2)))
    for (const [i, s] of next.entries()) {
      checkNewHand(s, first[i])
      assert.equal(s.seat, first[i].seat)
      assert.deepEqual(s.players, first[i].players)
    }
    await a.next('error')
    await rejected(a, 'trustee', { ...ref, enabled: true })
    const { hand, options } = next[0].game
    await rejected(a, 'interact', { ...ref, kind: 'phrase', key: 'nice' })
    c.send('interact', { code: ref.code, round: 2, kind: 'phrase', key: 'nice' })
    assert.equal((await b.next('interact')).from, 2)
    const action = options.exchange ? exchange(hand) : { type: 'discard', tile: options.discard[0] }
    await rejected(a, 'act', { id: first[0].id, action })
    a.send('act', { id: next[0].id, action })
    await b.state('game', s => s.game.players[0].ready || s.game.players[0].discards.length === 1)
    await rejected(a, 'leave', { ...ref, screen: 'game' })
    await rejected(a, 'leave', { code: ref.code, screen: 'game' })
    a.send('leave', { code: ref.code, round: 2, screen: 'game' })
    await a.state('lobby')
  })
}

test('全员准备但有人短暂离线时仍保留原桌，待最后一人重连才发牌', async t => {
  const { table: [a, b, c, d], first, ready, connect } = await settled(t)
  d.send('again', ready)
  await a.state('game', s => s.players[3].nextReady)
  d.ws.terminate()
  await a.state('game', s => !s.players[3].online)
  for (const p of [a, b, c]) p.send('again', ready)
  const waiting = await a.state('game', s => s.players.every(m => m.nextReady))
  assert.equal(waiting.round, 1)
  assert.equal(waiting.game.phase, 'over')
  assert.equal(waiting.players[3].bot, false)
  const back = await connect('回来', d.token)
  const next = await back.state('game', s => s.round === 2)
  checkNewHand(next, first[3])
  assert.equal(next.seat, 3)
  assert.deepEqual(next.players, first[3].players)
})

test('好友永久离桌后，其余真人都准备才回原房号等待，新人补齐后开局', async t => {
  const { table: [a, b, c, d], first, ref, ready, connect } = await settled(t)
  d.send('leave', { ...ref, screen: 'game' })
  await d.state('lobby')
  a.send('again', ready)
  b.send('again', ready)
  const pending = await a.state('game', s => s.players[0].nextReady && s.players[1].nextReady)
  assert.equal(pending.game.phase, 'over')
  c.send('again', ready)
  const waiting = await a.state('room')
  assert.equal(waiting.code, ref.code)
  assert.equal(waiting.round, 2)
  assert.deepEqual(waiting.players, first[0].players.slice(0, 3))
  await rejected(a, 'leave', { ...ref, screen: 'room' })
  await rejected(a, 'leave', { code: ref.code, round: 2, screen: 'game' })
  const newcomer = await connect('新牌友')
  newcomer.send('join', { code: ref.code })
  for (const p of [a, b, c, newcomer]) {
    const start = await p.state('game', s => s.round === 2)
    checkNewHand(start, first[0])
    assert.equal(start.players[3].name, '新牌友')
  }
})

test('好友结算有人掉线，重连期限到后其余已准备者可在原号等候补位', async t => {
  const { table: [a, b, c, d], ref, ready, connect } = await settled(t, 'private', { grace: 180 })
  for (const p of [a, b, c]) p.send('again', ready)
  await a.state('game', s => s.players.slice(0, 3).every(m => m.nextReady))
  d.ws.terminate()
  const offline = await a.state('game', s => !s.players[3].online)
  assert.equal(offline.round, 1)
  assert.equal(offline.game.phase, 'over')
  const waiting = await a.state('room')
  assert.equal(waiting.code, ref.code)
  assert.equal(waiting.round, 2)
  assert.equal(waiting.players.length, 3)
  assert.ok(waiting.players.every(p => !p.bot && !p.nextReady))
  const expired = await connect('回来', d.token)
  assert.notEqual(expired.token, d.token)
  await expired.state('lobby')
})

async function friends(a, b, variant = 'sichuan') {
  a.send('create', { variant })
  const { code, round, hostSeat } = await a.state('room')
  assert.equal(hostSeat, 0)
  b.send('join', { code })
  const room = await b.state('room')
  assert.equal(room.hostSeat, 0)
  assert.equal(room.players.length, 2)
  return { code, round }
}

test('好友房断线保留房主与真人座位，主动离开后移交给在线真人', async t => {
  const { group, connect } = await service(t)
  const [a, b, c] = await group(3)
  const ref = await friends(a, b)
  a.ws.terminate()
  const offline = await b.state('room', s => !s.players[0].online)
  assert.equal(offline.hostSeat, 0)
  const host = await connect('回来', a.token)
  assert.equal((await host.state('room')).hostSeat, 0)
  b.ws.terminate()
  await host.state('room', s => !s.players[1].online)
  await rejected(host, 'fillBots', ref)
  c.send('join', { code: ref.code })
  await c.state('room')
  host.send('leave', { ...ref, screen: 'room' })
  await host.state('lobby')
  const next = await c.state('room')
  assert.equal(next.hostSeat, next.seat)
  const back = await connect('回来', b.token)
  assert.equal((await back.state('room')).hostSeat, next.seat)
  host.send('join', { code: ref.code })
  assert.equal((await host.state('room')).hostSeat, next.seat)
  await rejected(host, 'fillBots', ref)
  c.send('fillBots', ref)
  assert.equal((await back.state('game')).hostSeat, next.seat)
})

test('留在房间的牌友都离线时，先重进的老房主不会夺回权限', async t => {
  const { group, connect } = await service(t)
  const [a, b] = await group(2)
  const ref = await friends(a, b)
  b.ws.terminate()
  await a.state('room', s => s.players.length === 2 && !s.players[1].online)
  a.send('leave', { ...ref, screen: 'room' })
  await a.state('lobby')
  a.send('join', { code: ref.code })
  assert.equal((await a.state('room')).hostSeat, -1)
  const back = await connect('回来', b.token)
  const restored = await back.state('room')
  assert.equal(restored.hostSeat, restored.seat)
  await rejected(a, 'fillBots', ref)
  back.send('fillBots', ref)
  assert.equal((await a.state('game')).hostSeat, restored.seat)
})

test('房主重连超时后可由新房主补齐，最后一名真人离开即销房', async t => {
  const { group } = await service(t, { grace: 80 })
  const [a, b, c, d] = await group(4)
  const ref = await friends(a, b)
  a.ws.terminate()
  const alone = await b.state('room', s => s.players.length === 1)
  assert.equal(alone.hostSeat, alone.seat)
  await rejected(b, 'fillBots', ref)
  c.send('join', { code: ref.code })
  await c.state('room')
  b.send('fillBots', ref)
  await b.state('game')
  d.send('join', { code: ref.code })
  const full = await d.next('error')
  for (const p of [b, c]) {
    p.send('leave', { ...ref, screen: 'game' })
    await p.state('lobby')
  }
  d.send('join', { code: ref.code })
  assert.notEqual((await d.next('error')).message, full.message)
})

test('补齐拒绝伪造、越权与重复请求，按第三人和第四人实际入座顺序发牌', async t => {
  const { group } = await service(t)
  const [a, b, c, d] = await group(4)
  const ref = await friends(a, b)
  await rejected(b, 'fillBots', ref)
  await rejected(a, 'waitFriends', ref)
  for (const bad of [{ code: '000000' }, { round: undefined }, { round: 2 }, { seat: 0 }, { count: 2 }]) {
    await rejected(a, 'fillBots', { ...ref, ...bad })
  }
  c.send('join', { code: ref.code })
  await c.state('room')
  a.send('fillBots', ref)
  a.send('fillBots', ref)
  const start = await c.state('game')
  assert.deepEqual(start.players.map(p => p.bot), [false, false, false, true])
  assert.equal(start.players[3].filler, true)
  assert.equal((await a.state('game')).id, start.id)
  await a.next('error')
  await rejected(d, 'join', { code: ref.code })
  const full = await startTable(group)
  await rejected(full.table[0], 'fillBots', full.ref)
  assert.ok(full.first[0].players.every(m => !m.bot))
})

test('匹配队列、真人匹配桌和练习桌都不接受房主操作', async t => {
  const { group } = await service(t)
  const [a, b, c, d, e] = await group(5)
  for (const p of [a, b, c]) p.send('match')
  await a.state('queue', s => s.count === 3)
  await rejected(a, 'fillBots', { code: '123456', round: 1 })
  d.send('match')
  e.send('practice')
  for (const p of [a, e]) {
    const { code, round, players } = await p.state('game')
    assert.equal(players.filter(m => m.bot).length, p === a ? 0 : 3)
    assert.ok(players.every(m => !m.filler))
    for (const type of ['fillBots', 'waitFriends']) await rejected(p, type, { code, round })
  }
})

async function finishHand(humans, ref) {
  for (const p of humans) p.send('trustee', { ...ref, enabled: true })
  return Promise.all(humans.map(p => p.state('game', s => s.game.phase === 'over')))
}

for (const variant of ['sichuan', 'changsha', 'hongzhong']) {
  test(variant + ' 双人好友房补两位电脑，取消等朋友后仅真人确认即可原位续局', async t => {
    const { group } = await service(t, { bot: 3 })
    const [a, b] = await group(2)
    const ref = await friends(a, b, variant)
    a.send('fillBots', ref)
    const start = await a.state('game')
    assert.equal(start.game.variant, variant)
    assert.deepEqual(start.players.map(m => m.bot), [false, false, true, true])
    assert.ok(start.players.slice(2).every(m => m.filler && m.online))
    assert.equal(JSON.stringify(start).match(/"hand":/g).length, 1)
    assert.doesNotMatch(JSON.stringify(start), /"(token|wall|choice)":/)
    await rejected(a, 'waitFriends', ref)
    await finishHand([a, b], ref)
    await rejected(b, 'waitFriends', ref)
    await rejected(a, 'waitFriends', { code: ref.code })
    await rejected(a, 'waitFriends', { ...ref, seat: 0 })
    a.send('waitFriends', ref)
    const pending = await b.state('game')
    assert.equal(pending.waitFriends, true)
    assert.equal(pending.players[0].nextReady, true)
    assert.equal(pending.game.phase, 'over')
    a.send('again', { ...ref, ready: false })
    const canceled = await b.state('game')
    assert.equal(canceled.waitFriends, false)
    assert.equal(canceled.players[0].nextReady, false)
    b.send('again', ref)
    await a.state('game', s => s.players[1].nextReady)
    a.send('again', ref)
    const next = await a.state('game')
    checkNewHand(next, start)
    assert.deepEqual(next.players, start.players)
  })
}

test('等朋友在全员准备后腾位，原号重新补齐，有真人退桌时临时代打和补位电脑都离开', async t => {
  const { group } = await service(t, { bot: 3 })
  const [a, b, c] = await group(3)
  const ref = await friends(a, b)
  a.send('fillBots', ref)
  await a.state('game')
  await finishHand([a, b], ref)
  a.send('waitFriends', ref)
  await b.state('game', s => s.waitFriends)
  await rejected(c, 'join', { code: ref.code })
  b.send('again', ref)
  const room = await a.state('room')
  assert.equal(room.code, ref.code)
  assert.equal(room.round, 2)
  assert.equal(room.waitFriends, false)
  assert.equal(room.players.length, 2)
  await rejected(a, 'fillBots', ref)
  c.send('join', { code: ref.code })
  await c.state('room')
  const second = { code: room.code, round: room.round }
  a.send('fillBots', second)
  const next = await c.state('game')
  assert.equal(next.players[3].filler, true)
  await finishHand([a, b, c], second)
  await rejected(a, 'waitFriends', ref)
  a.send('leave', { ...second, screen: 'game' })
  const result = await b.state('game')
  assert.equal(result.hostSeat, 1)
  assert.ok(result.players[0].bot && !result.players[0].filler)
  assert.equal(result.players[3].filler, true)
  for (const p of [b, c]) p.send('again', second)
  const waiting = await b.state('room')
  assert.equal(waiting.code, ref.code)
  assert.equal(waiting.round, 3)
  assert.equal(waiting.hostSeat, waiting.seat)
  assert.deepEqual(waiting.players.map(p => p.name), ['牌友1', '牌友2'])
})

test('好友房等待时房主可切换玩法，凑齐四人按新玩法发牌', async t => {
  const { group, connect } = await service(t)
  const [a, b, c] = await group(3)
  const ref = await friends(a, b, 'changsha')
  c.send('join', { code: ref.code })
  await c.state('room')
  await rejected(b, 'revariant', { ...ref, variant: 'hongzhong' })
  await rejected(a, 'revariant', { ...ref, variant: 'chess' })
  await rejected(a, 'revariant', { ...ref, variant: 'hongzhong', seat: 2 })
  a.send('revariant', { ...ref, variant: 'hongzhong' })
  const switched = await b.state('room', s => s.variant === 'hongzhong')
  assert.equal(switched.code, ref.code)
  assert.equal(switched.round, 1)
  a.send('revariant', { ...ref, variant: 'hongzhong' })
  assert.equal((await a.state('room')).variant, 'hongzhong')
  const d = await connect('牌友3')
  d.send('join', { code: ref.code })
  const starts = await Promise.all([a, b, c, d].map(p => p.state('game')))
  for (const [seat, s] of starts.entries()) {
    assert.equal(s.seat, seat)
    assert.equal(s.variant, 'hongzhong')
    assert.equal(s.game.variant, 'hongzhong')
    assert.equal(s.game.phase, 'turn')
    assert.equal(s.game.remaining, 59)
    assert.equal(s.game.logs[0], '东家坐庄，先出牌')
  }
  await rejected(a, 'revariant', { ...ref, variant: 'sichuan' })
})

test('结算时房主切换玩法，原位续局按新玩法开局且旧请求失效', async t => {
  const { table, ref, ready } = await settled(t, 'private')
  const [a, b, c, d] = table
  await rejected(b, 'revariant', { ...ref, variant: 'sichuan' })
  a.send('revariant', { ...ref, variant: 'sichuan' })
  const ends = await Promise.all(table.map(p => p.state('game', s => s.variant === 'sichuan')))
  for (const s of ends) assert.equal(s.game.phase, 'over')
  await rejected(a, 'revariant', { code: ref.code, round: 2, variant: 'hongzhong' })
  await rejected(a, 'revariant', { ...ref, variant: 'chess' })
  await rejected(a, 'revariant', { ...ref, variant: 'hongzhong', seat: 0 })
  for (const p of table) p.send('again', ready)
  const next = await Promise.all(table.map(p => p.state('game', s => s.round === 2)))
  for (const [i, s] of next.entries()) {
    assert.equal(s.seat, i)
    assert.equal(s.code, ref.code)
    assert.equal(s.variant, 'sichuan')
    assert.equal(s.game.variant, 'sichuan')
    assert.equal(s.game.phase, 'exchange')
    assert.equal(s.game.remaining, 55)
    assert.equal(s.game.logs[0], '东家坐庄，请选三张同花色的牌')
    assert.deepEqual(s.players, ends[i].players)
  }
  await rejected(a, 'revariant', { ...ref, variant: 'hongzhong' })
})

test('匹配桌与练习桌不接受切换玩法', async t => {
  const { group } = await service(t)
  const { table, ref } = await startTable(group, 'match', 'sichuan')
  await rejected(table[0], 'revariant', { ...ref, variant: 'changsha' })
  const [p] = await group(1)
  p.send('practice', { variant: 'sichuan' })
  const s = await p.state('game')
  await rejected(p, 'revariant', { code: s.code, round: s.round, variant: 'changsha' })
})
