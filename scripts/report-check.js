// node scripts/report-check.js [--screenshots]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const shots = process.argv.includes('--screenshots')
const folder = '.tmp/series-report/'
const server = createServer({timings:{bot:90000,exchange:90000}})
const errors = []
let browser

function snapshot(history, names, length, stats = {}) {
  const current = history.at(-1).scores.map(p => p.id)
  const members = names.map((name,i) => {
    const id = i+1
    const total = history.flatMap(h=>h.scores).filter(p=>p.id===id).reduce((sum,p)=>sum+p.score,0)
    return {id,name,total,active:current.includes(id),bot:id===5,hu:0,zimo:0,gang:0,...stats[id]}
  })
  return {code:'654321',token:'SESSION_PRIVATE',game:{phase:'over',hand:['HAND_PRIVATE']},
    players:current.map(memberId=>({memberId})),seat:1,
    series:{number:2,length,seconds:20,index:history.length,history,members,finished:history.length===length}}
}

const round = (round,variant,seats,scores) => ({round,variant,scores:seats.map((id,i)=>({id,score:scores[i]}))})
const names = ['青竹','橘子洲头','春日来信','青竹','峨眉']
// The first hand pays both winners. The second and third each contain one self-draw.
const rounds = [
  round(5,'sichuan',[1,2,3,4],[1,1,-2,0]),
  round(6,'changsha',[4,3,1,2],[-2,-2,-2,6]),
  round(7,'hongzhong',[5,1,2,3],[-2,6,-2,-2]),
  round(8,'sichuan',[1,2,3,5],[-2,-2,6,-2]),
]
const final = snapshot(rounds,names,4,{1:{hu:2,zimo:1},2:{hu:2,zimo:1},3:{gang:1}})
const long = snapshot(Array.from({length:16},(_,i) =>
  round(i+1,'sichuan',[1,2+i*3,3+i*3,4+i*3],[0,0,0,0])),
  Array(49).fill('今天我们相约一起打麻将'),16)
const interim = snapshot([round(5,'sichuan',[1,2,3,4],[0,0,0,0])],names.slice(0,4),4)
const show = (page,s) => page.evaluate(async state => {
  const { loadReport } = await import('/series/room.js')
  const { showReport } = await loadReport()
  showReport(state)
},s)
const close = page => page.tap('#modal [data-do=close]')
const shot = (page,name) => shots && page.screenshot({path:folder+name+'.png',animations:'disabled'})
const save = '[data-report-save]'
const picture = '[data-report-panel=picture] img'

async function reachable(page,selector) {
  const el = page.locator(selector)
  await el.waitFor()
  assert.ok(await el.evaluate(node => {
    const r = node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) &&
      r.x>=0 && r.y>=0 && r.right<=innerWidth && r.bottom<=innerHeight
  }),selector+' 超出屏幕或被遮挡')
}

