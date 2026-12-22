// node scripts/meld-check.js [--screenshots]
// A local, fixed deal drives the real engine and WebSocket in Chrome.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { act, createGame, view } from '../server/game.js'

const screens = process.argv.includes('--screenshots')
const out = '.tmp/meld-check'
const labels = { chi:'吃', peng:'碰', gang:'明杠', anGang:'暗杠', buGang:'补杠' }
const cases = [
  { id:'chi', meld:'chi', seat:1, variant:'changsha' },
  { id:'peng', meld:'peng', seat:2, skin:'spring', size:[844,390] },
  { id:'gang', meld:'gang', seat:3 },
  { id:'spring-gang', meld:'gang', seat:0, skin:'spring', size:[568,320] },
  { id:'anGang', meld:'anGang', seat:0, size:[568,320] },
  { id:'buGang', meld:'buGang', seat:2, skin:'spring' },
  { id:'portrait-buGang', meld:'buGang', seat:2, size:[390,844] },
  { id:'simple', meld:'peng', seat:1, simple:true, size:[568,320] },
  { id:'reduced', meld:'gang', seat:3, size:[844,390] },
  { id:'discard', meld:'peng', seat:0, size:[844,390] },
  { id:'win', meld:'anGang', seat:0 },
  { id:'rob', meld:'buGang', seat:0 },
]

const five = 4
const onDiscard = meld => ['chi','peng','gang'].includes(meld)
function deal({ variant='sichuan', meld, seat }) {
  const g = createGame(variant)
  g.phase = 'turn'
  g.turn = onDiscard(meld) ? (seat+3)%4 : seat
  const actor = g.players[seat]
  for (const p of g.players) {
    p.hand = []
    if (variant==='sichuan') p.lack = 2
  }
  if (onDiscard(meld)) {
    g.players[g.turn].hand = [five]
    actor.hand = meld==='chi' ? [2,3] : Array(meld==='peng'?2:3).fill(five)
  } else if (meld==='anGang') {
    actor.hand = [4,4,4,4,1,2,5,6,7,9,10,11,13,13] // the replacement draw wins on 一万
  } else {
    // Upgrade the first of two melds. A player can rob the kong, so nothing
    // should appear until their response is resolved.
    actor.melds = [{type:'peng',tile:five}, {type:'peng',tile:16}]
    actor.hand = [five]
    g.players[seat+1].hand = [0,1,2,3,5,7,7,9,10,11,12,13,14]
  }
  const wall = Array.from({length:108}, (_,i)=>i%27)
  const reserve = meld==='anGang' ? [0] : []
  for (const tile of [...reserve, ...g.players.flatMap(p=>p.hand.concat(p.melds.flatMap(m=>Array(3).fill(m.tile))))]) {
    assert.ok(wall.includes(tile))
    wall.splice(wall.indexOf(tile),1)
  }
  for (const [i,p] of g.players.entries()) {
    const count = 13 + Number(i===g.turn) - p.melds.length*3
    while (p.hand.length<count) {
      const index = wall.findIndex(t=>t!==five && (i!==g.turn || t<18))
      assert.notEqual(index,-1)
      p.hand.push(wall.splice(index,1)[0])
    }
    p.hand.sort((a,b)=>a-b)
  }
  g.wall = wall.concat(reserve)
  return g
}

let rooms, table, current
const enter = Rooms.prototype.enter
Rooms.prototype.enter = function(room, players) {
  rooms = this
  table = room
  room.game = deal(current)
  enter.call(this,room,players)
}

// Each state redraws the seat list, even when the server repeats the same id.
async function snapshot(page, trigger) {
  const old = await page.locator('#seats .seat').first().elementHandle()
  if (trigger) await trigger()
  else rooms.refresh(table)
  await old.waitForElementState('hidden',{timeout:5000})
  await old.dispose()
}

async function press(page,selector) {
  const button = page.locator(selector).first()
  await button.waitFor()
  assert.ok(await button.isEnabled(),selector)
  const {x,y} = await button.evaluate(el=>{
    const r = el.getBoundingClientRect()
    const x = r.x+r.width/2, y = r.y+r.height/2
    if (!el.contains(document.elementFromPoint(x,y))) throw Error('按钮被遮挡 '+el.dataset.do)
    return {x,y}
  })
  await page.mouse.click(x,y)
}

async function perform(page, {meld, seat, id}) {
  const g = table.game
  const cue = page.locator('#meld-cue')
  if (onDiscard(meld)) {
    act(g,g.turn,{type:'discard',tile:five})
    await snapshot(page)
    assert.equal(g.phase,'claim')
    assert.ok(await cue.isHidden())
    for (let i=0;i<4;i++) {
      if (i!==seat && view(g,i).options?.pass) act(g,i,{type:'pass'})
    }
    if (id==='spring-gang') return snapshot(page,()=>press(page,'#controls [data-do=gang]'))
    act(g,seat,{type:meld,tile:meld==='chi'?2:five})
  } else {
    act(g,seat,{type:'gang',tile:five})
    if (meld==='buGang') {
      await snapshot(page)
      assert.equal(g.phase,'claim')
      assert.ok(await cue.isHidden())
      act(g,seat+1,{type:id==='rob'?'hu':'pass'})
    }
  }
  await snapshot(page)
}

