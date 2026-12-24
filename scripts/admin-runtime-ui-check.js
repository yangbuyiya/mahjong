// Real loopback server and disposable identities. Only the explicitly marked
// sample states below are intercepted; writes always go to SQLite.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from 'playwright-core'
import { openAccounts } from '../server/account/index.js'
import { digest, initialize, random } from '../server/admin/store.js'
import { createServer } from '../server/index.js'

const dir = await mkdtemp(join(tmpdir(),'mahjong-admin-runtime-'))
const dbPath = join(dir,'mahjong.sqlite')
const roles = ['super','admin','viewer','super']
const button = (p,name)=>p.getByRole('button',{name,exact:true})
const click = (p,name)=>button(p,name).click()
const field = (p,name)=>p.getByLabel(name,{exact:true})
const text = (p,pattern)=>p.getByText(pattern).first().waitFor()
const errors = []
let server,browser,db,base

function seed() {
  const accounts = openAccounts({dbPath})
  try {
    initialize(accounts.db,true)
    roles.forEach((role,i)=>{
      accounts.db.prepare('INSERT INTO accounts(uid,name,email,salt,verifier) VALUES(?,?,?,randomblob(16),randomblob(32))')
        .run(i+1,['青竹','云杉','清溪','琥珀'][i],role+i+'@example.test')
      accounts.db.prepare('INSERT INTO admin_roles VALUES(?,?,1)').run(i+1,role)
    })
    accounts.db.exec('UPDATE admin_state SET initialized=1,version=1')
  } finally { accounts.close() }
}
async function page(uid,width,height,path) {
  const mobile = width===360
  const p = await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile,timezoneId:'America/Los_Angeles'})
  p.setDefaultTimeout(20000)
  p.on('pageerror',error=>errors.push(error.message))
  const token = random(), now = Date.now()
  db.prepare('INSERT INTO admin_sessions VALUES(?,?,1,1,?,?,?)').run(digest(token),uid,now,now,now+3600000)
  await p.context().addCookies([{name:'mj_admin_session',value:token,url:base,httpOnly:true,sameSite:'Strict'}])
  await go(p,path)
  return p
}
async function go(p,path) {
  await p.goto(base+'/admin/#'+path)
  await p.locator('.workspace').waitFor()
}
async function layout(p,name) {
  const bounds = await p.evaluate(()=>{
    const rect = selector=>document.querySelector(selector).getBoundingClientRect()
    return {width:innerWidth,height:innerHeight,top:scrollY,overflow:document.documentElement.scrollWidth-innerWidth,
      header:rect('.main > header').top,footer:rect('.rail-foot').bottom}
  })
  assert.equal(bounds.overflow,0,name+' 横向溢出')
  assert.equal(bounds.header,0,'滚动时顶栏位置变化')
  if (bounds.width>960) assert.ok(Math.abs(bounds.footer-bounds.height)<1,'侧栏底部未对齐')
  if (process.argv.includes('--screenshots')) {
    const suffix = bounds.width===360?'-mobile':''
    await p.screenshot({path:'.tmp/admin-runtime/'+name+suffix+'.png',animations:'disabled'})
  }
  return bounds
}
async function scroll(p,name) {
  await p.evaluate(()=>scrollTo(0,0))
  const start = await layout(p,name)
  await p.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight))
  const end = await layout(p,name+'-bottom')
  assert.equal(start.top,0)
  assert.equal(start.height,end.height)
  assert.ok(end.top>0,'本次测试应使用长页')
  await p.evaluate(()=>scrollTo(0,0))
  console.log('✓',name,start.width+' × '+start.height,'真实滚动',end.top)
}
async function dialog(p,name) {
  await click(p,name)
  const modal = p.getByRole('dialog')
  await modal.waitFor()
  await p.waitForFunction(()=>document.activeElement?.closest('[role=dialog]')!=null)
  assert.ok(await modal.evaluate(el=>{
    const box=el.getBoundingClientRect()
    return el.scrollWidth<=el.clientWidth && el.contains(document.elementFromPoint(box.left+box.width/2,box.top+24))
  }),'确认框溢出或遮挡')
  return modal
}
async function finish(modal,cancel=false) {
  await click(modal,cancel?'取消':'确认')
  await modal.waitFor({state:'hidden'})
}
async function checkMenus(pc,phone) {
  assert.equal(await pc.locator('nav a').count(),13)
  const narrow = await page(1,1050,500,'settings')
  await text(narrow,'好友房默认约定')
  const check = async p=>{
    const nav=p.locator('nav')
    if (p===narrow) assert.ok(await nav.evaluate(el=>el.scrollHeight>el.clientHeight))
    await nav.getByRole('link',{name:'操作日志'}).focus()
    assert.ok(await p.evaluate(()=>document.querySelector('nav a:last-child').getBoundingClientRect().bottom<=document.querySelector('.rail-foot').getBoundingClientRect().top+1))
  }
  await check(narrow)
  await scroll(narrow,'settings-short')
  await narrow.close()
  await click(phone,'打开导航')
  await phone.waitForFunction(()=>document.activeElement?.matches('nav a[aria-current]'))
  await check(phone)
  await phone.keyboard.press('Escape')
  assert.ok(await phone.locator('nav').isHidden())
  assert.ok(await button(phone,'打开导航').evaluate(el=>el===document.activeElement))
}
async function monitor(pc,reader) {
  await text(pc,'整机监控未接入')
  await text(reader,'近 60 分钟异常')
  await scroll(pc,'monitoring')
  await scroll(reader,'monitoring')
  const host = {sampledAt:Date.now(),status:'ok',cpuPercent:32.5,cores:4,memoryTotal:8*2**30,memoryAvailable:4*2**30,
    load1:0,load5:1.2,load15:1,diskTotal:80*2**30,diskAvailable:0,network:'ok',rxBps:0,txBps:256,uptimeSeconds:100000}
  await pc.route('**/api/admin/monitoring',async route=>{
    const response = await route.fetch()
    const data = await response.json()
    data.process.cpuPercent = null
    await route.fulfill({response,json:{...data,host}})
  })
  await click(pc,'刷新')
  await text(pc,'0 B/s / 256 B/s')
  await text(pc,'等待采样')
  await text(pc,'32.5%')
  await layout(pc,'monitoring-sample')
  host.status='stale'
  await click(pc,'刷新')
  await text(pc,'已过期')
  assert.doesNotMatch(await pc.innerText('main'),/32\.5%/)
  host.status='error'
  await click(pc,'刷新')
  await text(pc,'无法读取主机样本')
  await pc.unroute('**/api/admin/monitoring')
  await click(pc,'刷新')
  await text(pc,'整机监控未接入')
  // Hold an older response past hide/restore. Only the new request may render.
  const queued = Promise.withResolvers(),release = Promise.withResolvers(),finished = Promise.withResolvers()
  await pc.route('**/api/admin/monitoring',async route=>{
    const response = await route.fetch()
    const json = {...await response.json(),version:'late-response'}
    queued.resolve()
    await release.promise
    try { await route.fulfill({response,json}) }
    finally { finished.resolve() }
  },{times:1})
  await click(pc,'刷新')
  await queued.promise
  const fresh=pc.waitForResponse(r=>r.url().endsWith('/monitoring'))
  await pc.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await (await fresh).finished()
  release.resolve()
  await finished.promise
  await pc.waitForFunction(()=>!document.querySelector('main button:disabled'))
  assert.doesNotMatch(await pc.innerText('main'),/late-response/)
  console.log('✓ 进程独立展示，整机样本、网络零值、过期、损坏及恢复')
}
async function polling(reader) {
  const visible = value=>reader.evaluate(visible=>{
    Object.defineProperty(document,'hidden',{value:!visible,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  },value)
  const requests = []
  reader.on('request',req=>{if(req.url().endsWith('/monitoring')) requests.push(req)})
  await visible(false)
  await reader.clock.install()
  await reader.clock.fastForward(15000)
  assert.equal(requests.length,0)
  const next=()=>reader.waitForResponse(r=>r.url().endsWith('/monitoring'))
  const resume=next()
  await visible(true)
  await (await resume).finished()
  await reader.waitForFunction(()=>!document.querySelector('main button:disabled'))
  const tick=next()
  await reader.clock.fastForward(5100)
  await (await tick).finished()
  assert.equal(requests.length,2)
  assert.ok(requests.every(r=>!r.headers()['x-admin-activity']))
  db.exec('DELETE FROM admin_sessions WHERE uid=3')
  await visible(false)
  await visible(true)
  await button(reader,'登录后台').waitFor()
  assert.doesNotMatch(await reader.innerText('body'),/麻将服务|近期异常|近 60 分钟异常/)
  await reader.close()
  console.log('✓ 隐藏停止，返回校正，5 秒刷新不续期，撤权清屏')
}
async function readOnly(p) {
  await go(p,'voice')
  await text(p,'允许加入')
  await text(p,'未接入')
  assert.equal(await button(p,'关闭全服语音').count(),0)
  assert.equal(await p.locator('a[href="#settings"]').count(),0)
  await go(p,'settings')
  await p.locator('h1').getByText('数据概览').waitFor()
  assert.equal(await p.locator('main input').count(),0)
}
async function voice(pc,phone) {
  for (const p of [pc,phone]) {
    await go(p,'voice')
    await text(p,'允许加入')
    await text(p,'未接入')
  }
  await layout(pc,'voice')
  await scroll(phone,'voice')
  const turn = {status:'ok',sampledAt:Date.now(),receivedBytes:0,sentBytes:1598}
  const extra = {rooms:2,participants:3,turn}
  await pc.route('**/api/admin/voice',async route=>{
    const response = await route.fetch()
    await route.fulfill({response,json:{...await response.json(),...extra}})
  })
  await click(pc,'刷新')
  await text(pc,'1,598 B')
  await text(pc,'0 B')
  await layout(pc,'voice-sample')
  const review = await dialog(pc,'关闭全服语音')
  await text(review,'3 人（含只听）')
  await text(review,'立即结束所有通话')
  await finish(review,true)
  assert.equal(db.prepare("SELECT revision FROM admin_runtime_settings WHERE scope='voice'").get().revision,1)
  for (const [status,label] of [['stale','已过期'],['error','不可用'],['reset','计数已重置']]) {
    turn.status = status
    await click(pc,'刷新')
    await text(pc,label)
    if (status!=='reset') assert.doesNotMatch(await pc.innerText('main'),/1,598 B/)
    await text(pc,'允许加入')
  }
  await pc.unroute('**/api/admin/voice')
  const first = await dialog(pc,'关闭全服语音')
  await finish(await dialog(phone,'关闭全服语音'))
  await text(phone,'运营已关闭')
  await finish(first)
  await text(pc,'运营已关闭')
  assert.equal(db.prepare("SELECT count(*) n FROM admin_audit WHERE action='voice_toggle' AND result='success'").get().n,1)
  await finish(await dialog(pc,'开启全服语音'))
  await text(pc,'允许加入')
  await pc.route('**/api/admin/voice',async route=>{
    const response = await route.fetch()
    const json={...await response.json(),deployment:'relay_missing',policy:'relay',enabled:false,reason:'deployment'}
    await route.fulfill({response,json})
  })
  await click(pc,'刷新')
  await text(pc,'缺少有效中转配置')
  assert.ok(await button(pc,'开启全服语音').isDisabled())
  await pc.unroute('**/api/admin/voice')
  console.log('✓ 三角色与无权直达、计量状态、复核人数、取消、关闭并发及重开')
}
async function settings(pc,phone) {
  await go(pc,'settings')
  await go(phone,'settings')
  await text(pc,'好友房默认约定')
  assert.equal(await field(pc,'默认局数').inputValue(),'4')
  assert.equal(await field(pc,'出牌秒数').inputValue(),'20')
  await field(pc,'默认局数').selectOption('8')
  await field(pc,'出牌秒数').selectOption('15')
  await field(pc,'全球匹配').uncheck()
  await field(pc,'人机练习').uncheck()
  await field(pc,'默认维护说明').fill('牌桌维护，请稍后再来。')
  await field(pc,'预计时长').fill('1441')
  await click(pc,'复核设置')
  await text(pc,'1440 的整数分钟')
  await field(pc,'预计时长').fill('45')
  await click(pc,'刷新')
  assert.equal(await field(pc,'默认局数').inputValue(),'8')
  await layout(pc,'settings')
  await scroll(phone,'settings')
  const canceled = await dialog(pc,'复核设置')
  await text(canceled,'4 局 → 8 局')
  await text(canceled,'立即取消排队')
  await finish(canceled,true)
  await pc.waitForFunction(()=>document.activeElement?.textContent.includes('复核设置') && document.activeElement.tagName==='BUTTON')
  await field(phone,'默认局数').selectOption('16')
  const first = await dialog(phone,'复核设置')
  await finish(await dialog(pc,'复核设置'))
  await text(pc,'保存系统设置成功')
  await finish(first)
  await text(phone,'载入最新设置')
  assert.equal(await field(phone,'默认局数').inputValue(),'16')
  await click(phone,'载入最新设置')
  assert.equal(await field(phone,'默认局数').inputValue(),'8')
  assert.ok(!(await field(phone,'全球匹配').isChecked()))
  assert.ok(!(await field(phone,'人机练习').isChecked()))
  await go(pc,'audit')
  await text(pc,'维护说明已更改')
  await text(pc,'全服语音 关闭 → 开启')
  assert.doesNotMatch(await pc.innerText('main'),/牌桌维护，请稍后再来/)
  console.log('✓ 两套默认值，开关，时长边界、刷新保留草稿、版本冲突及日志脱敏')
}
async function maintenance(pc,phone) {
  const response=pc.waitForResponse(r=>r.url().endsWith('/serviceMode'))
  await go(pc,'serviceMode')
  const state=await (await response).json()
  await button(pc,'开始准备维护').waitFor()
  const beijing=ts=>new Date(ts+8*3600000).toISOString().slice(0,16)
  const expected=beijing((Math.ceil(state.now/60000)+45)*60000)
  assert.equal(await field(pc,'预计恢复时间').inputValue(),expected)
  assert.equal(await field(pc,'维护说明').inputValue(),'牌桌维护，请稍后再来。')
  await field(pc,'维护说明').fill('本次调整')
  await click(pc,'刷新')
  await pc.waitForFunction(()=>!document.querySelector('main button:disabled'))
  assert.equal(await field(pc,'维护说明').inputValue(),'本次调整')
  await field(pc,'预计恢复时间').fill('2020-01-01T00:00')
  await click(pc,'开始准备维护')
  await text(pc,'请选择晚于当前北京时间')
  await click(pc,'重填默认值')
  await finish(await dialog(pc,'开始准备维护'))
  await button(pc,'取消准备').waitFor()
  await field(phone,'默认维护说明').fill('下次维护')
  await finish(await dialog(phone,'复核设置'))
  await text(phone,'保存系统设置成功')
  await click(pc,'刷新')
  await text(pc,'牌桌维护，请稍后再来。')
  assert.equal(await field(pc,'维护说明').inputValue(),'牌桌维护，请稍后再来。')
  assert.equal(await button(pc,'重填默认值').count(),0)
  await finish(await dialog(pc,'取消准备'))
  await button(pc,'开始准备维护').waitFor()
  assert.equal(await field(pc,'维护说明').inputValue(),'下次维护')
  await field(phone,'默认维护说明').fill('撤权前草稿')
  const pending = await dialog(phone,'复核设置')
  db.exec('DELETE FROM admin_sessions WHERE uid=4')
  await finish(pending)
  await button(phone,'登录后台').waitFor()
  assert.doesNotMatch(await phone.innerText('body'),/撤权前草稿|下次维护|系统设置/)
  console.log('✓ 洛杉矶时区预填北京时间、过期拒绝、当前维护不变、复核期间撤权')
}
try {
  seed()
  server=createServer({accounts:{dbPath,sendCode:async()=>{throw Error('测试不发信')}},voice:{origin:'http://127.0.0.1'}})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  base='http://127.0.0.1:'+server.address().port
  db=new DatabaseSync(dbPath)
  browser=await chromium.launch({channel:process.argv.includes('--edge')?'msedge':'chrome',args:['--no-proxy-server']})
  const pc=await page(1,1366,768,'monitoring')
  const admin=await page(2,1366,768,'monitoring')
  await text(admin,'近 60 分钟异常')
  await readOnly(admin)
  await admin.close()
  const viewer=await page(3,360,844,'monitoring')
  await monitor(pc,viewer)
  await readOnly(viewer)
  await go(viewer,'monitoring')
  await text(viewer,'近 60 分钟异常')
  await polling(viewer)
  const phone=await page(4,360,844,'monitoring')
  await checkMenus(pc,phone)
  await voice(pc,phone)
  await settings(pc,phone)
  await maintenance(pc,phone)
  assert.deepEqual(errors,[])
} catch(error) {
  for (const context of browser?.contexts() ?? []) {
    for (const p of context.pages()) console.error((await p.innerText('body',{timeout:1500}).catch(()=>p.url())).slice(-550))
  }
  throw error
} finally {
  await browser?.close()
  db?.close()
  if (server) await new Promise(resolve=>server.close(resolve))
  await rm(dir,{recursive:true,force:true,maxRetries:8})
}
