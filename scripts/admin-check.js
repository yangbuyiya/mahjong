// End-to-end on loopback. All accounts, mail, credentials and game data are disposable.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHistory } from '../server/account/history.js'
import { gameIndex } from '../server/admin/games-index.js'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const dir = await mkdtemp(join(tmpdir(),'mahjong-console-'))
const shots = process.argv.includes('--screenshots')
const inbox = new Map(), errors = [], states = new Map()
const sent=[], inspected=[]
const password = 'local-fixture-pass'
const owner = {email:'owner@example.test',name:'青竹'}
const colleague = {email:'staff@example.test',name:'云杉'}
let url, browser, offset = 0
const server = createServer({
  accounts: {dbPath:join(dir,'mahjong.sqlite'),now:()=>Date.now()+offset,
    mail:{
      config:{host:'smtp.example.test',port:465,tls:'TLS',from:'n***@example.test',mode:'auto'},
      async check(mode){inspected.push(mode);return {source:'doh'}},
      async test(email){sent.push(email);return {source:'doh'}},
      async alert(){throw Error('测试场景不应产生备份失败告警')},
    },
    sendCode:async ({email,code})=>inbox.set(email,code)},
  voice:{origin:'http://127.0.0.1'},
  timings:{turn:300000, bot:300000, exchange:300000, lack:300000},
})
const field = (p,name)=>p.getByLabel(name,{exact:true})
const button = (p,name)=>p.getByRole('button',{name,exact:true})
const click = (p,name)=>button(p,name).click()
const after = (p,path)=>p.waitForResponse(r=>r.url().split('?')[0]===url+'/api/admin/'+path)
async function shot(p,name) {
  if (shots) await p.screenshot({path:'.tmp/admin/'+name+'.png',animations:'disabled',fullPage:true})
}
async function page(width,height,mobile=false) {
  const p = await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile})
  p.setDefaultTimeout(10000)
  p.on('pageerror',err=>errors.push(err.message))
  p.on('websocket',ws=>{
    if (p.url().includes('/admin/')) errors.push('管理页不应连接游戏')
    if (!ws.url().endsWith('/ws')) return
    ws.on('framereceived',({payload})=>{
      const msg=JSON.parse(payload)
      if(msg.type==='state') states.set(p,msg)
    })
  })
  return p
}
function getCode() {
  const stdout = execFileSync(process.execPath,['server/admin/setup-code.js'],{
    env:{...process.env, MAHJONG_DATA_DIR:dir, SMTP_ENABLED:'true'},encoding:'utf8',
  })
  const code = stdout.match(/[0-9a-f]{32}/)?.[0]
  assert.ok(code,'服务器没有输出初始化码')
  return code
}
async function game(p,person,login=false) {
  async function post(path,data) {
    const res=await p.request.post(url+'/api/account/'+path,{headers:{origin:url},data})
    const json=await res.json()
    assert.ok(res.ok(),json.error)
    return json.user
  }
  const {email,name}=person
  if (!login) await post('code',{email,purpose:'register'})
  const user=await post(login?'login':'register',login?{email,password}:
    {email,name,code:inbox.get(email),password})
  person.uid=user.uid
  await p.addInitScript(()=>Object.assign(localStorage,
    {variant:'hongzhong',skin:'classic',voice:'off',music:'off',sound:'off'}))
  await p.addInitScript(()=>{
    const peers=new Set()
    window.RTCPeerConnection=class extends RTCPeerConnection {
      constructor(...args) {super(...args); peers.add(this)}
    }
    window.receivedPackets=async()=>{
      let packets=0
      for(const peer of peers) {
        if(peer.connectionState!=='connected') continue
        const reports=await peer.getStats()
        for(const entry of reports.values()) {
          if(entry.type==='inbound-rtp' && entry.kind==='audio') packets+=entry.packetsReceived
        }
      }
      return packets
    }
  })
  await p.goto(url)
  await p.waitForSelector('#net.online',{state:'attached'})
}
async function call(p) {
  await p.click('[data-vc=toggle]')
  await p.click('[data-vc=join]')
  await p.waitForSelector('#voice-chat[data-status=joined]')
  if (!await p.isVisible('#vc-panel')) await p.click('[data-vc=toggle]')
  await p.click('[data-vc=open]')
  await p.waitForSelector('#voice-chat[data-mode=open]')
  if (await p.isVisible('#vc-panel')) await p.click('[data-vc=close]')
}
async function play(a,b) {
  await game(a,owner)
  await game(b,colleague)
  await a.click('[data-do=create]')
  const code=await a.innerText('#digits')
  await b.click('[data-do=join]')
  await b.fill('#code',code)
  await b.click('[data-action=join] button')
  await b.waitForSelector('#digits')
  await Promise.all([call(a),call(b)])
  await a.click('#waiting [data-do=fillBots]')
  await a.click('#modal button[type=submit]')
  for(const p of [a,b]) {
    await p.waitForSelector('#hand .tile')
    await p.waitForFunction(async()=>await window.receivedPackets()>0)
    assert.ok(!await p.evaluate(()=>performance.getEntriesByType('resource').some(r=>r.name.includes('/admin/'))))
  }
}
async function credentials(p,person) {
  await field(p,'游戏邮箱').fill(person.email)
  await field(p,'密码').fill(password)
}
async function initialize(p) {
  const guest=createServer()
  guest.listen(0,'127.0.0.1')
  await once(guest,'listening')
  try {
    await p.goto('http://127.0.0.1:'+guest.address().port+'/admin/')
    await p.getByText('账号服务未开启').waitFor()
    assert.equal(await p.locator('input').count(),0)
  } finally {await new Promise(resolve=>guest.close(resolve))}
  await p.goto(url+'/admin/')
  await field(p,'初始化码').waitFor()
  await shot(p,'setup')
  for(const action of ['取消','过期','确认初始化']) {
    const code=getCode()
    await field(p,'初始化码').fill(code)
    await credentials(p,owner)
    await click(p,'验证身份')
    await button(p,'确认初始化').waitFor()
    assert.ok((await p.innerText('body')).includes(owner.name))
    const storage=await p.evaluate(()=>JSON.stringify([location.href,localStorage,sessionStorage]))
    assert.ok(!storage.includes(code) && !storage.includes(password))
    if(action==='过期') offset=130000
    await click(p,action==='过期'?'确认初始化':action)
    if(action!=='确认初始化'){
      await field(p,'初始化码').waitFor()
      offset=0
      assert.equal(await field(p,'初始化码').inputValue(),'')
      assert.equal(await field(p,'密码').inputValue(),'')
    }
  }
  await button(p,'登录后台').waitFor()
  await p.goBack()
  await p.goForward()
  await button(p,'登录后台').waitFor()
  await p.reload()
  await button(p,'登录后台').waitFor()
  assert.equal(await field(p,'初始化码').count(),0)
  assert.equal(await field(p,'密码').inputValue(),'')
  await shot(p,'login')
}
async function login(p,person) {
  await credentials(p,person)
  const load=after(p,'overview')
  await click(p,'登录后台')
  const res=await load
  assert.equal(res.status(),200)
  await button(p,'近 7 天').waitFor()
  return res.json()
}
async function navigate(p,name) {
  const menu=button(p,'打开导航')
  if(await menu.isVisible()) await menu.click()
  await p.getByRole('link',{name,exact:true}).click()
}
async function changeRole(p,role,initial=false,conflict=false) {
  if(initial) {
    await click(p,'添加管理员')
    await field(p,'玩家编号').fill(String(colleague.uid))
    await click(p,'查找账号')
  } else {
    await p.locator('tr:visible,article:visible,li:visible').filter({hasText:colleague.name}).getByRole('button',{name:'调整权限'}).first().click()
  }
  if(conflict) {
    await p.route('**/api/admin/admins/change',r=>r.fulfill({status:409,json:{error:'名单已更新'}}),{times:1})
    await field(p,'目标角色').selectOption(role)
    await click(p,'下一步')
    await click(p,'确认变更')
    await click(p,'重新核对')
  }
  await field(p,'目标角色').selectOption(role)
  await field(p,'变更原因').selectOption(role==='remove'?'departure':'appointment')
  await click(p,'下一步')
  const changed=after(p,'admins/change')
  await click(p,'确认变更')
  const res=await changed
  assert.ok(res.ok(),'授权失败 '+res.status())
  await button(p,'确认变更').waitFor({state:'hidden'})
}
async function checkOverview(p) {
  await p.locator('.line svg').waitFor()
  const tick=after(p,'overview')
  await p.clock.fastForward(16000)
  assert.equal((await tick).request().headers()['x-admin-activity'],undefined)
  const visibility=hidden=>p.evaluate(value=>{
    Object.defineProperty(document,'hidden',{value,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  },hidden)
  await visibility(true)
  const automatic=[]
  const observe=r=>{ if(r.url().endsWith('/overview')) automatic.push(r) }
  p.on('request',observe)
  await p.clock.fastForward(32000)
  assert.equal(automatic.length,0)
  const restored=after(p,'overview')
  await visibility(false)
  assert.ok((await restored).ok())
  p.off('request',observe)
  const trend=p.waitForResponse(r=>r.url().endsWith('/api/admin/trends?days=30'))
  await click(p,'近 30 天')
  const data=await (await trend).json()
  assert.equal(data.series.length,30)
  assert.equal(data.series[0].coverage,'missing')
  assert.equal(data.series.at(-1).active,2)
  await p.locator('.pie svg path').first().waitFor()
  await p.getByText('暂无分类',{exact:true}).waitFor()
  await p.locator('summary').click()
  assert.equal(await p.locator('.daily>div').count(),30)
  assert.match(await p.locator('.daily>div').last().innerText(),/活跃 2\s*· 结算 0/)
  assert.match(await p.locator('.daily>div').first().innerText(),/暂无数据/)
  await p.locator('summary').click()
  await shot(p,'overview')
  await p.route('**/api/admin/overview',route=>route.abort(),{times:1})
  await click(p,'刷新')
  await p.getByText(/失败|异常|重试|过期/).first().waitFor()
  const retry=after(p,'overview')
  await click(p,'刷新')
  assert.equal((await retry).status(),200)
}
// Put one completed mixed hand beside the live hand. The latter must never
// appear in the export after dissolution. Only use the disposable test DB.
function previousHand() {
  const db=new DatabaseSync(join(dir,'mahjong.sqlite'))
  try {
    const seats=[owner,colleague,{name:'访客'},{name:'电脑',bot:true}]
      .map(({name,uid,bot})=>({name,uid,bot:!!bot}))
    const roster={mode:'match',round:1,seats}
    const game={phase:'over',variant:'sichuan',reason:'胡牌结算',
      players:[-2,6,-2,-2].map(score=>({score})),
      statement:{winners:[{seat:1,type:'zimo'}],transfers:[]}}
    createHistory(db).save(roster,game,'earlier',Date.now())
    const index=gameIndex(db)
    assert.equal(index.progress(),null)
    index.close()
  } finally { db.close() }
}
async function checkOperations(p,other,next) {
  previousHand()
  async function act(label,path,input,value) {
    await click(p,label)
    if(input) {
      const f=field(p,input)
      if(input==='封禁期限') await f.selectOption(value)
      else await f.fill(value)
    }
    await click(p,'下一步')
    const request=after(p,path)
    await click(p,'确认'+label)
    const response=await request
    assert.equal(response.status(),200,path)
    await button(p,'确认'+label).waitFor({state:'hidden'})
    return response.json()
  }
  async function player() {
    await navigate(p,'玩家管理')
    await field(p,'玩家编号').fill(String(colleague.uid))
    await click(p,'查询')
    await click(p,'查看详情')
  }
  await player()
  await act('添加备注','players/note','备注内容','已核对房间信息')
  await p.getByText('已核对房间信息',{exact:true}).waitFor()
  await act('纠正昵称','players/rename','新昵称','青松')
  await act('封禁账号','players/ban','封禁期限','7')
  await other.locator('#notice').filter({hasText:'仅可继续本局'}).waitFor()
  await act('取消封禁','players/unban')
  await other.locator('#notice').filter({hasText:'已取消'}).waitFor()
  await act('封禁账号','players/ban','封禁期限','1')
  await button(p,'取消封禁').waitFor()
  await shot(p,'players')
  assert.equal(states.get(other).screen,'game')
  await click(p,'查看房间')
  await button(p,'发送通知').waitFor()
  await shot(p,'rooms')
  await p.setViewportSize({width:360,height:800})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const result=await act('发送通知','rooms/notify','通知内容','请留意 <b>本局</b> 进度')
  assert.equal(result.sent,2)
  await other.locator('#notice').filter({hasText:'<b>本局</b>'}).waitFor()
  assert.equal(await other.locator('#notice b').count(),0)
  await act('解散房间','rooms/dissolve')
  for(const device of [other,next]) await device.waitForSelector('body[data-screen=lobby]')
  await player()
  await button(p,'解除封禁').waitFor()
  await shot(p,'ban-mobile')
  const login=()=>other.request.post(url+'/api/account/login',{headers:{origin:url},data:{email:colleague.email,password}})
  assert.equal((await login()).status(),403,'被封禁的账号应拒绝登录')
  await act('解除封禁','players/unban')
  const unbanned=await login()
  assert.equal(unbanned.status(),200,'解封后应可重新登录'+(unbanned.ok()?'':'，'+(await unbanned.json()).error))
  await click(p,'查看战绩')
  await click(p,'查看详情')
  const table=p.getByRole('table',{name:'四家结算'})
  await table.waitFor()
  assert.equal(await table.locator('tbody tr').count(),4)
  assert.ok((await table.innerText()).includes(colleague.name))
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await p.setViewportSize({width:1440,height:940})
  await shot(p,'games')
  await click(p,'返回')
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10)
  for(const label of ['开始日期','结束日期']) await field(p,label).fill(today)
  const query=after(p,'games')
  await click(p,'查询')
  const filtered=await (await query).json()
  assert.equal(filtered.total,1)
  assert.ok(!filtered.items[0].anomaly)
  await click(p,'导出 CSV')
  const download=p.waitForEvent('download')
  await click(p,'确认导出')
  const csv=await (await (await download).createReadStream()).toArray()
  const text=Buffer.concat(csv).toString('utf8')
  assert.ok(text.includes('自摸') && !text.includes(colleague.name) && !text.includes('青松'))
  await navigate(p,'数据概览')
  await p.locator('.line svg').waitFor()
  console.log('✓ 备注、改名、延后封禁与取消、通知、解散、解封、四家战绩与脱敏导出')
}
async function checkMailScroll(p,name) {
  const bar=p.locator('.main > header')
  assert.equal(await bar.locator('h1').innerText(),'邮件管理')
  const logout=button(p,'退出登录')
  await p.evaluate(()=>scrollTo(0,0))
  const start=await bar.boundingBox()
  assert.equal(start.y,0)
  if (shots) await p.screenshot({path:'.tmp/admin/'+name+'-top.png'})
  await p.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight))
  const offset=await p.evaluate(()=>scrollY)
  assert.ok(offset>start.height,'邮件记录页必须实际发生滚动')
  assert.deepEqual(await bar.boundingBox(),start)
  assert.ok(await logout.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }),'滚动后退出按钮仍可操作')
  if (shots) await p.screenshot({path:'.tmp/admin/'+name+'-bottom.png'})
  const filter=field(p,'开始日期')
  await filter.evaluate(el=>el.scrollIntoView({block:'start'}))
  assert.ok((await filter.boundingBox()).y>=start.height,'日期筛选不应被顶栏遮挡')
  await p.evaluate(()=>scrollTo(0,0))
  console.log('✓',name,'向下滚动',offset,'px，顶栏位置不变，退出按钮和筛选框无遮挡')
}
async function maintenance(p,tablePlayer) {
  async function confirm(name,path) {
    await click(p,name)
    const dialog=p.getByRole('dialog')
    await dialog.waitFor()
    const response=after(p,path)
    await dialog.getByRole('button',{name:'确认',exact:true}).click()
    const r=await response
    const result=await r.json()
    assert.ok(r.ok(),name+' '+JSON.stringify(result))
    await dialog.waitFor({state:'hidden'})
    return result
  }
  await navigate(p,'全服公告')
  await click(p,'新建公告')
  await field(p,'标题').fill('今日更新预告')
  await field(p,'正文').fill('预计稍后升级，请各位牌友正常完成本局。')
  await field(p,'局内通知').check()
  await field(p,'入厅弹窗').check()
  await click(p,'保存草稿')
  await confirm('复核发布','announcements/publish')
  await tablePlayer.locator('#site-table').waitFor()
  assert.equal(await tablePlayer.locator('#site-read[open]').count(),0)
  await tablePlayer.locator('#site-toggle').click()
  await tablePlayer.getByText('预计稍后升级，请各位牌友正常完成本局。',{exact:true}).waitFor()
  await shot(tablePlayer,'announcement-table')
  await tablePlayer.locator('#site-toggle').click()
  await confirm('撤回公告','announcements/withdraw')
  await tablePlayer.locator('#site-table').waitFor({state:'hidden'})
  await navigate(p,'全服维护')
  await field(p,'维护说明').fill('例行升级，正在进行的单局可继续打完。')
  await field(p,'预计恢复时间').fill(new Date(Date.now()+9*3600000).toISOString().slice(0,16))
  await confirm('开始准备维护','serviceMode/prepare')
  await tablePlayer.locator('body[data-service=preparing]').waitFor()
  await button(p,'确认维护前备份').waitFor()
  assert.ok(await button(p,'确认维护前备份').isDisabled())
  await shot(p,'service-active')
  await confirm('取消准备','serviceMode/cancel')
  await tablePlayer.locator('body[data-service=open]').waitFor()
  assert.equal(states.get(tablePlayer).screen,'game')
  console.log('✓ 在局公告发布和撤回、准备期间阻止提前备份、取消准备后继续原桌')
  await navigate(p,'数据库管理')
  assert.equal(await field(p,'启用自动备份').isChecked(),false)
  assert.equal(await field(p,'执行时间').inputValue(),'04:00')
  assert.equal(await field(p,'保留天数').inputValue(),'7')
  await field(p,'启用自动备份').check()
  const plan=await confirm('保存计划','database/schedule')
  assert.ok(plan.policy.enabled)
  const table=p.getByRole('table',{name:'维护记录'})
  for (const [label,key] of [['完整性检查','check'],['立即备份','backup']]) {
    const result=await confirm(label,'database/'+key)
    const row=table.locator('tr').filter({hasText:result.jobId})
    await row.filter({hasText:key==='check'?'检查正常':'成功'}).waitFor({timeout:20000})
    assert.ok(!await row.locator('a').count())
    if(key==='backup'){
      const snapshot=new DatabaseSync(join(dir,'backups',result.jobId+'.sqlite'),{readOnly:true})
      try {
        assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
        assert.equal(snapshot.prepare('SELECT COUNT(*) n FROM game_snapshots').get().n,1)
      } finally { snapshot.close() }
    }
  }
  await shot(p,'database')
  await navigate(p,'邮件管理')
  for(const [label,mode] of [['普通巡检','normal'],['无缓存巡检','fresh']]) {
    const result=await confirm(label,'mail/check')
    assert.ok(result.jobId)
    await p.locator('.summary>div').filter({hasText:label}).filter({hasText:'认证通过'}).waitFor({timeout:20000})
    assert.ok(inspected.includes(mode))
    assert.equal(sent.length,0)
  }
  const custom='delivery@example.test'
  await field(p,'自定义邮箱').check()
  await field(p,'测试收件邮箱').fill(custom)
  await click(p,'发送测试邮件')
  const modal=p.getByRole('dialog')
  assert.ok((await modal.innerText()).includes(custom))
  await modal.getByRole('button',{name:'取消',exact:true}).click()
  await modal.waitFor({state:'hidden'})
  assert.equal(sent.length,0)
  await field(p,'自定义邮箱').check()
  await field(p,'测试收件邮箱').fill(custom)
  await confirm('发送测试邮件','mail/test')
  await button(p,'确认实收').waitFor()
  assert.deepEqual(sent,[custom])
  assert.ok(!(await p.innerText('body')).includes(custom))
  assert.ok(await field(p,'本人注册邮箱').isChecked())
  assert.ok(!p.url().includes(custom))
  await checkMailScroll(p,'mail')
  await shot(p,'mail')
  await p.setViewportSize({width:360,height:820})
  await confirm('确认实收','mail/confirm')
  await button(p,'确认实收').waitFor({state:'hidden'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await checkMailScroll(p,'mail-mobile')
  await shot(p,'mail-mobile')
  await navigate(p,'数据库管理')
  await table.waitFor()
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await shot(p,'database-mobile')
  await p.setViewportSize({width:1440,height:940})
  console.log('✓ 在局检查和在线快照、计划确认、普通与无缓存巡检、自定义单邮箱及模拟实收确认')
}
async function run() {
  const phone=await page(844,390,true), other=await page(1024,680)
  await play(phone,other)
  const before=states.get(phone)
  assert.equal(before.screen,'game')
  const pc=await page(1440,940), small=await page(360,800,true)
  await pc.clock.install()
  await initialize(pc)
  const snapshot=await login(pc,owner)
  assert.deepEqual([snapshot.registered,snapshot.onlineAccounts,snapshot.gameConnections,
    snapshot.voiceConnections,snapshot.activeRooms],[2,2,2,2,1])
  await checkOverview(pc)
  console.log('✓ 服务器取码、向导取消和确认、两端身份、趋势切换与失败恢复')
  await navigate(pc,'管理员授权')
  await changeRole(pc,'viewer',true,true)
  await shot(pc,'members')
  await small.goto(url+'/admin/')
  await login(small,colleague)
  for (const name of ['数据库管理','邮件管理']) {
    assert.equal(await small.getByRole('link',{name}).count(),0)
  }
  assert.equal(await small.getByRole('link',{name:'管理员授权'}).count(),0)
  assert.ok(await small.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await shot(small,'mobile')
  await pc.setViewportSize({width:360,height:800})
  await changeRole(pc,'admin')
  assert.ok(await pc.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await pc.setViewportSize({width:1440,height:940})
  await click(small,'刷新')
  await button(small,'登录后台').waitFor()
  await login(small,colleague)
  await navigate(small,'操作日志')
  await click(small,'查询')
  await shot(small,'audit-mobile')
  await pc.reload()
  await navigate(pc,'操作日志')
  await button(pc,'查询').waitFor()
  await pc.locator('.pager').waitFor()
  const delayed=Promise.withResolvers()
  const intercepted=Promise.withResolvers()
  await pc.route('**/api/admin/audit*',async route=>{
    const response=await route.fetch({timeout:10000}).catch(intercepted.reject)
    if(!response) return route.abort()
    intercepted.resolve()
    await delayed.promise
    await route.fulfill({response}).catch(()=>{})
  },{times:1})
  await click(pc,'查询')
  await Promise.race([intercepted.promise,new Promise((_,reject)=>{
    setTimeout(()=>reject(Error('没有收到日志查询请求')),10000).unref()
  })])
  await click(pc,'退出登录')
  await button(pc,'登录后台').waitFor()
  await login(pc,colleague)
  delayed.resolve()
  assert.equal(await pc.getByRole('link',{name:'管理员授权'}).count(),0)
  assert.ok(!(await pc.innerText('body')).includes(owner.name))
  await click(pc,'退出登录')
  await login(pc,owner)
  await navigate(pc,'管理员授权')
  await changeRole(pc,'remove')
  await click(small,'查询')
  await button(small,'登录后台').waitFor()
  await navigate(pc,'操作日志')
  const turn=pc.waitForResponse(r=>new URL(r.url()).searchParams.get('page')==='2')
  await click(pc,'下一页')
  assert.equal((await (await turn).json()).page,2)
  await field(pc,'人员编号').fill(String(colleague.uid))
  const audit=after(pc,'audit')
  await click(pc,'查询')
  assert.ok((await (await audit).json()).items.length>0)
  await shot(pc,'audit')
  await navigate(pc,'数据概览')
  const refreshed=after(pc,'overview')
  await click(pc,'刷新')
  const live=await (await refreshed).json()
  assert.deepEqual([live.onlineAccounts,live.gameConnections,live.voiceConnections,live.activeRooms],[2,2,2,1])
  await click(pc,'退出登录')
  await button(pc,'登录后台').waitFor()
  console.log('✓ 授权、改权、撤权、日志筛选、手机竖屏、独立退出')
  for(const p of [phone,other]) {
    await p.waitForSelector('#voice-chat[data-status=joined][data-mode=open]')
    const received=await p.evaluate(()=>window.receivedPackets())
    await p.waitForFunction(async last=>await window.receivedPackets()>last,received)
    assert.equal(states.get(p).screen,'game')
  }
  assert.equal(states.get(phone).deadline,before.deadline)
  assert.equal(states.get(phone).seat,before.seat)
  assert.deepEqual(states.get(phone).game.hand,before.game.hand)
  const next=await page(1200,800)
  await game(next,owner,true)
  await next.click('[data-takeover=yes]')
  await next.waitForSelector('#hand .tile')
  await phone.waitForSelector('body[data-screen=lobby]')
  assert.deepEqual(states.get(next).game.hand,before.game.hand)
  assert.equal(states.get(next).deadline,before.deadline)
  console.log('✓ 后台操作不干扰游戏、语音和倒计时，新的游戏登录仍可接管')
  await pc.goto(url+'/admin/')
  await login(pc,owner)
  await maintenance(pc,next)
  assert.equal(states.get(next).deadline,before.deadline)
  assert.deepEqual(states.get(next).game.hand,before.game.hand)
  await checkOperations(pc,other,next)
  offset=13*60*60*1000
  await click(pc,'刷新')
  await button(pc,'登录后台').waitFor()
  assert.deepEqual(errors,[])
}
try {
  if(shots) await mkdir('.tmp/admin',{recursive:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  url='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({channel:process.argv.includes('--edge')?'msedge':'chrome',
    args:['--no-proxy-server','--enable-unsafe-swiftshader','--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']})
  await run()
  console.log('✓ 已过期会话退回登录页，浏览器无脚本错误')
} finally {
  await browser?.close()
  await new Promise(resolve=>server.close(resolve))
  await rm(dir,{recursive:true,force:true})
}
