// node scripts/friends-check.js [--screenshots]
// Local account cookies and WS sessions. Only the mailbox and the opening
// hand are fixed, and only inside this process.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'

const original=Rooms.prototype.state, fixed=new WeakSet()
Rooms.prototype.state=function(p) {
  const g=p.room?.game
  if (g && !fixed.has(g)) {
    fixed.add(g)
    g.players[0].hand=[0,1,2,3,4,5,9,10,11,12,13,14,17,17]
    g.wall.splice(-2,2,0,27)
  }
  original.call(this,p)
}
const mail=new Map(), errors=[], players=new Map(), states=new Map(), frames=new Map()
const server=createServer({accounts:{dbPath:':memory:',sendCode:async ({email,code})=>mail.set(email,code)},
  timings:{bot:120000,turn:120000,win:100}})
const shots=process.argv.includes('--screenshots')
const entry='header [data-do=friends]',modal='#modal[open]'
const emailFor=name=>encodeURIComponent(name).replaceAll('%','').toLowerCase()+'@example.test'
const password='friend-test-password'
const close=p=>p.tap(modal+' [data-do=close]')
const cmd=(p,key)=>p.tap('[data-social='+key+']')
const tab=(p,n)=>p.tap('.pal-tabs [data-page="'+n+'"]')
async function capture(p,name) {
  if (!shots) return
  if (!name.startsWith('error')) await p.waitForSelector('#notice.show',{state:'hidden'})
  await p.screenshot({path:'.tmp/friends/'+name+'.png',animations:'disabled'})
}
let browser,url

async function layout(p,selector) {
  const hidden=await p.locator(selector).evaluateAll(nodes=>nodes.filter(el=>{
    const r=el.getBoundingClientRect()
    return r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight ||
      !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }).map(el=>el.outerHTML.slice(0,100)))
  assert.deepEqual(hidden,[],JSON.stringify(p.viewportSize())+selector)
}
async function open(name,skin,width,height,login=false) {
  const p=await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:width<1000})
  p.setDefaultTimeout(10000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('websocket',ws=>ws.on('framereceived',({payload})=>{
    const msg=JSON.parse(payload)
    if (msg.type==='state') states.set(p,msg)
    if (msg.type==='invitations') frames.set(p,msg.items)
    if (msg.type==='error' || msg.ok===false) errors.push(msg.message)
  }))
  const requests=[]
  p.on('request',r=>requests.push(r.url()))
  await p.addInitScript(skin=>Object.assign(localStorage,
    {skin,name:'乐山',variant:'hongzhong',voice:'off',sound:'off',music:'off',winDisplay:'simple'}),skin)
  if (name) {
    const email=emailFor(name)
    const post=async (action,data)=>{
      const res=await p.request.post(url+'/api/account/'+action,{headers:{origin:url},data})
      const result=await res.json()
      assert.ok(res.ok(),result.error)
      return result.user
    }
    if (!login) await post('code',{email,purpose:'register'})
    const identity=login ? await post('login',{email,password}) :
      await post('register',{email,name,password,code:mail.get(email)})
    players.set(p,identity.uid)
  }
  await p.goto(url)
  await lobby(p)
  assert.equal(await p.isVisible(entry),!!name)
  assert.ok(!requests.some(s=>s.includes('/friends/panel')||s.includes('/friends/inbox')))
  return p
}
async function lobby(page) {
  await page.waitForSelector('body[data-screen=lobby] #net.online')
}
async function create(page) {
  await page.tap('[data-do=create]')
  await page.waitForSelector('#digits')
  return page.textContent('#digits')
}
async function join(page,code) {
  await page.tap('[data-do=join]')
  await page.fill('#code',code)
  await page.tap('[data-action=join] button')
}
async function invite(page,friend,shot) {
  await page.locator('.invite-seat').first().tap()
  await page.waitForSelector('[data-social=invite]:enabled')
  await layout(page,'.pal-list button,#modal .close')
  if (shot) await capture(page,shot)
  await page.tap('[data-social=invite][data-target="'+players.get(friend)+'"]')
  await page.waitForSelector('#modal',{state:'hidden'})
  await friend.waitForSelector('.invitation',{state:'attached'})
}
async function respond(page,action='approve') {
  await page.waitForSelector(entry+' span:visible')
  await page.tap(entry)
  await tab(page,2)
  await page.waitForSelector('[data-social=approve]')
  await layout(page,'.pal-list button,.pal-tabs button,#modal .close')
  if (page.viewportSize().width===1280) await capture(page,'requests')
  await cmd(page,action)
  await page.waitForSelector('[data-social=approve]',{state:'detached'})
  await close(page)
}
async function request(page,other) {
  await page.tap(entry)
  await tab(page,1)
  await page.fill('.pal-search input',String(players.get(other)))
  await page.tap('.pal-search button')
  await page.waitForSelector('[data-social=request]')
  await layout(page,'.pal-tabs button,.pal-search button,.pal-list button')
  await cmd(page,'request')
  await page.waitForSelector('.pal-message:text("好友申请已发送")')
  await close(page)
}

