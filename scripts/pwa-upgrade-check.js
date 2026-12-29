// Only use a disposable localhost certificate and three extracted application directories.
// node scripts/pwa-upgrade-check.js local.key local.crt old/app current/app patched/app
// The patch should have the same package version and a changed public resource.
import { chromium } from 'playwright-core'
import { createServer } from 'node:https'
import { createHash,X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const [keyPath,certPath,...apps]=process.argv.slice(2)
assert.equal(apps.length,3,'需要旧包、当前包和同版本修复包的 /app 目录')
const servers=await Promise.all(apps.map(async root=>(await import(pathToFileURL(resolve(root,'server/index.js')))).createServer()))
let current=servers[0]
const key=readFileSync(keyPath),cert=readFileSync(certPath)
const pin=createHash('sha256').update(new X509Certificate(cert).publicKey.export({type:'spki',format:'der'})).digest('base64')
const gateway=createServer({key,cert},(req,res)=>current.emit('request',req,res))
const sockets=new Set()
gateway.on('upgrade',(req,socket,head)=>{
  sockets.add(socket)
  socket.on('close',()=>sockets.delete(socket))
  current.emit('upgrade',req,socket,head)
})
function switchTo(i){
  current=servers[i]
  for(const s of sockets) s.destroy()
}
gateway.listen(0,'127.0.0.1')
await once(gateway,'listening')
const url='https://127.0.0.1:'+gateway.address().port+'/'
const browser=await chromium.launch({channel:'chrome',args:['--ignore-certificate-errors-spki-list='+pin,'--no-proxy-server']})
const page=await browser.newPage()
page.setDefaultTimeout(20000)
try{
  await page.addInitScript(()=>{
    localStorage['update-tuning']=JSON.stringify({poll:2500,backoff:[600,1000,1500]})
    localStorage.voice='off'
  })
  const online=()=>page.waitForSelector('body[data-screen=lobby] #net.online')
  const revision=()=>page.evaluate(()=>document.querySelector('meta[name=app-revision]')?.content)
  await page.goto(url)
  await online()
  assert.equal(await revision(),undefined)
  switchTo(1)
  await page.reload()
  await online()
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true))
  await page.reload()
  await online()
  assert.equal(await page.innerText('#app-version'),'v2.0.6')
  assert.ok(await page.evaluate(()=>!!navigator.serviceWorker.controller))
  const first=await revision()
  assert.ok(first)
  console.log('HTTPS 2.0.5 → 2.0.6',first)
  switchTo(2)
  await page.waitForFunction(first=>{
    const rev=document.querySelector('meta[name=app-revision]')?.content
    return rev && rev!==first && document.querySelector('#net.online')
  },first)
  assert.equal(await page.innerText('#app-version'),'v2.0.6')
  console.log('same version refresh',await revision())
  switchTo(0)
  await page.waitForFunction(()=>!navigator.serviceWorker.controller && !document.querySelector('meta[name=app-revision]') && document.querySelector('#net.online'))
  assert.deepEqual(await page.evaluate(async()=>(await caches.keys()).filter(k=>k.startsWith('chuanxiang-player'))),[])
  console.log('rollback 2.0.5 OK')
  switchTo(1)
  await page.reload()
  await online()
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true))
  await page.reload()
  await online()
  assert.equal(await revision(),first)
  console.log('reinstall 2.0.6 OK')
}catch(error){ console.log(await page.evaluate(()=>window.__updatesTrace?.slice(-14)).catch(()=>{}));throw error }
finally{
  await browser.close()
  gateway.close()
  for(const app of servers) app.close()
}
