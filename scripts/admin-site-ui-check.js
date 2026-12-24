// Only uses a disposable local database and a loopback game server.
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

const root = await mkdtemp(join(tmpdir(),'mahjong-admin-site-'))
const dbPath = join(root,'mahjong.sqlite')
const roles = {super:1,admin:2,viewer:3}
const button = (p,name)=>p.getByRole('button',{name,exact:true})
const click = (p,name)=>button(p,name).click()
const field = (p,name)=>p.getByLabel(name,{exact:true})
const text = (p,value)=>p.getByText(value,{exact:true}).first().waitFor()
const future = new Date(Date.now()+10*3600000).toISOString().slice(0,16)
const errors = []
const body = '首行 <img src="/injected"> https://example.test/\n第二行 🀄'
let browser,server,db,base

function seed() {
  const accounts = openAccounts({dbPath})
  try {
    initialize(accounts.db,true)
    for (const [role,uid] of Object.entries(roles)) {
      accounts.db.prepare('INSERT INTO accounts(uid,name,email,salt,verifier) VALUES(?,?,?,randomblob(16),randomblob(32))')
        .run(uid,['青竹','云杉','清溪'][uid-1],role+'@example.test')
      accounts.db.prepare('INSERT INTO admin_roles VALUES(?,?,1)').run(uid,role)
    }
    accounts.db.exec('UPDATE admin_state SET initialized=1,version=1')
  } finally { accounts.close() }
}
async function session(p,role) {
  const token = random(), now = Date.now()
  db.prepare('INSERT INTO admin_sessions VALUES(?,?,1,1,?,?,?)').run(digest(token),roles[role],now,now,now+3600000)
  await p.context().addCookies([{name:'mj_admin_session',value:token,url:base,httpOnly:true,sameSite:'Strict'}])
}
async function page(role,width,path) {
  const mobile = width===360
  const p = await browser.newPage({viewport:{width,height:mobile?844:950},hasTouch:mobile,isMobile:mobile,timezoneId:'America/Los_Angeles'})
  p.setDefaultTimeout(10000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{ if (r.url().endsWith('/injected')) errors.push('公告触发了外部请求') })
  await session(p,role)
  await p.goto(base+'/admin/#'+path)
  await p.locator('.workspace').waitFor()
  return p
}
async function layout(p,name) {
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' 横向溢出')
  if (process.argv.includes('--screenshots')) {
    const mobile = p.viewportSize().width===360
    await p.screenshot({path:'.tmp/admin-site/'+name+(mobile?'-mobile':'')+'.png',animations:'disabled',fullPage:mobile})
  }
}
async function captureScroll(pc) {
  // Record what is actually visible. A stitched page can place a fixed footer
  // in the middle of the image even when it stays pinned during scrolling.
  const read=()=>pc.evaluate(()=>({
    width:innerWidth,height:innerHeight,page:document.documentElement.scrollHeight,
    top:scrollY,footer:document.querySelector('.rail-foot').getBoundingClientRect().bottom,
    header:document.querySelector('.main > header').getBoundingClientRect().top
  }))
  await pc.evaluate(()=>scrollTo(0,0))
  const start=await read()
  await layout(pc,'admin-service-mode')
  await pc.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight))
  const end=await read()
  await layout(pc,'admin-service-mode-bottom')
  console.log('维护页滚动前后',start,end)
  assert.equal(start.top,0)
  assert.equal(end.top,Math.max(0,start.page-start.height))
  for (const sample of [start,end]) {
    assert.ok(Math.abs(sample.footer-sample.height)<1)
    assert.equal(sample.header,0,'滚动时管理顶栏应始终贴住窗口顶部')
  }
  await pc.evaluate(()=>scrollTo(0,0))
}
async function checkRail(pc,phone) {
  const original=pc.viewportSize()
  for (const viewport of [original,{width:1100,height:500},{width:1366,height:1200}]) {
    await pc.setViewportSize(viewport)
    const bounds=await pc.evaluate(()=>{
      const rect=selector=>document.querySelector(selector).getBoundingClientRect()
      const height=document.documentElement.scrollHeight
      scrollTo(0,0)
      const railBottom=rect('#rail').bottom
      const footerTop=rect('.rail-foot').top
      scrollTo(0,height)
      const nav=document.querySelector('#rail nav')
      nav.scrollTop=nav.scrollHeight
      const result={
        filled:Math.abs(railBottom-height)<1,
        pinned:Math.abs(rect('.rail-foot').bottom-innerHeight)<1 &&
          Math.abs(rect('.rail-foot').top-footerTop)<1 && rect('.brand').top>=0,
        lastVisible:rect('nav a:last-child').bottom<=rect('.rail-foot').top,
        scrollable:nav.scrollHeight>nav.clientHeight,
        fits:document.documentElement.scrollWidth<=innerWidth,
        height,
      }
      nav.scrollTop=0
      scrollTo(0,0)
      return result
    })
    assert.ok(bounds.filled && bounds.pinned && bounds.lastVisible && bounds.fits,JSON.stringify({viewport,bounds}))
    if (viewport.height===500) assert.ok(bounds.scrollable && bounds.height>500)
    if (viewport.height===1200) assert.equal(bounds.height,1200)
  }
  await pc.setViewportSize(original)
  assert.ok(await phone.locator('#rail').isHidden())
  await click(phone,'打开导航')
  await phone.locator('#rail nav a').last().scrollIntoViewIfNeeded()
  await click(phone,'关闭导航')
  assert.ok(await phone.locator('#rail').isHidden())
  console.log('✓ 侧栏贯穿整页，长短页滚动、矮窗口菜单与手机抽屉正常')
}
async function submit(p,name,cancel=false) {
  await click(p,name)
  const dialog = p.getByRole('dialog')
  await dialog.waitFor()
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),'确认框横向溢出')
  await click(dialog,cancel?'取消':'确认')
  await dialog.waitFor({state:'hidden'})
}
async function createNotice(p,title) {
  await click(p,'新建公告')
  await field(p,'公告类型').selectOption('update')
  await field(p,'标题').fill(title)
  await field(p,'正文').fill(body)
  await field(p,'入厅弹窗').check()
  await field(p,'局内通知').check()
  await layout(p,'admin-announcements')
  assert.equal(await p.locator('.preview img,.preview a').count(),0)
  assert.equal(await p.locator('.preview article p').textContent(),body)
  await click(p,'保存草稿')
  await button(p,'复核发布').waitFor()
}
async function announcements(a,b,c) {
  await createNotice(a,'春日牌局更新')
  await submit(a,'复核发布',true)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM site_editions WHERE status='live'").get().n,0)
  await field(a,'定时发布').check()
  await field(a,'发布时间').fill(future)
  await submit(a,'复核发布')
  await button(a,'取消排期').waitFor()
  assert.equal(db.prepare('SELECT startAt FROM site_editions').get().startAt,Date.parse(future+'+08:00'))
  await submit(a,'取消排期')
  await submit(a,'复核发布')
  await button(a,'撤回公告').waitFor()
  await field(a,'标题').fill('修订后的牌局更新')
  await click(a,'保存草稿')
  await button(a,'复核更正版').waitFor()
  await c.reload()
  await text(c,'春日牌局更新')
  assert.equal(await field(c,'公告状态').count(),0)
  assert.equal(await button(c,'新建公告').count(),0)
  await click(c,'查看详情')
  await text(c,'春日牌局更新')
  assert.doesNotMatch(await c.innerText('main'),/修订后的牌局更新|更正草稿|历史版本|撤回公告/)
  await layout(c,'admin-public-notice')
  await b.reload()
  await field(b,'公告状态').selectOption('live')
  await field(b,'公告类型').selectOption('update')
  await click(b,'查询')
  await click(b,'查看详情')
  await button(b,'复核更正版').waitFor()
  await click(a,'复核更正版')
  await a.getByRole('dialog').waitFor()
  await field(b,'标题').fill('最新牌局更新')
  await click(b,'保存草稿')
  await button(b,'复核更正版').waitFor()
  await click(a,'确认')
  await click(a,'重新核对并载入最新内容')
  await button(a,'复核更正版').waitFor()
  assert.equal(await field(a,'标题').inputValue(),'最新牌局更新')
  await submit(a,'复核更正版')
  await text(a,'历史版本')
  await submit(a,'撤回公告')
  await text(a,'已撤回')
  await c.reload()
  await text(c,'暂无符合条件的公告')
  await click(b,'返回列表')
  await createNotice(b,'新建草稿')
  await click(b,'复核发布')
  await b.getByRole('dialog').waitFor()
  db.exec('DELETE FROM admin_sessions WHERE uid=2')
  await click(b,'确认')
  await button(b,'登录后台').waitFor()
  assert.doesNotMatch(await b.innerText('body'),/新建草稿|最新牌局更新/)
  console.log('✓ 公告纯文本、渠道、排期、取消、只读范围、并发更新、历史、撤回、撤权')
}

