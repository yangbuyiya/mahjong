// node scripts/win-check.js [--screenshots | --frames]
// Only this local test server controls the deal. The UI receives normal WebSocket states.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { act, view, createGame, resumeWin } from '../server/game.js'

const screens = process.argv.includes('--screenshots')
const frames = process.argv.includes('--frames')
const out = '.tmp/wins'
const five = 4
const scenarios = [
  {id:'panda',type:'zimo',winners:[1]},
  {id:'bomb',type:'hu',winners:[3],skin:'spring'},
  {id:'rob',type:'qiangganghu',winners:[2]},
  {id:'fox',type:'zimo',winners:[0],variant:'changsha',skin:'spring'},
  {id:'double',type:'hu',winners:[1,2]},
  {id:'triple',type:'hu',winners:[1,2,3],skin:'spring'},
  {id:'intercept',type:'qiangganghu',winners:[1,3],variant:'changsha'},
  {id:'silent',type:'hu',winners:[1,2],simple:true},
  {id:'opening',type:'zimo',variant:'hongzhong',winners:[0],simple:true}
]

function deal({variant='sichuan',type,winners,id}) {
  const g = createGame(variant)
  const self = type==='zimo', rob = type==='qiangganghu'
  g.phase = 'turn'
  g.turn = self ? winners[0] : 0
  g.drawn = id==='opening' ? null : five
  const wait = rob ? [0,1,2,3,5,7,7,9,10,11,12,13,14] : [0,1,2,4,6,7,8,9,10,11,12,13,14]
  for(const [i,p] of g.players.entries()) {
    p.hand = winners.includes(i) ? [...wait] : []
    if(id==='observer' && (i===1 || i===2)) p.hand.splice(3,1,15+i)
    if (g.turn===i) p.hand.push(five)
    if (variant==='sichuan') p.lack = i===0&&!self ? 1 : 2
  }
  if (id==='silent') g.players[2].hand = [0,0,1,1,4,6,6,9,9,12,12,13,13]
  if (rob) g.players[0].melds.push({type:'peng',tile:five})
  // Deal only available copies. A robbing hand waits on the middle of a run.
  const wall = Array.from({length:variant==='hongzhong'?112:108},(_,i)=>i%(variant==='hongzhong'?28:27))
  const reserved = id==='observer' ? [17,16] : []
  for (const v of [...g.players.flatMap(p=>p.hand),...(rob?[4,4,4]:[]),...reserved]) {
    assert.ok(wall.includes(v))
    wall.splice(wall.indexOf(v),1)
  }
  for (const [i,p] of g.players.entries()) {
    if (!winners.includes(i)) {
      const n = 13+(g.turn===i?1:0)-p.melds.length*3
      while (p.hand.length<n) {
        const index = wall.findIndex(t=>t!==five && (i!==g.turn || Math.floor(t/9)!==p.lack))
        assert.notEqual(index,-1)
        p.hand.push(wall.splice(index,1)[0])
      }
      p.hand.sort((a,b)=>a-b)
    }
    if(id!=='opening') for (let d=0;d<6;d++) p.discards.push(wall.splice((d*7+i*3)%wall.length,1)[0])
  }
  g.wall = wall.concat(reserved)
  return g
}

function win(g,{type,winners}) {
  if(type!=='zimo') act(g,0,{type:type==='hu'?'discard':'gang',tile:five})
  for(const seat of winners) act(g,seat,{type:'hu'})
  for(let i=0;i<4;i++) if(view(g,i).options?.pass) act(g,i,{type:'pass'})
  assert.equal(g.phase,'win')
  assert.equal(g.win.type,type)
  assert.deepEqual(g.win.winners,winners)
}

const enter = Rooms.prototype.enter
let table, rooms, current, frameNumber = 0
Rooms.prototype.enter = function(room,players) {
  rooms = this
  table = room
  table.game = deal(current)
  enter.call(this,room,players)
}