async function check(url,skin) {
  const page = await browser.newPage({viewport:{width:1366,height:768},hasTouch:true,isMobile:skin==='spring'})
  page.setDefaultTimeout(10000)
  const requests = []
  page.on('pageerror',error=>errors.push(error.message))
  page.on('request',request=>requests.push(request.url()))
  await page.addInitScript(skin=>Object.assign(localStorage,{skin,voice:'off',sound:'off'}),skin)
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await page.tap('[data-do=practice]')
  await page.waitForSelector('#board canvas')
  assert.ok(!requests.some(url=>/\/series\/(report\.(js|css)|poster\.js)/.test(url)))
  await page.evaluate(() => {
    window.captions = []
    const context = CanvasRenderingContext2D.prototype
    const text = context.fillText
    context.fillText = function(value,...args) {
      if (this.canvas.width>400) captions.push(String(value))
      text.call(this,value,...args)
    }
  })
  await show(page,final)
  assert.equal(await page.locator('link[href="/series/report.css"]').count(),1)
  const ranks = page.locator('.report-ranks tbody tr')
  assert.deepEqual(await ranks.evaluateAll(rows=>rows.map(row=>row.dataset.place)),['1','1','3','4','5'])
  assert.deepEqual(await ranks.locator('.report-score').allTextContents(),['+3','+3','0','-2','-4'])
  assert.deepEqual(await ranks.locator('.report-award').allTextContents(),
    ['胡牌王','自摸王','胡牌王','自摸王','杠牌高手'])
  assert.match(await ranks.nth(1).innerText(),/我/)
  assert.match(await ranks.nth(3).innerText(),/青竹 · 2.*已离桌/)
  assert.match(await ranks.nth(4).innerText(),/电脑/)
  assert.ok(!requests.some(url=>url.endsWith('/series/poster.js')))
  await shot(page,skin+'-desktop')
  for (const [width,height] of [[568,320],[844,390],[390,844]]) {
    await page.setViewportSize({width,height})
    await reachable(page,save)
    await reachable(page,'#modal .close')
    await reachable(page,'.report-ranks tbody tr:last-child td:last-child')
    await shot(page,skin+'-'+width)
  }
  await page.tap('[data-report-view=history]')
  const games = page.locator('.report-round')
  assert.equal(await games.count(),4)
  assert.match(await games.nth(1).innerText(),/长沙麻将/)
  assert.deepEqual(await games.nth(1).locator('bdi').allTextContents(),['青竹 · 2','春日来信','青竹 · 1','橘子洲头'])
  assert.deepEqual(await games.first().locator('.report-score').allTextContents(),['+1','+1','-2','0'])
  await shot(page,skin+'-history')
  if (skin === 'spring') {
    await page.route('**/series/poster.js',route=>route.abort(),{times:1})
    await page.tap(save)
    await page.locator('.series-report [role=status]').filter({hasText:'生成失败'}).waitFor()
  }
  await page.tap(save)
  await page.waitForFunction(sel=>document.querySelector(sel).naturalWidth===960,picture)
  await reachable(page,'[data-report-download]')
  await shot(page,skin+'-save')
  const [download] = await Promise.all([page.waitForEvent('download'),page.tap('[data-report-download]')])
  assert.equal(download.suggestedFilename(),'川湘麻将-第2组-4局.png')
  assert.equal((await readFile(await download.path())).subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  if (shots) await download.saveAs(folder+skin+'-poster.png')
  const captions = await page.evaluate(()=>window.captions)
  assert.ok(captions.includes('自摸王') && captions.includes('+3') && captions.includes('杠牌高手'))
  assert.doesNotMatch(captions.join(' '),/654321|SESSION_PRIVATE|HAND_PRIVATE|https?:/)
  await page.tap('[data-report-back]')
  await games.first().waitFor()
  await close(page)

  await show(page,interim)
  assert.equal(await page.locator('.report-award').count(),0)
  assert.match(await page.innerText('#modal h2'),/已赛 1 \/ 4 局/)
  // A pending PNG from a closed report must never replace a newly opened report.
  await page.evaluate(() => {
    const proto = HTMLCanvasElement.prototype
    const encode = proto.toBlob
    proto.toBlob = function(done,...args) {
      proto.toBlob = encode
      encode.call(this,blob=>{window.releasePoster=()=>done(blob)},...args)
    }
  })
  await page.tap(save)
  await page.waitForFunction(()=>window.releasePoster)
  await close(page)
  await show(page,long)
  await page.evaluate(()=>window.releasePoster())
  await page.setViewportSize({width:568,height:320})
  await ranks.last().scrollIntoViewIfNeeded()
  assert.equal(await ranks.count(),49)
  assert.ok(await page.locator('[data-report-panel=ranking]').evaluate(el =>
    el.scrollHeight>el.clientHeight && el.scrollWidth<=el.clientWidth))
  assert.equal(await page.locator('.report-award').count(),0)
  assert.equal(await page.locator(picture).getAttribute('src'),null)
  await reachable(page,save)
  await page.tap('[data-report-view=history]')
  await games.last().scrollIntoViewIfNeeded()
  assert.equal(await games.count(),16)
  await reachable(page,save)
  await page.tap(save)
  await page.waitForFunction(sel=>document.querySelector(sel).naturalHeight===4096,picture)
  await reachable(page,'[data-report-download]')
  await close(page)
  await page.waitForSelector('#modal .series-report',{state:'detached'})
  assert.ok(requests.every(request=>request.startsWith(url) || /^(blob|data):/.test(request)))
  await page.close()
  console.log('✓ '+skin+' 战报并列与同名、计次、逐局换座、图片保存与隐私、超长名单和关闭重开')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  for (const skin of ['classic','spring']) await check('http://127.0.0.1:'+server.address().port,skin)
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  server.close()
}