async function settleAndConnect({a,b,phone}) {
  const both=fn=>Promise.all([a,b].map(fn))

  await layout(a,'header button:visible')
  await a.route('**/friends/panel.js',route=>route.abort(),{times:1})
  await a.tap(entry)
  await a.waitForSelector('#notice:text("加载失败")')
  await a.tap(entry)
  await a.waitForSelector('.pals')
  await layout(a,'.pal-tabs button,.pal-top button,#modal .close,.pal-list button')
  await close(a)

  await join(b,await create(a))
  await a.waitForSelector('[data-do=fillBots]')
  await layout(a,'#waiting button')
  await capture(a,'waiting')
  await a.tap('[data-do=fillBots]')
  await a.tap('#modal [type=submit]')
  await a.tap('[data-do=hu]')
  await both(p=>p.waitForSelector('.add-seat'))
  await layout(a,'#results button')
  await capture(a,'results')
  assert.equal(await a.locator('.add-seat').count(),1)
  const result=states.get(a)
  await a.tap('.add-seat')
  await phone.waitForSelector(entry+' span:visible')
  assert.equal(states.get(a).id,result.id)
  assert.deepEqual(states.get(a).players,result.players)
  await respond(phone)
  await both(p=>p.waitForSelector('.add-seat',{state:'detached'}))
  await both(p=>p.tap('#results [data-do=again]'))
  await a.tap('[data-do=hu]')
  await both(p=>p.waitForSelector('#results [data-do=again]'))
  assert.equal(states.get(b).round,2)
  assert.equal(states.get(b).series.history.length,2)
  await both(p=>p.tap('#results [data-do=leave]'))
  await both(lobby)
  await phone.tap(entry)
  await phone.waitForSelector('.pal-status:text("在线")')
  await cmd(phone,'settings')
  await b.tap(entry)
  await b.waitForSelector('[data-social=settings][aria-checked=false]')
  await capture(phone,'directory')
  await b.reload()
  await lobby(b)
  await b.tap(entry)
  await b.waitForSelector('[data-social=settings][aria-checked=false]')
  await cmd(b,'settings')
  await phone.waitForSelector('[data-social=settings][aria-checked=true]')
  await close(phone)
  await close(b)
  console.log('✓ 结算加好友、换端确认、原桌续局、免打扰同步及面板按需加载和失败重试')
}

async function multipleOffers({a,b,c,phone,guest}) {
  await request(c,b)
  await respond(b)
  await b.tap('[data-do=rules]')
  await b.waitForSelector(modal)
  const code=await create(guest)
  await join(a,code)
  await phone.tap(entry)
  await phone.waitForSelector('.pal-status:text("房间中")')
  await capture(phone,'contacts')
  await close(phone)
  await invite(a,b,'picker')
  await guest.waitForSelector('.pending-invites:text("金闪闪")')
  assert.equal(await guest.locator('.invite-seat').count(),0)
  assert.equal(await a.locator('.invite-seat').count(),2)
  assert.equal(await a.locator('[data-do=fillBots]').count(),0)
  await layout(a,'#waiting button')
  await capture(a,'member')
  await create(c)
  await invite(c,b)
  await b.waitForSelector('.invitation:nth-child(2)',{state:'attached'})
  assert.ok(await b.isVisible(modal))
  assert.ok(!await b.isVisible('.invitation'))
  await close(b)
  await b.waitForSelector('.invitation:nth-child(2)')
  await phone.waitForSelector('.invitation:nth-child(2)')
  await layout(b,'.invitation button')
  await capture(b,'invitations')
  await b.locator('.invitation').filter({hasText:'青城'}).locator('[data-social=decline]').tap()
  await phone.waitForSelector('.invitation:nth-child(2)',{state:'detached'})
  assert.equal(await phone.locator('.invitation').count(),1)
  const expires=frames.get(b)[0].expiresAt
  await b.reload()
  await lobby(b)
  await b.waitForSelector('.invitation')
  assert.equal(frames.get(b)[0].expiresAt,expires)
  await c.tap('#waiting [data-do=leave]')
  await lobby(c)
  await join(c,code)
  await phone.waitForSelector('.invitation b:text("3/4")')
  assert.match(await phone.textContent('.invitation'),/湖南 · 红中麻将 · 4 局 · 20 秒/)
  await layout(phone,'.invitation button')
  await capture(phone,'accept')
  await cmd(phone,'accept')
  await phone.waitForSelector('#hand .tile')
  await b.waitForSelector('.invitation',{state:'detached'})
  assert.equal(states.get(b).screen,'lobby')
  await guest.tap('[data-do=hu]')
  const table=fn=>Promise.all([guest,a,c,phone].map(fn))
  await table(p=>p.waitForSelector('.pending-invites,.invite-seat',{state:'detached'}))
  await table(p=>p.tap('#results [data-do=leave]'))
  await table(lobby)
  console.log('✓ 编号申请、普通成员邀请、游客同桌、弹窗不打断、多房婉拒、刷新有效期、手机接受和满员开局')
}

