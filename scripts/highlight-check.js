// node scripts/highlight-check.js [--screenshots]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { createGame } from '../server/game.js'
import { Rooms } from '../server/rooms.js'

const errors = []
const server = createServer({timings:{turn:90000,claim:90000,bot:90000}})
const enter = Rooms.prototype.enter
let browser, table, rooms

// Four copies of 一万 are accounted for in hand, in a chow and in the last discard.
Rooms.prototype.enter = function(room, players) {
  rooms = this
  table = room
  const g = room.game = createGame('changsha')
  g.players[0].hand = [0,0,1,3,5,8,9,10,11,12,14,15,16,26]
  g.players[0].discards = [1]
  g.players[1].melds = [{type:'chi',tile:0}]
  g.players[2].melds = [{type:'peng',tile:5}]
  g.players[3].discards = [0]
  g.last = {seat:3,tile:0}
  g.drawn = 26
  g.wall = Array.from({length:108},(_,i) => i%27)
  for (const t of [...g.players[0].hand,1,0,1,2,5,5,5,0]) {
    assert.ok(g.wall.includes(t))
    g.wall.splice(g.wall.indexOf(t),1)
  }
  for (const i of [1,2,3]) g.players[i].hand = g.wall.splice(0,i===3?13:10)
  enter.call(this,room,players)
}

// Observe actual face textures and colors on the test page, without a production debug API.
async function observe(renderer) {
  const {face} = await import('/tiles.js')
  const tile = texture => [0,1,5].find(t => texture === face(t)) ?? -1
  const same = '#66deff'
  window.report = { frames:0, matches:[], ids:[] }
  if (renderer === 'webgl') {
    const {Scene} = await import('three')
    Scene.prototype.onBeforeRender = function() {
      const pieces = this.children.find(node => node.isGroup).children
      report.frames++
      report.ids = pieces.map(piece => piece.id)
      report.matches = []
      for (const piece of pieces) {
        const [body,,faceMesh] = piece.children[0].children
        if ('#'+body.material.color.getHexString() === same) report.matches.push(tile(faceMesh?.material.map.image))
      }
    }
  } else {
    const ctx = CanvasRenderingContext2D.prototype
    const translate = ctx.translate, drawImage = ctx.drawImage
    ctx.translate = function(x,y) {
      // The first transform of each fresh board frame moves the origin to its center.
      if (this.canvas.parentElement?.id === 'board' && x === this.canvas.width/2 && y === this.canvas.height/2) {
        report.frames++
        report.matches = []
      }
      translate.call(this,x,y)
    }
    ctx.drawImage = function(image,...args) {
      if (this.canvas.parentElement?.id === 'board' && this.fillStyle === same) report.matches.push(tile(image))
      drawImage.call(this,image,...args)
    }
  }
}

async function check(url, renderer) {
  const page = await browser.newPage({viewport:{width:844,height:390},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  page.setDefaultTimeout(10000)
  const actions = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('websocket', ws => ws.on('framesent', ({payload}) => {
    const data = JSON.parse(payload)
    if (data.type === 'act') actions.push(data.action)
  }))
  await page.addInitScript(() => Object.assign(localStorage, {variant:'changsha',voice:'off',sound:'off'}))
  if (renderer === 'canvas') await page.route('**/vendor/three.module.js', route => route.abort())
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.evaluate(observe,renderer)
  const report = () => page.evaluate(() => window.report)
  const hand = page.locator('#hand')
  const pick = index => hand.locator('[data-index="'+index+'"]').tap()
  async function expect(matches, up, same = 0) {
    assert.deepEqual((await report()).matches,matches)
    assert.equal(await hand.locator('.same').count(),same)
    if (same) {
      assert.equal(await hand.locator('.same').getAttribute('data-tile'),'0')
      assert.ok(await hand.locator('.same img').evaluate(img=>parseFloat(getComputedStyle(img).outlineWidth)>0))
    }
    assert.deepEqual(await hand.locator('[aria-pressed=true]').evaluateAll(nodes => nodes.map(el=>el.dataset.index)),
      up === null ? [] : [String(up)])
  }
  // Select before the WebGL renderer mounts. The first frame must use the local choice.
  const gate = Promise.withResolvers()
  if (renderer === 'webgl') await page.route('**/vendor/RoundedBoxGeometry.js', async route => {
    await gate.promise
    await route.continue()
  })
  try {
    await page.tap('[data-do=practice]')
    if (renderer === 'webgl') await pick(0)
  } finally {
    gate.resolve()
  }
  await page.waitForSelector('#board[data-renderer='+renderer+'] canvas')
  const deadline = table.deadline
  const timer = await page.locator('#timer').elementHandle()
  if (renderer === 'canvas') await pick(0)
  await expect([0,0],0,1)
  const selected = await report()
  await pick(1)
  await expect([0,0],1,1)
  assert.equal((await report()).frames,selected.frames,'切换同值牌不应重绘')
  await pick(2)
  await expect([1,1],2)
  await pick(4)
  await expect([5,5,5],4)
  await pick(3)
  await expect([],3)
  await pick(0)
  assert.deepEqual((await report()).ids,selected.ids,'不应重建 WebGL 牌组')
  rooms.refresh(table)
  for (const skin of ['classic','spring']) {
    if (skin === 'spring') {
      await page.tap('[data-do=settings]')
      await page.tap('[data-settings-tab=skin]')
      await page.tap('[data-skin-choice=spring]')
      await page.waitForSelector('body[data-skin=spring] #board canvas')
      await page.tap('#modal [data-do=close]')
    }
    for (const [width,height] of [[390,844],[568,320]]) {
      const before = await report()
      await page.setViewportSize({width,height})
      await page.waitForFunction(n => window.report.frames>n,before.frames)
      await expect([0,0],0,1)
      if (process.argv.includes('--screenshots')) await page.screenshot({
        path:'.tmp/highlight/'+[renderer,skin,width].join('-')+'.png', animations:'disabled',
      })
    }
  }
  await page.tap('[data-do=trustee]')
  await page.waitForSelector('[data-do=takeover]')
  await expect([],null)
  await page.tap('[data-do=takeover]')
  await page.waitForSelector('#hand button:enabled')
  await expect([],null)
  assert.ok(await timer.evaluate(node => node.isConnected))
  assert.equal(table.deadline,deadline)
  await pick(0)
  await expect([0,0],0,1)
  assert.deepEqual(actions,[])
  await pick(0)
  await page.waitForSelector('#hand button:enabled',{state:'hidden'})
  await expect([],null)
  assert.deepEqual(actions,[{type:'discard',tile:0}])
  await page.close()
  console.log('✓ '+renderer+' 同值手牌、弃牌与吃碰，换肤转屏、托管清理及二次确认')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  for (const renderer of ['webgl','canvas']) await check('http://127.0.0.1:'+server.address().port,renderer)
  assert.deepEqual(errors,[])
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
