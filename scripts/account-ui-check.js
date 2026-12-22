// node scripts/account-ui-check.js [--screenshots]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const mail = [], errors = []
const enabled = createServer({accounts:{dbPath:':memory:',sendCode:async message => mail.push(message)}})
const disabled = createServer()
const name = '今天我们相约一起打麻将'
const shots = process.argv.includes('--screenshots')
const sizes = [[320,568],[390,844],[1366,768],[844,390],[568,320]]
let browser

async function listen(server) {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return 'http://127.0.0.1:'+server.address().port
}

async function lobby(url,skin) {
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true})
  const requests = []
  page.on('pageerror',error => errors.push(error.message))
  page.on('request',request => requests.push(request.url()))
  page.setDefaultTimeout(8000)
  await page.addInitScript(settings => Object.assign(localStorage,settings),{skin,name,voice:'off',sound:'off'})
  await page.goto(url)
  await page.waitForSelector('body[data-screen=lobby][data-skin='+skin+'] #net.online')
  assert.ok(!requests.some(url => url.includes('/account/')), '大厅预加载了账号模块')
  return page
}

async function visible(page,selector) {
  const blocked = await page.locator(selector).evaluateAll(nodes => nodes.filter(el => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return false
    return r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight ||
      !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }).map(el => el.outerHTML.slice(0,90)))
  assert.deepEqual(blocked,[],JSON.stringify(page.viewportSize())+' 入口被遮挡 '+blocked)
}

const close = page => page.tap('#modal .close')
const view = (page,key) => page.tap('[data-account-view='+key+']')
const shot = (page,file) => shots && page.screenshot({path:'.tmp/account-ui/'+file+'.png',animations:'disabled'})
const identity = (page,label) => page.waitForFunction(label => sessionStorage.session &&
  !document.querySelector('#modal').open && document.querySelector('#net.online') &&
  document.querySelector('[data-do=account] span').textContent===label,label)

async function verify(page,email,purpose) {
  await page.fill('[name=email]',email)
  await page.tap('[data-account-code]')
  await page.waitForSelector('.account-feedback:text("10 分钟")')
  assert.ok(await page.isDisabled('[data-account-code]'))
  assert.equal(mail.at(-1).purpose,purpose)
  assert.equal(mail.at(-1).email,email)
  await page.fill('[name=code]',mail.at(-1).code)
}

// Exercise scrolling and pagination with a full multi-page history. The other
// requests in this test, including the empty first history, use the live server.
const games = Array.from({length:23},(_,i) => {
  const mode = ['private','practice','match'][i%3]
  const win = i%2===0
  const players = [
    {name,score:win?12:-4,won:win,hu:win?'zimo':null,tile:win?0:null,label:win?'清一色':'',gang:1},
    {name:'白帝城',score:win?-4:12,won:!win,hu:win?null:'zimo',tile:win?null:5},
    {name:'<b>牌友</b>',score:-4},{name:'青城山',score:-4,bot:mode!=='match'},
  ]
  return {mode,variant:['sichuan','changsha','hongzhong'][i%3],round:23-i,seat:0,players,
    reason:'牌墙摸完',endedAt:Date.now()-i*600000,series:mode==='private'?{number:3,index:7,length:8}:null}
})
async function history(page,skin) {
  let fail = true
  await page.route('**/api/account/history?**',route => {
    if (fail) {
      fail = false
      return route.fulfill({status:503,json:{error:'战绩暂不可用'}})
    }
    const query = new URL(route.request().url()).searchParams
    const mode = query.get('mode'), page = Number(query.get('page'))
    const data = games.filter(g => mode==='all' || g.mode===mode)
    const wins = data.filter(g => g.players[g.seat].score>0).length
    const score = data.reduce((sum,g) => sum+g.players[g.seat].score,0)
    return route.fulfill({json:{page,pageSize:10,stats:{count:data.length,wins,score,zimo:wins},
      items:data.slice((page-1)*10,page*10)}})
  })
  await page.tap('[data-do=history]')
  await page.tap('.history-list button:text("重试")')
  await page.waitForSelector('.history-item')
  assert.equal(await page.locator('.history-item').count(),10)
  assert.deepEqual(await page.locator('.history-stats b').allTextContents(),['23','52.2%','+100','12'])
  assert.equal(await page.locator('.history-stats .history-score').evaluate(el => getComputedStyle(el).textAlign),'center')
  await page.locator('.history-item summary').first().tap()
  const detail = page.locator('.history-item[open]')
  assert.equal(await detail.locator('.history-player').count(),4)
  assert.match(await detail.locator('.mine').innerText(),/自摸 · 一万 · 清一色 · 杠 1 次/)
  assert.equal(await detail.locator('bdi b').count(),0)
  assert.match(await detail.innerText(),/第 3 组 · 7\/8 局/)
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height})
    await visible(page,'.history-filters button,.history-foot button,#modal .close')
    await shot(page,skin+'-history-'+width)
    assert.ok(await page.locator('.history-list').evaluate(el => el.clientHeight>55 &&
      el.scrollWidth<=el.clientWidth),skin+' 战绩列表超出 '+width+'×'+height)
  }
  await page.tap('[data-page=next]')
  await page.waitForSelector('.history-foot span:text("2 / 3")')
  await page.tap('[data-page=next]')
  await page.waitForSelector('.history-foot span:text("3 / 3")')
  assert.ok(await page.isDisabled('[data-page=next]'))
  assert.equal(await page.locator('.history-item').count(),3)
  await page.tap('[data-page=prev]')
  await page.waitForSelector('.history-foot span:text("2 / 3")')
  for (const [mode,label] of Object.entries({private:'好友房',practice:'人机练习',match:'全球匹配'})) {
    await page.tap('.history-filters [data-mode='+mode+']')
    await page.waitForSelector('.history-foot span:text("1 / 1")')
    assert.ok((await page.locator('.history-item em').allTextContents()).every(text => text===label))
    assert.ok(await page.isDisabled('[data-page=prev]'))
  }
  await close(page)
}