async function lastSeat({a,b,c,phone,guest}) {
  await phone.tap('[data-do=account]')
  await phone.tap('[data-account-logout]')
  await phone.waitForSelector(entry,{state:'hidden'})
  assert.equal(await phone.textContent(entry+' span'),'')
  assert.equal(await phone.locator('.invitation,.pals').count(),0)
  await b.tap(entry)
  await cmd(b,'settings')
  await b.waitForSelector('[data-social=settings][aria-checked=false]')
  await close(b)
  const last=await create(guest)
  await join(b,last)
  await join(c,last)
  await b.waitForSelector('#waiting .waiting-info:text("3 / 4")')
  await invite(b,a)
  await a.waitForSelector('.invitation')
  await layout(a,'.invitation button')
  await capture(a,'small')
  await phone.goto(url+'/?room='+last)
  await phone.tap('[data-action=join] button')
  await a.waitForSelector('#notice.show:text("房间已满")')
  await a.waitForSelector('.invitation',{state:'detached'})
  await phone.waitForSelector('#hand .tile')
  assert.equal(states.get(a).screen,'lobby')
  await a.tap(entry)
  await cmd(a,'manage')
  await cmd(a,'block')
  await cmd(a,'confirm')
  await tab(a,3)
  await cmd(a,'unblock')
  await cmd(a,'confirm')
  await a.waitForSelector('.pal-empty')
  await tab(a,0)
  assert.equal(await a.locator('.pal').count(),0)
  await close(a)
  console.log('✓ 退出清屏、免打扰仍可主动邀请、链接抢末席、提示已满和黑名单管理')

  const second=fn=>Promise.all([guest,b,c,phone].map(fn))
  await guest.tap('[data-do=hu]')
  await second(p=>p.tap('#results [data-do=leave]'))
  await second(lobby)
}

async function expiryAndIdentity({a,c,phone}) {
  await request(a,c)
  await respond(c,'reject')
  await request(a,c)
  await respond(c)
  await c.tap('[data-do=variants]')
  await c.tap('[data-do=select][data-variant=sichuan]')
  await create(c)
  await invite(c,a)
  await a.waitForSelector('.invitation p:text("血战到底")')
  await c.tap('[data-do=roomVariants]')
  await c.tap('[data-do=pickVariant][data-variant=changsha]')
  await a.waitForSelector('.invitation',{state:'detached'})
  await c.tap('#waiting [data-do=leave]')
  await lobby(c)

  await a.tap('[data-do=variants]')
  await a.tap('[data-do=select][data-variant=changsha]')
  await create(a)
  await invite(a,c)
  await c.waitForSelector('.invitation p:text("长沙麻将")')
  // Freeze the receiver as a backgrounded mobile browser. The server clock
  // keeps running and the sender must see the expiry without another click.
  const session=await c.context().newCDPSession(c)
  await session.send('Page.setWebLifecycleState',{state:'frozen'})
  try {
    await a.waitForSelector('#notice.show:text("邀请已过期")',{timeout:36000})
    await a.waitForSelector('.pending-invites:empty',{state:'attached'})
  } finally {
    await session.send('Page.setWebLifecycleState',{state:'active'})
    await session.detach()
  }
  await c.waitForSelector('.invitation',{state:'detached'})
  await lobby(c)
  await a.tap('#waiting [data-do=leave]')
  await lobby(a)
  await phone.tap('[data-do=account]')
  await phone.fill('[name=email]',emailFor('知春'))
  await phone.fill('[name=password]',password)
  await phone.tap('[data-account-submit]')
  await phone.waitForSelector(entry)
  await phone.tap(entry)
  await phone.waitForSelector('.pal-info strong:text("青城")')
  assert.equal(await phone.textContent('.pal-top b'),String(players.get(a)))
  assert.equal(await phone.locator('.pal').count(),1)
  await cmd(phone,'manage')
  await cmd(phone,'remove')
  await cmd(phone,'confirm')
  await phone.waitForSelector('.pal-empty')
  await a.tap(entry)
  await a.waitForSelector('.pal-empty')
  console.log('✓ 拒绝后重新申请、四川切玩法撤邀、长沙真实 30 秒过期、后台恢复、换号、删除和跨端清理')
}

try {
  if (shots) await mkdir('.tmp/friends',{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  url='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({channel:'chrome',args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  const pages={
    a:await open('知春','spring',568,320),
    b:await open('金闪闪','classic',1280,720),
    phone:await open('金闪闪','spring',844,390,true),
    guest:await open(null,'classic',568,320),
    c:await open('青城','classic',844,390),
  }
  await settleAndConnect(pages)
  await multipleOffers(pages)
  await lastSeat(pages)
  await expiryAndIdentity(pages)
  assert.deepEqual(errors,[])
} catch(err) {
  console.error('页面错误',errors)
  if (shots) await Promise.all([...states.keys()].filter(p=>!p.isClosed()).map((p,i)=>capture(p,'error-'+i)))
  throw err
} finally {
  Rooms.prototype.state=original
  await browser?.close()
  server.close()
}
