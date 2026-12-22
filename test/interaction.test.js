import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createServer } from '../server/index.js'

const phrase = (code, key = 'nice') => ({ type: 'interact', code, kind: 'phrase', key })
const prop = (code, target, key = 'egg') => ({ type: 'interact', code, kind: 'prop', key, target })

// Read every message in order, including unexpected extra states or replayed interactions.
async function service(t, timings) {
  const server = createServer({ timings })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const clients = []
  t.after(async () => {
    for (const ws of clients) ws.terminate()
    await new Promise(resolve => server.close(resolve))
  })
  return async token => {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws')
    clients.push(ws)
    const messages = on(ws, 'message')
    const send = message => ws.send(JSON.stringify(message))
    async function next(type) {
      const { value } = await messages.next()
      const msg = JSON.parse(value[0])
      assert.equal(msg.type, type, JSON.stringify(msg))
      return msg
    }
    async function drained() {
      send({ type: 'ping' })
      await next('pong')
    }
    await once(ws, 'open')
    send({ type: 'hello', token })
    const welcome = await next('welcome')
    const initial = await next('state')
    return { ws, send, next, drained, token: welcome.token, initial }
  }
}

test('只向当前桌每位在线玩家各广播一次，不影响回合和倒计时，拒绝离线目标', { timeout: 5000 }, async t => {
  const connect = await service(t)
  const [a, b, c, d, other] = await Promise.all(Array.from({ length: 5 }, () => connect()))
  const table = [a, b, c, d]
  a.send({ type: 'create' })
  const { code } = await a.next('state')
  a.send(phrase(code))
  await a.next('error')
  let states
  for (let i = 1; i < 4; i++) {
    table[i].send({ type: 'join', code })
    states = await Promise.all(table.slice(0, i + 1).map(p => p.next('state')))
  }
  other.send({ type: 'practice', variant: 'changsha' })
  const outside = await other.next('state')
  other.send(phrase(code))
  await other.next('error')
  a.send(prop(outside.code, 1))
  await a.next('error')
  for (const [from, request] of [[1, phrase(code)], [3, prop(code, 0)]]) {
    table[from].send(request)
    for (const p of table) assert.deepEqual(await p.next('interact'), { ...request, from })
  }
  await Promise.all([...table, other].map(p => p.drained()))
  b.ws.close()
  for (const i of [0, 2, 3]) {
    const snapshot = await table[i].next('state')
    assert.equal(snapshot.players[1].online, false)
    for (const field of ['game', 'deadline', 'id']) assert.deepEqual(snapshot[field], states[i][field])
  }
  a.send(prop(code, 1))
  await a.next('error')
  a.send(phrase(code, 'wait'))
  for (const p of [a, c, d]) assert.deepEqual(await p.next('interact'), { ...phrase(code, 'wait'), from: 0 })
  const back = await connect(b.token)
  assert.deepEqual(back.initial.game, states[1].game)
  await back.drained()
})

test('拒绝伪造座位、自由文本、错误内容和目标，允许对练习电脑使用道具', { timeout: 5000 }, async t => {
  const connect = await service(t)
  const player = await connect()
  player.send(phrase('123456'))
  await player.next('error')
  player.send({ type: 'practice', variant: 'hongzhong' })
  const { code } = await player.next('state')
  const valid = phrase(code)
  for (const request of [
    { ...valid, from: 3 }, { ...valid, seat: 1 }, { ...valid, text: '任意内容' },
    { ...valid, kind: 'chat' }, { ...valid, target: 3 }, { ...valid, code: Number(code) },
    phrase(code, 'egg'), phrase(code, ['wait']), phrase(code, '__proto__'), prop(code, 1, 'hurry'),
    ...[0, -1, 4, 1.5, '1', null, undefined].map(target => prop(code, target)),
  ]) {
    player.send(request)
    await player.next('error')
  }
  player.send(prop(code, 2, 'tomato'))
  assert.deepEqual(await player.next('interact'), { ...prop(code, 2, 'tomato'), from: 0 })
  await player.drained()
})

test('语录和道具共用会话的 3 秒间隔，重连和换桌仍生效', { timeout: 5000 }, async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const connect = await service(t)
  const player = await connect()
  player.send({ type: 'practice', variant: 'changsha' })
  const { code } = await player.next('state')
  player.send(phrase(code, 'luck'))
  assert.deepEqual(await player.next('interact'), { ...phrase(code, 'luck'), from: 0 })
  const back = await connect(player.token)
  back.send(prop(code, 1))
  await back.next('error')
  back.send({ type: 'leave', screen: 'game', code })
  await back.next('state')
  back.send({ type: 'practice', variant: 'hongzhong' })
  const { code: fresh } = await back.next('state')
  now += 2999
  back.send(phrase(fresh))
  await back.next('error')
  now++
  for (const request of [prop(fresh, 3, 'flower'), phrase(fresh, 'hurry'), phrase(fresh, 'thanks'), phrase(fresh, 'again')]) {
    back.send(request)
    assert.deepEqual(await back.next('interact'), { ...request, from: 0 })
    now += 3000
  }
  await back.drained()
})

test('结算时拒绝互动', { timeout: 5000 }, async t => {
  const connect = await service(t, { turn: 3, claim: 3, bot: 2, win: 5 })
  const p = await connect()
  p.send({ type: 'practice', variant: 'hongzhong' })
  let state
  do { state = await p.next('state') } while (state.game.phase !== 'over')
  p.send(phrase(state.code))
  await p.next('error')
  await p.drained()
})