async function run(browser,url,scene) {
  current = scene
  const {id,variant='sichuan',skin='classic',winners,type,simple=false} = scene
  const page = await browser.newPage({viewport:{width:1280,height:720}})
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',e=>{if(e.type()==='error'||e.text().includes('胡牌特效不可用')) errors.push(e.text())})
  page.setDefaultTimeout(6000)
  await page.addInitScript(prefs=>Object.assign(localStorage,prefs),
    {variant,skin,voice:'off',sound:'off',name:'青竹',winDisplay:simple?'simple':'3d'})
  const requests = []
  page.on('request',req=>{if(req.url().includes('/win/effects/'))requests.push(req.url())})
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.click('[data-do=practice]')
  await page.waitForSelector('#hand .tile')
  if(skin==='spring')await page.waitForSelector('body[data-skin=spring] #board canvas')
  if(!simple) {
    await page.waitForFunction(()=>performance.getEntriesByType('resource').some(e=>e.name.endsWith('/effects/plush.js')))
    await page.evaluate(()=>import('/win/effects/index.js').then(()=>{}))
  }
  // Frame sampling includes the real board and DOM. Suspend only the test server's timer.
  const time = Date.now()
  await page.clock.install({time})
  await page.clock.pauseAt(time+1000)
  win(table.game,scene)
  rooms.refresh(table)
  clearTimeout(table.timer)
  const panel = page.locator('#win-panel')
  await panel.waitFor()
  const {from,tile,deltas} = table.game.win
  if (id==='silent') assert.deepEqual(deltas,[-5,1,4,0])
  assert.equal(await panel.locator('.win-title').innerText(),winners.length>1?'一炮多响':
    tile===null?'起手自摸':{hu:'胡牌',zimo:'自摸',qiangganghu:'抢杠胡'}[type])
  assert.equal(await panel.locator('.win-stage').isVisible(),!simple,errors.join(','))
  assert.equal(await panel.locator('.win-tile').count(),tile===null?0:1)
  if(tile!==null)assert.equal(await panel.locator('.win-tile').textContent(),'五万')
  const name = i=>'东南西北'[i]+table.players[i].name
  assert.deepEqual(await panel.locator('.win-players .win-player').allTextContents(),winners.map(name))
  assert.equal(await panel.locator('.win-source').count(),from===null?0:1)
  if(from!==null)assert.equal((await panel.locator('.win-source').textContent()).trim(),
    name(from)+(type==='hu'?'点炮':'被抢杠'))
  if(type==='qiangganghu')assert.match(await panel.innerText(),/抢杠胡/)
  assert.deepEqual(await panel.locator('.win-scores b').allTextContents(),deltas.map(n=>n>0?'+'+n:String(n)))
  assert.deepEqual(await page.locator('.win-seat').evaluateAll(els=>els.map(el=>+el.dataset.seat)),winners)
  assert.equal(await page.locator('#timer,#controls button,#results > *').count(),0)
  if(simple) assert.equal(requests.length,0)
  await page.evaluate(()=>document.getAnimations().filter(a=>a.animationName==='win-arrive').forEach(a=>a.pause()))
  let last = 0
  const stops = frames&&!simple ? Array.from({length:50},(_,i)=>i*40) : [200,760,1170,1550,1850]
  for(const at of stops) {
    if (at>last) await page.clock.fastForward(at-last)
    last = at
    const snap = screens && [200,760,1170,1550].includes(at)
    if (snap || frames&&!simple) {
      await page.evaluate(ms=>document.getAnimations().filter(a=>a.animationName==='win-arrive')
        .forEach(a=>{a.currentTime=ms}),at)
      const file = snap?id+'-'+at:String(frameNumber++).padStart(4,'0')
      await page.screenshot({path:out+'/'+file+'.jpg',quality:92})
    }
  }
  resumeWin(table.game)
  rooms.refresh(table)
  await panel.waitFor({state:'hidden'})
  assert.equal(await page.locator('.win-seat').count(),0)
  if(table.game.phase==='over')await page.locator('#results > *').first().waitFor()
  else await page.locator('#timer').waitFor()
  assert.deepEqual(errors,[])
  console.log(id, '→',table.game.phase)
  await page.close()
}

// Production clock, no pause or manual resume. The first winner watches the other two.
async function watchBloodBattle(browser,url) {
  current = {id:'observer',type:'zimo',winners:[0,1,2]}
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(6000)
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.click('[data-do=practice]')
  await page.waitForFunction(()=>performance.getEntriesByType('resource').some(e=>e.name.endsWith('/effects/plush.js')))
  await page.evaluate(()=>import('/win/effects/index.js').then(()=>{}))
  for(const i of [0,1,2]){
    assert.equal(table.game.turn,i)
    act(table.game,i,{type:'hu'})
    rooms.refresh(table)
    const stop = table.winWindow.endsAt
    const stage = page.locator('#win-panel.animated .win-stage')
    await stage.waitFor()
    assert.equal(await page.locator('.win-seat').getAttribute('data-seat'),String(i))
    assert.equal(await page.locator('.seat small').filter({hasText:'已胡'}).count(),i+1)
    assert.equal(await page.locator('#results .rank').count(),0)
    const same = await stage.elementHandle()
    rooms.refresh(table)
    await page.waitForTimeout(100)
    assert.ok(await same.evaluate(el=>el.isConnected))
    if(i===1){
      await page.reload()
      await page.waitForSelector('#win-panel:not(.animated) .win-title')
      assert.equal(await page.locator('.win-tile').innerText(),'八筒')
    }
    assert.equal(table.winWindow.endsAt,stop)
    await page.locator('#win-panel').waitFor({state:'hidden'})
    assert.ok(Date.now()>=stop)
    if(i<2) {
      assert.equal(table.game.phase,'turn')
      await page.waitForSelector('#timer')
      await page.waitForFunction(()=>performance.getEntriesByType('resource').some(e=>e.name.endsWith('/effects/plush.js')))
    }
  }
  await page.waitForSelector('#results .rank')
  assert.deepEqual(errors,[])
  console.log('✓ 实时 3 次胡牌、已胡观战、重复快照、刷新恢复静态信息、最后一批后结算')
  await page.close()
}

let browser
const server = createServer({timings:{bot:90000,claim:90000,turn:90000}})
try {
  if(screens||frames)await mkdir(out,{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  const url = 'http://127.0.0.1:'+server.address().port
  for(const scene of scenarios)await run(browser,url,scene)
  await watchBloodBattle(browser,url)
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