async function checkLayout(cue,id) {
  const blocked = await cue.evaluate(el=>{
    el.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=180})
    const hit = (a,b) => a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom
    const visible = elements => [...elements].filter(e=>e.getClientRects().length)
    const marks = visible(el.querySelectorAll('.meld-mark,.meld-mark b,.meld-caption'))
    const targets = visible(document.querySelectorAll('#timer,#table button'))
    return targets.filter(t=>marks.some(m=>hit(t.getBoundingClientRect(),m.getBoundingClientRect())))
      .map(t=>t.id || t.dataset.do)
  })
  assert.deepEqual(blocked,[],id+' 提示遮挡计时或按钮 '+blocked.join(', '))
}

async function run(browser,url,scenario) {
  current = scenario
  const {id, meld, seat, variant='sichuan', skin='classic', simple=false, size=[1280,720]} = scenario
  const [width,height] = size
  const animated = !simple && id!=='reduced'
  const page = await browser.newPage({viewport:{width,height}, reducedMotion:id==='reduced'?'reduce':'no-preference'})
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', e=>errors.push(e.message))
  await page.addInitScript(prefs=>Object.assign(localStorage,prefs),
    {variant,skin,name:'青竹',music:'off',sound:'off',voice:'off',winDisplay:simple?'simple':'3d'})
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.click('[data-do=practice]')
  await page.waitForSelector('#hand .tile')
  await page.waitForSelector('#board[data-renderer=webgl] canvas')
  await page.waitForLoadState('networkidle')
  const cue = page.locator('#meld-cue')
  await cue.evaluate(async el=>{
    const T = await import('three')
    window.moving = 0
    // The table's first mesh group holds the tiles. Count only lifted, face-up pieces.
    T.Scene.prototype.onBeforeRender = function(){
      if(el.hidden)return
      const tiles = this.children.find(node=>node.isGroup).children
      window.moving = tiles.filter(piece=>piece.children[0].rotation.x < -Math.PI/2-.001).length
    }
    window.cueStarts = 0
    new MutationObserver(changes=>{
      for (const c of changes) if (c.oldValue!==null && !el.hidden) window.cueStarts++
    }).observe(el,{attributeFilter:['hidden'],attributeOldValue:true})
  })
  // Keep the browser clock exact for the 500 ms boundary. The room's server
  // clock and WebSocket continue to run normally.
  const time = Date.now()
  await page.clock.install({time})
  await page.clock.pauseAt(time+1000)
  await perform(page,scenario)
  if (id!=='rob') {
    const g = table.game
    assert.equal(g.phase,'turn')
    assert.equal(g.turn,seat)
    assert.ok(view(g,seat).options.discard)
    assert.ok(await page.locator('#timer').isVisible())
    assert.ok(await cue.isVisible(), id)
    assert.equal(await cue.getAttribute('data-meld'),meld)
    assert.equal(await cue.getAttribute('data-seat'),String(seat))
    assert.equal(await cue.locator('.meld-label').textContent(),labels[meld])
    assert.equal(await cue.evaluate(el=>el.classList.contains('animated')),animated)
    assert.equal(await cue.locator('.meld-mark').isVisible(),animated)
    assert.equal(await cue.locator('.meld-mark svg').count(),Number(animated))
    const counts = {chi:3,peng:3,gang:4,anGang:4,buGang:1}
    assert.equal(await page.evaluate(()=>window.moving),animated?counts[meld]:0)
    assert.equal(await cue.evaluate(el=>getComputedStyle(el).pointerEvents),'none')
    const deadline = table.deadline
    await page.clock.fastForward(180)
    await snapshot(page)
    assert.equal(table.deadline,deadline)
    if (id==='spring-gang') {
      await press(page,'#hand .tile:not(:disabled)')
      await page.waitForSelector('#controls [data-do=discard]')
    }
    await checkLayout(cue,id)
    if (screens) await page.screenshot({path:out+'/'+id+'.png'})
    if (id==='discard') {
      await press(page,'#hand .tile:not(:disabled)')
      await snapshot(page,()=>press(page,'#controls [data-do=discard]'))
      assert.equal(g.call.type,'discard')
    } else if (id==='win') {
      await snapshot(page,()=>press(page,'#controls [data-do=hu]'))
      assert.equal(g.win.type,'zimo')
    } else {
      await page.clock.fastForward(319)
      assert.ok(await cue.isVisible(),'499 ms 前提示消失')
      assert.equal(await page.evaluate(()=>window.moving),0,'副露未恢复到桌面')
      await page.clock.fastForward(1)
    }
  }
  assert.ok(await cue.evaluate(el=>el.hidden),id+' 提示未让位或未到期收起')
  if (id==='rob' || id==='win') {
    assert.equal(table.game.win.type,id==='rob'?'qiangganghu':'zimo')
    assert.ok(await page.locator('#win-panel').isVisible())
  }
  await snapshot(page)
  assert.ok(await cue.isHidden())
  assert.equal(await page.evaluate(()=>window.cueStarts),id==='rob'?0:1)
  if (id==='buGang') {
    await page.clock.resume()
    await page.reload()
    await page.waitForSelector('#hand .tile')
    assert.ok(await cue.isHidden(),'刷新重播了补杠')
  }
  assert.deepEqual(errors,[])
  await page.close()
  console.log('✓',id,labels[meld],width+'×'+height)
}

const server = createServer({timings:{turn:90000,claim:90000,bot:90000,win:90000}})
let browser
try {
  if (screens) await mkdir(out,{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  const url = 'http://127.0.0.1:'+server.address().port
  for (const scenario of cases) await run(browser,url,scenario)
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
