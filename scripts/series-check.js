// node scripts/series-check.js [--screenshots]
// A local server fixes the opening draw. The browsers use the real room, timing and scoring paths.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'

const original = Rooms.prototype.state
const fixed = new WeakSet()
Rooms.prototype.state = function(player) {
  const game = player.room?.game
  if (game && !fixed.has(game)) {
    fixed.add(game)
    game.players[0].hand = [0,1,2,3,4,5,9,10,11,12,13,14,17,17]
    game.wall.splice(-2,2,0,27)
  }
  original.call(this,player)
}

const errors = [], frames = new Map()
const capture = process.argv.includes('--screenshots')
const server = createServer({timings:{bot:30000,win:120}})
let browser
async function shot(page,name) {
  if (capture) await page.screenshot({path:'.tmp/series/'+name+'.png',animations:'disabled'})
}
async function open(url, skin, width, height) {
  const page = await browser.newPage({hasTouch:true,isMobile:true,viewport:{width,height}})
  page.setDefaultTimeout(10000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('websocket',socket=>socket.on('framereceived',({payload})=>{
    const msg = JSON.parse(payload)
    if (msg.type==='error') errors.push(msg.message)
    if (msg.type==='state') frames.set(page,msg)
  }))
  await page.addInitScript(prefs=>Object.assign(localStorage,prefs),
    {skin,variant:'hongzhong',name:skin==='classic'?'小满':'知春',sound:'off',voice:'off',winDisplay:'simple'})
  await page.goto(url)
  await page.waitForSelector('#net.online',{state:'attached'})
  await page.waitForSelector('body[data-skin='+skin+']')
  return page
}
async function layout(page, selector) {
  const misses = await page.locator(selector).evaluateAll(nodes=>nodes.filter(node=>{
    const r=node.getBoundingClientRect()
    return r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight ||
      !node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }).map(node=>node.textContent.trim()))
  assert.deepEqual(misses,[],selector+' '+JSON.stringify(page.viewportSize())+' 遮挡或越界')
}
async function configure(host,length,seconds) {
  await host.tap('[data-do=seriesOptions]')
  const form = '#modal [data-action=configureSeries]'
  await host.tap(form+' input[name=length][value="'+length+'"]')
  await host.tap(form+' input[name=seconds][value="'+seconds+'"]')
  await shot(host,'configure-'+length)
  await layout(host,form+' button')
  await host.tap(form+' button')
  await host.waitForSelector('#modal:not([open])',{state:'hidden'})
}

try {
  if (capture) await mkdir('.tmp/series',{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser=await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const host=await open('http://127.0.0.1:'+server.address().port,'spring',568,320)
  await host.tap('[data-do=create]')
  await host.waitForSelector('#waiting .agreement')
  const invite=await host.inputValue('.invite')
  const guest=await open(invite,'classic',390,844)
  const both = fn=>Promise.all([host,guest].map(fn))
  await guest.tap('form[data-action=join] button')
  await host.waitForSelector('[data-do=fillBots]')
  await layout(host,'#waiting button')
  await shot(host,'waiting')
  await shot(guest,'guest')
  assert.equal(await guest.locator('[data-do=seriesOptions]').count(),0)
  await configure(host,4,30)
  await both(p=>p.getByText('本组 4 局 · 出牌 30 秒',{exact:false}).waitFor())
  await host.tap('[data-do=fillBots]')
  await host.tap('#modal [type=submit]')
  await both(p=>p.waitForSelector('#hand .tile'))
  const code = frames.get(host).code
  for (let i=1;i<=4;i++) {
    await host.waitForSelector('#controls [data-do=hu]')
    const {deadline,now,series} = frames.get(host)
    assert.equal(series.index,i)
    assert.ok(deadline-now > 29000 && deadline-now <= 30000)
    assert.equal(series.members[0].total,12*(i-1))
    assert.equal(series.history,undefined)
    if (i===2) {
      await guest.tap('#match-info [data-do=log]')
      assert.match(await guest.innerText('.series-log'),/\+12/)
      await guest.tap('#modal [data-do=close]')
      await shot(host,'playing')
    }
    await host.tap('#controls [data-do=hu]')
    await both(p=>p.waitForSelector('#results [data-do=report]'))
    await both(async p=>{
      const s=frames.get(p)
      assert.equal(s.series.history.length,i)
      assert.equal(s.series.finished,i===4)
      assert.deepEqual(s.series.members.map(m=>m.total),[12*i,-4*i,-4*i,-4*i])
      assert.equal(await p.locator('.rank .aggregate').first().innerText(),'+'+12*i)
      assert.equal(await p.innerText('#results [data-do=again]'),i===4?'再开一组':'下一局')
    })
    if (i===4) {
      await host.reload()
      await host.waitForSelector('body[data-skin=spring] .series-results')
      assert.equal(frames.get(host).series.members[0].total,48)
      for (const [width,height] of [[568,320],[320,568],[844,390],[1280,720]]) {
        await host.setViewportSize({width,height})
        await shot(host,'final-'+width)
        await layout(host,'#results button')
      }
      await host.setViewportSize({width:844,height:390})
      await host.tap('#results [data-do=report]')
      await host.waitForSelector('#modal[open] .series-report')
      assert.match(await host.innerText('.series-report'),/自摸王/)
      await shot(host,'report')
      await host.tap('[data-report-view=history]')
      assert.equal(await host.locator('.report-round').count(),4)
      await host.tap('#modal [data-do=close]')
      await configure(host,8,15)
      await both(p=>p.getByText('下组 8 局 · 出牌 15 秒',{exact:false}).waitFor())
      await guest.tap('#results [data-do=again]')
      await host.waitForSelector('[data-do=seriesOptions]',{state:'detached'})
      await guest.tap('#results [data-do=report]')
      await guest.waitForSelector('#modal[open] .series-report')
      await host.tap('#results [data-do=again]')
    } else {
      await both(p=>p.tap('#results [data-do=again]'))
    }
    await both(p=>p.waitForSelector('#results .rank',{state:'detached'}))
  }
  await both(async p=>{
    const {series,code:again,round}=frames.get(p)
    assert.deepEqual([again,round,series.number,series.index,series.length,series.seconds],[code,5,2,1,8,15])
    assert.ok(series.members.every(m=>m.total===0 && m.zimo===0))
    assert.equal(await p.locator('#modal[open]').count(),0)
  })
  assert.deepEqual(errors,[])
  console.log('✓ 两位真人加两位电脑连打四局，房主设时、逐局累计、刷新、趣味战报、原房重开和改下组设置')
} finally {
  Rooms.prototype.state=original
  await browser?.close()
  server.close()
}
