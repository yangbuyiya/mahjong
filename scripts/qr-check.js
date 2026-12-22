// node scripts/qr-check.js [--screenshots] · decode the rendered pixels, not the source URL.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import jsQR from 'jsqr'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const server = createServer({timings:{exchange:90000}})
const errors = []
const screens = process.argv.includes('--screenshots')
const vendor = '/vendor/qrcode.js'
let browser

async function scan(page) {
  const pixels = await page.locator('.qr-mark canvas').screenshot({animations:'disabled'})
  const {width,height,data} = await page.evaluate(async png => {
    const img = new Image()
    img.src = 'data:image/png;base64,'+png
    await img.decode()
    const c = new OffscreenCanvas(img.width,img.height).getContext('2d')
    c.drawImage(img,0,0)
    return {width:img.width,height:img.height,data:Array.from(c.getImageData(0,0,img.width,img.height).data)}
  }, pixels.toString('base64'))
  const result = jsQR(Uint8ClampedArray.from(data),width,height)
  assert.ok(result, '无法识别 '+width+' 像素的邀请二维码')
  return result.data
}

async function open(url,spring=false) {
  const page = await browser.newPage({viewport:{width:568,height:320},isMobile:true,hasTouch:true})
  page.setDefaultTimeout(10000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(spring => {
    localStorage.sound = localStorage.voice = 'off'
    if (spring) localStorage.skin = 'spring'
    // Observe both copy paths without changing the desktop clipboard.
    Object.defineProperty(navigator,'clipboard',{value:spring ?
      {writeText:text => {window.copied=text}} : undefined})
    document.execCommand = command => {
      window.copied = getSelection().toString()
      return command==='copy'
    }
  },spring)
  const requests = []
  page.on('request',req=>requests.push(new URL(req.url())))
  await page.goto(url)
  await page.waitForSelector('#net.online')
  if (spring) await page.waitForSelector('body[data-skin=spring]')
  return {page, requests}
}

async function check(url, local) {
  const {page,requests} = await open(url,!local)
  const tap = name => page.tap('[data-do='+name+']')
  await tap('create')
  const invite = await page.inputValue('.invite')
  const code = await page.innerText('#digits')
  assert.equal(invite,url+'/?room='+code)
  assert.ok(!requests.some(r=>r.pathname===vendor || r.pathname==='/series/qr.js'))
  if (local) await page.route('**'+vendor,route=>route.abort(),{times:1})
  await tap('qr')
  await page.waitForSelector('#modal[open] .room-qr')
  assert.equal(await page.innerText('.qr-number strong'),code)
  assert.equal(await page.innerText('.qr-link'),invite)
  assert.equal((await page.innerText('.qr-scope')).includes('局域网'),local)
  if (local) {
    await page.waitForSelector('[data-qr-retry]')
    assert.match(await page.innerText('.qr-mark'),/分享链接或房间号/)
    if (screens) await page.screenshot({path:'.tmp/qr/retry.png',animations:'disabled'})
    await page.tap('[data-qr-copy]')
    assert.equal(await page.evaluate(()=>window.copied),invite)
    // Release a late response only after closing the QR and opening another dialog.
    const gate = Promise.withResolvers()
    await page.route('**'+vendor,async route=>{await gate.promise;await route.continue()},{times:1})
    try {
      await Promise.all([page.waitForRequest('**'+vendor),page.tap('[data-qr-retry]')])
      await tap('close')
      await tap('settings')
    } finally { gate.resolve() }
    await page.waitForFunction(()=>typeof window.qrcode==='function')
    assert.ok(await page.isVisible('#modal[open] .sound-settings'))
    assert.equal(await page.locator('.qr-mark').count(),0)
    await tap('close')
    await tap('qr')
  }
  let decoded
  for (const [width,height] of [[568,320],[844,390],[320,568],[390,844],[1280,720]]) {
    await page.setViewportSize({width,height})
    decoded = await scan(page)
    assert.equal(decoded,invite)
    assert.ok(await page.locator('#modal').evaluate(el =>
      el.scrollWidth===el.clientWidth && el.scrollHeight===el.clientHeight), '邀请内容溢出 '+width)
    if (screens) await page.screenshot({path:'.tmp/qr/'+(local?'local-':'spring-')+width+'.png',animations:'disabled'})
  }
  await page.tap('[data-qr-copy]')
  assert.equal(await page.evaluate(()=>window.copied),invite)
  assert.equal(requests.filter(r=>r.pathname===vendor).length,local?2:1)
  assert.ok(requests.every(r=>r.origin===url),'不应向外部发送邀请')

  const friends = await Promise.all([open(decoded),open(decoded),open(decoded)])
  for (const {page:guest} of friends) {
    assert.equal(await guest.inputValue('#code'),code)
    assert.equal(await guest.getAttribute('body','data-screen'),'lobby')
    await guest.tap('form[data-action=join] button')
  }
  await page.waitForSelector('body[data-screen=game]')
  assert.equal(await page.isVisible('#modal[open] .room-qr'),false)
  await Promise.all([page,...friends.map(f=>f.page)].map(p=>p.close()))
  console.log('✓ '+(local?'局域网提示、失败复制、重试与过期回调':'新春外观和模拟公网域名')+'，五种尺寸解码一致、预填确认和开局自动关闭')
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port = server.address().port
  const origin = 'http://127.0.0.1:'+port
  for (const path of ['/node_modules/qrcode-generator/qrcode.js','/vendor/qrcode_UTF8.js','/vendor/jsQR.js'])
    assert.equal((await fetch(origin+path)).status,404)
  browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--no-proxy-server',
    '--host-resolver-rules=MAP mahjong.example.test 127.0.0.1, MAP 192.168.1.7 127.0.0.1']})
  const {page} = await open(origin)
  await page.tap('[data-do=create]')
  await page.tap('[data-do=qr]')
  assert.match(await page.innerText('.qr-scope'),/仅本机/)
  await page.close()
  await check('http://192.168.1.7:'+port,true)
  await check('http://mahjong.example.test:'+port,false)
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  server.close()
}
