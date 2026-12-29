// Two separate browser profiles exchange a seat via login, never by sharing a
// tab token. The game, HTTP sessions and WebSockets are real; mail stays local.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const email='switch@example.test', password='test-only-handoff'
const inbox=new Map(), states=new Map(), errors=[]
const server=createServer({
  accounts:{dbPath:':memory:',sendCode:async ({email,code})=>inbox.set(email,code)},
  timings:{bot:120000,exchange:120000}
})
const account='[data-do=account]'
let browser, url

async function open(width,height,skin) {
  const context=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:width<1000})
  const page=await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('websocket',socket=>socket.on('framereceived',({payload})=>{
    const s=JSON.parse(payload)
    if (s.type==='state') states.set(page,s)
  }))
  await page.addInitScript(()=>{
    window.WebSocket=class extends WebSocket {
      constructor(...args) {
        super(...args)
        if (this.url.endsWith('/ws')) window.gameSocket=this
      }
    }
  })
  await page.addInitScript(skin=>Object.assign(localStorage,
    {skin,variant:'sichuan',voice:'off',sound:'off',music:'off'}),skin)
  await page.goto(url)
  await page.waitForSelector('body[data-screen=lobby] #net.online')
  return page
}

async function login(page,register=false) {
  await page.tap(account)
  if (register) await page.tap('[data-account-view=register]')
  await page.fill('[name=email]',email)
  await page.fill('[name=password]',password)
  if (register) {
    await page.fill('[name=name]','川湘牌友')
    await page.tap('[data-account-code]')
    await page.waitForSelector('[name=code]:enabled')
    await page.fill('[name=code]',inbox.get(email))
  }
  await page.tap('[data-account-submit]')
  await page.waitForSelector(account+':has-text("我的")',{state:'attached'})
}

async function checkLobby(page) {
  await page.waitForSelector('body[data-screen=lobby] #net.online')
  assert.equal(states.get(page).screen,'lobby')
  assert.equal(await page.innerText(account),'我的')
  assert.equal(await page.locator('#hand *,#board *,#controls *,#results *,#waiting *,#modal *,dialog[open]').count(),0)
  const me=await page.request.get(url+'/api/account/me')
  assert.equal((await me.json()).user.email,email)
}

async function switchDevice(from,to) {
  const original=states.get(from)
  await from.tap('[data-do=log]')
  await from.waitForSelector('#modal[open] article')
  await login(to)
  await to.waitForSelector('[data-takeover=yes]')
  assert.equal(states.get(from).screen,'game')
  assert.equal(states.get(to).screen,'lobby')
  await to.tap('[data-takeover=no]')
  await to.waitForSelector('#modal',{state:'hidden'})
  await from.evaluate(()=>window.gameSocket.close())
  await from.waitForSelector('#lost:not([hidden])')
  await to.reload()
  await to.waitForSelector('body[data-screen=lobby] #net.online')
  assert.equal(await to.locator('#hand *,dialog[open]').count(),0)
  await from.waitForSelector('body[data-screen=game] #lost[hidden]',{state:'attached'})
  await to.tap(account)
  await to.tap('[data-do=requestSeat]')
  await to.tap('[data-takeover=yes]')
  await to.waitForSelector('body[data-screen=game] #hand .tile')
  await checkLobby(from)
  assert.match(await from.textContent('#notice'),/另一台设备/)
  assert.match(await to.textContent('#notice'),/本机接手/)
  const active=states.get(to)
  for (const key of ['code','round','seat','hostSeat','deadline','series']) {
    assert.deepEqual(active[key],original[key],key)
  }
  assert.deepEqual(active.game.hand,original.game.hand)
  assert.deepEqual(active.game.options,original.game.options)
  assert.deepEqual(await to.locator('#hand .tile').evaluateAll(
    tiles=>tiles.map(t=>Number(t.dataset.tile))),original.game.hand)
  await from.reload()
  await checkLobby(from)
  assert.equal(states.get(to).screen,'game')
  assert.ok(await to.isVisible('#hand .tile'))
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  url='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const desktop=await open(1280,720,'classic')
  const phone=await open(844,390,'spring')
  const guest=await open(568,320,'classic')
  await login(desktop,true)
  await desktop.tap('[data-do=create]')
  await desktop.waitForSelector('#digits')
  await guest.tap('[data-do=join]')
  await guest.fill('#code',await desktop.innerText('#digits'))
  await guest.tap('#modal [data-action=join] button')
  await desktop.tap('#waiting [data-do=fillBots]')
  await desktop.tap('#modal button[type=submit]')
  await desktop.waitForSelector('#hand .tile')
  await guest.waitForSelector('#hand .tile')
  const guestHand=states.get(guest).game.hand

  await guest.reload()
  await guest.waitForSelector('#hand .tile')
  assert.deepEqual(states.get(guest).game.hand,guestHand)
  const fresh=await guest.context().newPage()
  await fresh.goto(url)
  await fresh.waitForSelector('body[data-screen=lobby] #net.online')
  await fresh.close()
  await desktop.evaluate(()=>sessionStorage.removeItem('session'))
  await desktop.reload()
  await desktop.waitForSelector('#hand .tile')
  await switchDevice(desktop,phone)
  await phone.tap('#controls [data-do=hint]')
  await phone.tap('#controls [data-do=exchange]')
  await phone.locator('#controls .hint').filter({hasText:'已确认'}).waitFor()
  await desktop.tap(account)
  await desktop.tap('[data-account-logout]')
  await desktop.waitForSelector(account+':has-text("账号")')
  await switchDevice(phone,desktop)
  await desktop.locator('#controls .hint').filter({hasText:'已确认'}).waitFor()
  assert.deepEqual(states.get(guest).game.hand,guestHand)
  assert.deepEqual(errors,[])
  console.log('✓ 电脑与横屏手机双向登录接管、手牌与时限、保留换牌选择、旧端清屏回大厅并保持登录、刷新不反抢')
} finally {
  await browser?.close()
  server.close()
}
