// node scripts/guidance-check.js [--screenshots]
// Only this process fixes the deal. Both turns and statements use the actual room protocol.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { createGame } from '../server/game.js'

const screenshots = process.argv.includes('--screenshots')
const enter = Rooms.prototype.enter
const errors = []
let browser
Rooms.prototype.enter = function(room,players) {
  const g = room.game = createGame(room.variant)
  g.phase = 'turn'
  if (room.variant === 'sichuan') {
    for (const p of g.players) p.lack = 2
    g.players[0].hand = [0,1,3,4,5,6,7,8,9,10,11,12,12,17]
    g.drawn = 17
    g.players[1].discards = [2,2,17]
  } else {
    g.players[0].hand = [0,1,2,6,7,8,9,10,11,12,13,14,4,4]
    g.drawn = 4
    g.wall.splice(-2,2,0,27)
  }
  enter.call(this,room,players)
}

async function snapshot(page, file) {
  if (screenshots) await page.screenshot({path:'.tmp/guidance/'+file+'.png',animations:'disabled'})
}
async function open(variant,skin) {
  const page = await browser.newPage({viewport:{width:844,height:390},hasTouch:true,isMobile:true})
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(settings=>Object.assign(localStorage,settings),
    {variant,skin,name:'云雀',voice:'off',sound:'off',winDisplay:'simple'})
  await page.goto('http://127.0.0.1:'+server.address().port)
  await page.waitForSelector('#net.online')
  await page.tap('[data-do=practice]')
  await page.waitForSelector('body[data-skin='+skin+'] #hand .tile')
  return page
}
async function checkPreview(skin) {
  const page = await open('sichuan',skin)
  await page.tap('#hand [data-index="13"]')
  await page.waitForSelector('#waits:not([hidden])')
  const preview = page.locator('#waits')
  assert.equal(await preview.locator('img').getAttribute('alt'),'三万')
  assert.match(await preview.textContent(), /最多 2 张/)
  assert.equal(await page.locator('[data-do=statement]').count(),0)
  for(const [width,height] of [[844,390],[568,320],[390,844],[1280,720]]) {
    await page.setViewportSize({width,height})
    await preview.waitFor({state:'visible'})
    const box = await preview.boundingBox()
    const timer = await page.locator('#timer').boundingBox()
    const actions = await page.locator('#controls').boundingBox()
    assert.ok(timer.y+timer.height <= box.y && box.y+box.height <= actions.y,
      JSON.stringify({skin,width,height,timer,box,actions}))
    await snapshot(page,skin+'-'+width)
  }
  await page.tap('#hand [data-index="0"]')
  assert.equal(await preview.isVisible(),false)
  await page.tap('#hand [data-index="13"]')
  await page.tap('[data-do=discard]')
  await preview.waitFor({state:'hidden'})
  await page.close()
}

async function checkStatement() {
  const page = await open('hongzhong','classic')
  await page.tap('#hand [data-index="13"]')
  await page.waitForSelector('#waits:not([hidden])')
  assert.match(await page.innerText('#waits'), /仅自摸/)
  await page.tap('#controls [data-do=hu]')
  await page.waitForSelector('#results [data-do=statement]')
  assert.equal(await page.locator('#waits').isVisible(),false)
  await page.tap('#results [data-do=statement]')
  await page.waitForSelector('#modal[open] .statement')
  assert.equal(await page.locator('.winning-hand img').count(),14)
  assert.equal(await page.getAttribute('.winning-hand .winning','alt'),'五万')
  assert.equal(await page.innerText('.net b'),'+12')
  assert.deepEqual(await page.locator('.transfer b').allTextContents(),['4 分','4 分','4 分'])
  assert.match(await page.locator('.transfer').first().innerText(), /基础 2 \+ 鸟分 2/)
  for(const [width,height] of [[844,390],[568,320],[320,568],[1280,720]]) {
    await page.setViewportSize({width,height})
    assert.ok(await page.locator('#modal').evaluate(el=>el.scrollWidth<=el.clientWidth))
    await page.locator('.transfer').last().scrollIntoViewIfNeeded()
    assert.ok(await page.locator('#modal .close').evaluate(el=>el.getBoundingClientRect().top >= 0))
    await page.locator('#modal form').evaluate(el=>{ el.scrollTop = 0 })
    await snapshot(page,'statement-'+width)
  }
  await page.tap('#modal [data-do=close]')
  await page.tap('#results [data-do=again]')
  await page.waitForSelector('#controls [data-do=hu]')
  assert.equal(await page.locator('#results [data-do=statement]').count(),0)
  await page.close()
}

const server = createServer({timings:{bot:90000,turn:90000,claim:90000,win:100}})
try {
  if(screenshots)await mkdir('.tmp/guidance',{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  for (const skin of ['classic','spring']) await checkPreview(skin)
  await checkStatement()
  assert.deepEqual(errors,[])
  console.log('✓ 两套皮肤听牌、公开计数、转屏、红中仅自摸、赢家牌列、鸟分与再练一局')
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
