// A private TURN endpoint that deliberately never answers. Both browsers
// share a host and could connect directly if any retry weakened the policy.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createSocket } from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const sink=createSocket('udp4')
let packets=0,browser,server
const errors=[],signals=[],state=new Map()
try {
  sink.on('message',()=>packets++)
  sink.bind(0,'127.0.0.1')
  await once(sink,'listening')
  server=createServer({voice:{
    origin:'http://127.0.0.1',policy:'relay',turnSecret:randomBytes(32).toString('hex'),
    turnUrls:['turn:127.0.0.1:'+sink.address().port+'?transport=udp'],
  },timings:{turn:120000,exchange:120000,bot:120000}})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser=await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const players=await Promise.all([0,1].map(async()=>{
    const p=await browser.newPage({viewport:{width:844,height:390}})
    p.setDefaultTimeout(12000)
    p.on('pageerror',e=>errors.push(e.message))
    p.on('websocket',ws=>{
      ws.on('framesent',({payload})=>{
        const {type,sdp,candidate}=JSON.parse(payload)
        if (!['ice','offer','answer'].includes(type)) return
        signals.push({type,leak:/typ (?:host|srflx|prflx)/.test(sdp??candidate.candidate)})
      })
      ws.on('framereceived',({payload})=>{
        const msg=JSON.parse(payload)
        if(msg.type==='state') state.set(p,msg)
      })
    })
    await p.addInitScript(()=>{
      Object.assign(localStorage,{music:'off',sound:'off',voice:'off',variant:'sichuan'})
      window.connections=[]
      const Base=RTCPeerConnection
      window.RTCPeerConnection=class extends Base {
        constructor(...args) {super(...args);connections.push(this)}
      }
    })
    await p.goto('http://127.0.0.1:'+server.address().port)
    await p.waitForSelector('#net.online')
    return p
  }))
  const [a,b]=players
  await a.click('[data-do=create]')
  const code=await a.innerText('#digits')
  await b.click('[data-do=join]')
  await b.fill('#code',code)
  await b.click('[data-action=join] button')
  await Promise.all(players.map(async p=>{
    await p.click('[data-vc=toggle]')
    assert.match(await p.innerText('.vc-route'),/中转/)
    await p.click('[data-vc=join]')
    await p.waitForSelector('#voice-chat[data-status=joined]')
    await p.waitForFunction(()=>connections.length===1)
  }))
  // Exercise failure/retry without waiting for OS network timeouts.
  for(let i=0;i<3;i++){
    await a.waitForTimeout(1100)
    for (const p of players) await p.evaluate(()=>{
      for(const pc of connections) if (pc.signalingState!=='closed') {
        Object.defineProperty(pc,'connectionState',{value:'failed',configurable:true})
        pc.onconnectionstatechange()
      }
    })
    await a.waitForTimeout(1900)
  }
  for(const p of players) {
    await p.waitForSelector('[data-vc=retry]')
    assert.ok(await p.evaluate(()=>connections.every(pc=>
      pc.getConfiguration().iceTransportPolicy==='relay' && !['connected','completed'].includes(pc.iceConnectionState))))
    await p.click('[data-vc=close]')
  }
  assert.ok(packets>0,'TURN endpoint was never contacted')
  assert.ok(signals.some(x=>x.type==='offer'))
  assert.ok(signals.every(x=>!x.leak))
  await a.click('[data-do=fillBots]')
  await a.click('#modal [type=submit]')
  await a.click('[data-do=hint]')
  await a.click('[data-do=exchange]')
  await a.locator('#controls .hint').filter({hasText:'已确认'}).waitFor()
  assert.equal(state.get(b).screen,'game')
  assert.deepEqual(errors,[])
  console.log('✓ 强制中转不可达及重试均未退回直连，双方仍可开局及换牌')
} finally {
  await browser?.close()
  if (server) await new Promise(resolve=>server.close(resolve))
  sink.close()
}