async function maintenance(p,readers,pc) {
  const player = await browser.newPage()
  player.on('pageerror',e=>errors.push(e.message))
  let connected = 0
  player.on('websocket',ws=>{if(ws.url().endsWith('/ws')) connected++})
  await player.addInitScript(()=>Object.assign(localStorage,{voice:'off',music:'off',sound:'off'}))
  await player.goto(base)
  await player.waitForSelector('#net.online')
  await p.goto(base+'/admin/#serviceMode')
  await field(p,'维护说明').fill('本次更新牌桌体验，感谢耐心等待。')
  await field(p,'预计恢复时间').fill(future)
  await submit(p,'开始准备维护',true)
  assert.equal(db.prepare('SELECT phase FROM admin_service_mode').get().phase,'open')
  await submit(p,'开始准备维护')
  await button(p,'取消准备').waitFor()
  await player.waitForSelector('#site-prepare')
  assert.ok(await player.locator('[data-do=match]').isDisabled())
  for (const reader of readers) {
    await reader.goto(base+'/admin/#serviceMode')
    await text(reader,'准备维护')
    assert.equal(await reader.locator('main input').count(),0)
    assert.doesNotMatch(await reader.innerText('main'),/确认维护前备份|取消准备|维护周期|备份任务/)
  }
  await field(p,'维护说明').fill('正在更新牌桌体验。')
  await submit(p,'更新维护提示')
  await text(p,'正在更新牌桌体验。')
  await layout(p,'admin-service-ready')
  await submit(p,'确认维护前备份')
  await button(p,'恢复开放').waitFor({timeout:30000})
  await player.waitForSelector('body[data-screen=maintenance] #maintenance')
  assert.equal(await player.locator('#maintenance p').textContent(),'正在更新牌桌体验。')
  assert.ok(await player.locator('#lobby').isHidden())
  await layout(p,'admin-service-mode')
  assert.match(await p.innerText('main'),/校验通过.*可用/)
  assert.doesNotMatch(await p.innerText('main'),/失败|未通过/)
  await pc.goto(base+'/admin/#serviceMode')
  await button(pc,'恢复开放').waitFor()
  await captureScroll(pc)
  await checkRail(pc,p)
  await submit(p,'恢复开放')
  await button(p,'开始准备维护').waitFor()
  await player.waitForSelector('body[data-screen=lobby] #net.online')
  assert.ok(await player.locator('[data-do=match]').isEnabled())
  assert.equal(connected,2)
  await player.close()
  await p.goto(base+'/admin/#database')
  await p.getByText(/维护前 · 1/).waitFor()
  await p.goto(base+'/admin/#audit')
  await p.getByText(/维护周期 1/).first().waitFor()
  await p.goto(base+'/admin/#overview')
  await text(p,'正常开放')
  await p.locator('a.mode').click()
  await button(p,'开始准备维护').waitFor()
  await field(p,'维护说明').fill('取消准备测试')
  await field(p,'预计恢复时间').fill(future)
  await submit(p,'开始准备维护')
  await submit(p,'取消准备')
  await button(p,'开始准备维护').waitFor()
  console.log('✓ 直达路由、三角色、维护复核与取消、备份、正式维护、恢复、操作日志和概览')
}
async function polling(p) {
  await p.goto(base+'/admin/#serviceMode')
  await button(p,'开始准备维护').waitFor()
  const hidden = value=>p.evaluate(hidden=>{
    Object.defineProperty(document,'hidden',{value:hidden,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  },value)
  const automatic=[]
  p.on('request',r=>{if(r.url().endsWith('/serviceMode')) automatic.push(r)})
  await hidden(true)
  await p.clock.install()
  await p.clock.fastForward(15000)
  assert.equal(automatic.length,0)
  const response=()=>p.waitForResponse(r=>r.url().endsWith('/serviceMode'))
  const resumed=response()
  await hidden(false)
  await (await resumed).finished()
  await p.waitForFunction(()=>!document.querySelector('main .el-button:disabled'))
  const tick=response()
  await p.clock.fastForward(6000)
  await (await tick).finished()
  assert.equal(automatic.length,2)
  assert.ok(automatic.every(r=>!r.headers()['x-admin-activity']))
  await session(p,'viewer')
  await p.evaluate(()=>new BroadcastChannel('mj-admin-auth').postMessage('changed'))
  await text(p,'只读管理员')
  await text(p,'正常开放')
  assert.equal(await p.locator('main input').count(),0)
  console.log('✓ 隐藏暂停、回前台与自动刷新不续期、切换身份清屏')
}
try {
  seed()
  server=createServer({accounts:{dbPath,sendCode:async()=>{throw Error('测试不发信')}}})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  base='http://127.0.0.1:'+server.address().port
  db=new DatabaseSync(dbPath)
  browser=await chromium.launch({channel:process.argv.includes('--edge')?'msedge':'chrome',args:['--no-proxy-server']})
  const pc=await page('super',1366,'announcements')
  const mobile=await page('admin',360,'announcements')
  const viewer=await page('viewer',360,'announcements')
  await announcements(pc,mobile,viewer)
  await session(mobile,'admin')
  await mobile.reload()
  await text(mobile,'普通管理员')
  const phone=await page('super',360,'serviceMode')
  await maintenance(phone,[mobile,viewer],pc)
  await pc.reload()
  await polling(pc)
  assert.deepEqual(errors,[])
} catch (error) {
  for (const context of browser?.contexts()??[]) {
    for (const p of context.pages()) console.error((await p.innerText('body')).slice(-650))
  }
  throw error
} finally {
  await browser?.close()
  db?.close()
  if (server) await new Promise(resolve=>server.close(resolve))
  await rm(root,{recursive:true,force:true,maxRetries:8})
}
