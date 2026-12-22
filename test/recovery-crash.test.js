import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { on, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'

// Kill a real process while its sockets and database are still open. The child
// exposes only a random loopback port, never the in-memory room or its secrets.
async function start(dbPath) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createServer } from './server/index.js'
    process.once('disconnect', () => process.exit(1))
    const timings = { bot:60000, turn:60000, exchange:60000, lack:60000, claim:60000, grace:60000 }
    const server = createServer({ dbPath:process.argv[1], timings })
    server.listen(0, '127.0.0.1', () => process.send(server.address().port))
  `, dbPath], {
    cwd:new URL('../',import.meta.url), windowsHide:true,
    env:{SystemRoot:process.env.SystemRoot}, stdio:['ignore','ignore','inherit','ipc'],
  })
  const exited = once(child,'exit')
  const port = await Promise.race([
    once(child,'message').then(([value])=>value),
    exited.then(()=>{throw Error('游戏进程启动失败')}),
  ])
  return {
    async crash() {
      assert.ok(child.kill('SIGKILL'))
      await exited
    },
    connect: token => connect('127.0.0.1:'+port,token),
  }
}

async function connect(host, token) {
  const ws = new WebSocket('ws://'+host+'/ws',{origin:'http://'+host})
  const messages = on(ws,'message',{close:['close']})
  const send = (type,fields) => ws.send(JSON.stringify({type,...fields}))
  async function next(type,check=()=>true) {
    for (;;) {
      const {value,done} = await messages.next()
      assert.ok(!done, '收到 '+type+' 前连接已关闭')
      const msg = JSON.parse(value[0])
      if (msg.type==='error' && type!=='error') throw Error(msg.message)
      if (msg.type===type && check(msg)) return msg
    }
  }
  await once(ws,'open')
  send('hello',{name:'同名游客',token})
  const welcome = await next('welcome')
  return {token:welcome.token,restored:welcome.restored,send,next,state:check=>next('state',check)}
}

function exchange(hand) {
  const suits = [0,1,2].map(suit=>hand.filter(tile=>Math.floor(tile/9)===suit))
  return {type:'exchange',tiles:suits.find(tiles=>tiles.length>=3).slice(0,3)}
}

async function recover(server,player,before) {
  const client = await server.connect(player.token)
  assert.equal(client.restored,true)
  const after = await client.state()
  for (const key of ['screen','code','mode','variant','round','seat','hostSeat','series','game']) {
    assert.deepEqual(after[key],before[key],key+' 未恢复')
  }
  assert.doesNotMatch(JSON.stringify(after), /"(token|tokenHash|uid|wall|choice|direction|roster)":/)
  if (after.game) {
    assert.equal(JSON.stringify(after).match(/"hand":/g).length,1)
    assert.notEqual(after.id,before.id)
    assert.equal(after.players[after.seat].trustee,false)
  }
  return {client,after}
}

test('强制结束进程后恢复三模式、未决选择和好友房，排队游客回大厅', {timeout:20000}, async t=>{
  const dir = mkdtempSync(join(tmpdir(),'mahjong-crash-'))
  const dbPath = join(dir,'game.sqlite')
  let server
  t.after(async()=>{
    if (server) await server.crash()
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  server = await start(dbPath)
  const group = () => Promise.all(Array.from({length:4},()=>server.connect()))
  const friends = await group()
  friends[0].send('create')
  const {code} = await friends[0].state(s=>s.screen==='room')
  for (const p of friends.slice(1)) {
    p.send('join',{code})
    await p.state(s=>s.code===code)
  }
  const deal = await friends[0].state(s=>s.screen==='game')
  friends[0].send('act',{id:deal.id,action:exchange(deal.game.hand)})
  const partial = await Promise.all(friends.map(p=>p.state(s=>s.game?.players[0].ready)))
  assert.equal(partial[0].game.phase,'exchange')
  assert.equal(partial[0].game.options,null)

  const match = await group()
  for (const p of match) p.send('match',{variant:'changsha'})
  const matched = await Promise.all(match.map(p=>p.state(s=>s.screen==='game')))
  const practice = await server.connect()
  practice.send('practice',{variant:'hongzhong'})
  const turn = await practice.state(s=>s.screen==='game')
  const action = {type:'discard',tile:turn.game.options.discard[0]}
  practice.send('act',{id:turn.id,action})
  const played = await practice.state(s=>s.id!==turn.id)
  const queue = await server.connect()
  queue.send('match')
  await queue.state(s=>s.screen==='queue')
  const waiting = await server.connect()
  waiting.send('create')
  const room = await waiting.state(s=>s.screen==='room')
  waiting.send('configureSeries',{code:room.code,round:1,length:8,seconds:15})
  const configured = await waiting.state(s=>s.series?.length===8)

  await server.crash()
  server = undefined
  server = await start(dbPath)
  const rejoined = await Promise.all(friends.map((p,i)=>recover(server,p,partial[i])))
  await Promise.all(match.map((p,i)=>recover(server,p,matched[i])))
  const solo = await recover(server,practice,played)
  assert.deepEqual(solo.after.game.players[0].discards,[action.tile])
  await recover(server,waiting,configured)
  const outside = await server.connect(queue.token)
  assert.ok(!outside.restored)
  assert.equal((await outside.state()).screen,'lobby')
  outside.send('match')
  assert.equal((await outside.state()).count,1)

  // Even an otherwise legal choice must be rejected with the pre-crash ID.
  const second = rejoined[1].client
  second.send('act',{id:partial[1].id,action:exchange(partial[1].game.hand)})
  assert.match((await second.next('error')).message,/过期/)

  // The confirmed choice is already locked. Only the other three need to act.
  const [{client:host,after}] = rejoined
  host.send('act',{id:after.id,action:exchange(after.game.hand)})
  await host.next('error')
  for (const seat of rejoined.slice(1)) {
    seat.client.send('act',{id:seat.after.id,action:exchange(seat.after.game.hand)})
  }
  const lack = await host.state(s=>s.game.phase==='lack')
  assert.equal(lack.game.options.lack,true)
})