async function check(url,skin) {
  const page = await lobby(url,skin)
  const email = 'sample-'+skin+'@example.com'
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height})
    await visible(page,'header button')
    await shot(page,skin+'-lobby-'+width)
  }
  await page.tap('[data-do=name]')
  await page.waitForSelector('#nickname')
  await close(page)
  await page.tap('[data-do=history]')
  await page.waitForSelector('.account-message:text("游客对局")')
  await view(page,'login')
  await view(page,'register')
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height})
    await shot(page,skin+'-register-'+width)
    assert.ok(await page.locator('.account-panel').evaluate(el => el.scrollWidth<=el.clientWidth &&
      el.scrollHeight<=el.clientHeight),skin+' 注册表单超出 '+width+'×'+height)
  }
  await verify(page,email,'register')
  await page.fill('#modal [name=name]',name)
  await page.fill('[name=password]','test-password-123')
  await page.tap('[data-account-submit]')
  await identity(page,'我的')
  await page.tap('[data-do=account]')
  assert.match(await page.innerText('.account-uid'),/玩家编号 \d+/)
  assert.equal(await page.innerText('.account-email'),email)
  await shot(page,skin+'-profile')
  await view(page,'history')
  await page.waitForSelector('.history-list p:text("还没有战绩")')
  await close(page)
  await history(page,skin)
  await page.tap('[data-do=account]')
  await page.tap('[data-account-logout]')
  await identity(page,'账号')
  await page.tap('[data-do=account]')
  await view(page,'reset')
  await verify(page,email,'reset')
  await page.fill('[name=password]','new-test-password-123')
  await page.tap('[data-account-submit]')
  await identity(page,'账号')
  await page.tap('[data-do=account]')
  await page.fill('[name=email]',email)
  await page.fill('[name=password]','new-test-password-123')
  let resume
  const wait = new Promise(resolve => {resume=resolve})
  await page.route('**/api/account/login',async route => { await wait; await route.continue() })
  await page.tap('[data-account-submit]')
  assert.ok(await page.isDisabled('#modal .close'))
  await page.keyboard.press('Escape')
  await page.mouse.click(1,1)
  assert.ok(await page.isVisible('#modal[open]'))
  resume()
  await identity(page,'我的')
  await page.close()
}

try {
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  const guest = await lobby(await listen(disabled),'classic')
  for (const action of ['account','history']) {
    await guest.tap('[data-do='+action+']')
    await guest.waitForSelector('.account-message:text("未开启")')
    await close(guest)
  }
  await guest.tap('[data-do=practice]')
  await guest.waitForSelector('#board canvas')
  assert.ok(await guest.isHidden('.lobby-personal'))
  await guest.close()
  const url = await listen(enabled)
  for (const skin of ['classic','spring']) await check(url,skin)
  assert.deepEqual(errors,[])
  console.log('账号界面通过 · 游客、开关、登录注册、重置、明细、筛选分页、两套皮肤和五种尺寸')
} finally {
  await browser?.close()
  disabled.close()
  enabled.close()
}
