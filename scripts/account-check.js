// Real cookies and WebSockets, with a temporary account store and in-process test inbox.
// Only the opening deal is fixed. No production delivery or external accounts are involved.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'

const errors = [], inbox = new Map(), snapshots = new Map()
const server = createServer({
  accounts:{dbPath:':memory:',sendCode:async ({email,code,purpose})=>inbox.set(email+purpose,code)},
  timings:{turn:60000,bot:60000,win:120},
})
const original = Rooms.prototype.state
const fixed = new WeakSet()
Rooms.prototype.state = function(p) {
  const game = p.room?.game
  if (game && !fixed.has(game)) {
    fixed.add(game)
    game.players[0].hand = [0,1,2,3,4,5,9,10,11,12,13,14,17,17]
    game.wall.splice(-2,2,0,27)
  }
  original.call(this,p)
}

const email = 'bamboo@example.test'
const password = 'test-password-37'
const capture = process.argv.includes('--screenshots')
const account = '[data-do=account]'
const history = '[data-do=history]'
const close = '#modal [data-do=close]'
let browser, url
async function open(name,width,height,skin) {
  const p = await browser.newPage({viewport:{width,height},isMobile:width<1000,hasTouch:true})
  p.setDefaultTimeout(20000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('websocket',ws=>ws.on('framereceived',({payload})=>{
    const s = JSON.parse(payload)
    if (s.type==='state') {
      snapshots.set(p,s)
      if (payload.includes(email) || /"(uid|email|user|accountKey|token)":/.test(payload)) errors.push('账号字段出现在牌局中')
    }
  }))
  await p.addInitScript(prefs=>Object.assign(localStorage,prefs),
    {skin,variant:'hongzhong',name,voice:'off',sound:'off',winDisplay:'simple'})
  await p.goto(url)
  await p.waitForSelector('body[data-screen=lobby][data-skin='+skin+'] #net.online',{state:'attached'})
  await p.waitForSelector(account)
  assert.ok(await p.evaluate(()=>!performance.getEntriesByType('resource').some(r=>r.name.includes('/account/'))))
  return p
}
async function credentials(p,view,secret) {
  await p.tap(account)
  if (view!=='login') await p.tap('[data-account-view='+view+']')
  await p.fill('[name=email]',email)
  await p.fill('[name=password]',secret)
  if (view==='register') await p.fill('[name=name]','青竹')
  if (view!=='login') {
    await p.tap('[data-account-code]')
    await p.waitForSelector('[name=code]:enabled')
    assert.ok(inbox.has(email+view))
    await p.fill('[name=code]',inbox.get(email+view))
  }
  await p.tap('[data-account-submit]')
  await p.waitForSelector('#modal[open]',{state:'detached'})
  if (view!=='reset') await p.waitForSelector(account+':has-text("我的")')
}
async function shot(page,file) {
  if (capture) await page.screenshot({path:'.tmp/account-live/'+file+'.png',animations:'disabled'})
}
async function finish(host) {
  await host.tap('#controls [data-do=hu]')
  await host.waitForSelector('#results .rank')
  assert.equal(snapshots.get(host).game.players[0].score,12)
  await host.reload()
  await host.waitForSelector('#results .rank')
  await host.tap('#results [data-do=leave]')
  await host.waitForSelector('body[data-screen=lobby]')
}
async function records(p) {
  const response=await p.request.get(url+'/api/account/history')
  assert.equal(response.status(),200)
  return response.json()
}

try {
  if(capture) await mkdir('.tmp/account-live',{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  url = 'http://127.0.0.1:'+server.address().port
  browser = await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const desktop = await open('山水',1280,720,'classic')
  const phone = await open('白鹭',844,390,'spring')
  const guest = await open('松风',568,320,'classic')
  await desktop.tap('[data-do=practice]')
  await finish(desktop)
  await credentials(desktop,'register',password)
  await credentials(phone,'login',password)
  assert.equal((await records(phone)).stats.count,0)
  await desktop.tap('[data-do=practice]')
  await finish(desktop)
  await desktop.tap('[data-do=create]')
  const room=await desktop.innerText('#digits')
  await guest.tap('[data-do=join]')
  await guest.fill('#code',room)
  await guest.tap('#modal [data-action=join] button')
  await desktop.tap('#waiting [data-do=fillBots]')
  await desktop.tap('#modal button[type=submit]')
  await guest.waitForSelector('#hand .tile')
  await finish(desktop)
  assert.equal((await guest.request.get(url+'/api/account/history')).status(),401)
  await guest.close()
  const first = await records(phone)
  assert.deepEqual(first.stats,{count:2,score:24,zimo:2,wins:2})
  assert.deepEqual(first.items.map(i=>i.mode),['private','practice'])
  assert.deepEqual(first.items[0].series,{number:1,index:1,length:4})
  assert.equal(first.items[0].players[1].name,'松风')
  assert.doesNotMatch(JSON.stringify(first),/"(uid|email|token|code|hand|wall)":/)
  await phone.tap(history)
  await phone.waitForSelector('.history-item')
  await phone.locator('.history-item summary').first().tap()
  assert.equal(await phone.locator('details[open] .history-player').count(),4)
  await shot(phone,'phone')
  await phone.setViewportSize({width:390,height:844})
  await shot(phone,'portrait')
  await phone.tap('[data-mode=practice]')
  await phone.waitForFunction(()=>document.querySelectorAll('.history-item').length===1)
  assert.match(await phone.innerText('.history-item'),/人机练习/)
  await phone.tap(close)
  await desktop.tap(history)
  await desktop.waitForSelector('.history-item')
  await desktop.locator('.history-item summary').first().tap()
  await shot(desktop,'desktop')
  const reset = await open('小满',844,390,'classic')
  const newPassword='updated-test-password'
  await credentials(reset,'reset',newPassword)
  for (const p of [phone,desktop]) {
    await p.waitForSelector(account+':has-text("账号")')
    assert.equal((await p.request.get(url+'/api/account/history')).status(),401)
    assert.equal(await p.locator('.history-item').count(),0)
  }
  await credentials(reset,'login',newPassword)
  assert.deepEqual(await records(reset),first)
  await reset.tap(account)
  await reset.tap('[data-account-logout]')
  await reset.waitForSelector(account+':has-text("账号")')
  assert.equal((await reset.request.get(url+'/api/account/history')).status(),401)
  assert.deepEqual(errors,[])
  console.log('✓ 注册、电脑手机登录、好友房和练习实战入账、刷新去重、游客隔离、跨端筛选、重置撤销及重登保留')
} finally {
  Rooms.prototype.state = original
  await browser?.close()
  server.close()
}
