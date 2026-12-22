// node scripts/loading-benchmark.js — 5 Mbps down, 2 Mbps up, 80 ms latency. Three cold visits per theme.
import { chromium } from 'playwright-core'
import { once } from 'node:events'
import { createServer } from '../server/index.js'

const server = createServer({timings:{turn:90000,bot:90000}})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try {
  browser = await chromium.launch({channel:'chrome', args:['--no-proxy-server','--enable-unsafe-swiftshader']})
  console.log('Chrome', browser.version())
  for (const variant of ['sichuan','changsha']) {
    const runs = []
    for (let i=0; i<3; i++) {
      const page = await browser.newPage({viewport:{width:844,height:390},isMobile:true,hasTouch:true})
      const session = await page.context().newCDPSession(page)
      await session.send('Network.enable')
      await session.send('Network.emulateNetworkConditions',{
        offline:false, latency:80, downloadThroughput:5e6/8, uploadThroughput:2e6/8,
      })
      await page.addInitScript(v => {
        localStorage.variant = v
        new MutationObserver(() => {
          if (!window.online && document.querySelector('#net.online')) window.online = performance.now()
          if (!window.drawn && document.querySelector('#board[data-renderer]')) window.drawn = performance.now()
        }).observe(document,{subtree:true,attributes:true})
        const decode = AudioContext.prototype.decodeAudioData
        AudioContext.prototype.decodeAudioData = async function(data) {
          const b = await decode.call(this,data)
          window.pcm = b.length * b.numberOfChannels * 4
          window.audioReady = performance.now()
          return b
        }
      }, variant)
      await page.goto('http://127.0.0.1:' + server.address().port)
      await page.waitForSelector('#net.online')
      await page.waitForLoadState('networkidle')
      const lobby = await page.evaluate(() => {
        const files = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
        const images = files.filter(f => /\.(png|webp)$/.test(f.name))
        return {
          lobbyBytes:files.reduce((total,f) => total+f.encodedBodySize,0),
          images:images.length, onlineMs:Math.round(window.online),
          imagesMs:Math.round(Math.max(...images.map(f => f.responseEnd))),
        }
      })
      await page.evaluate(() => {
        document.querySelector('[data-do=practice]').addEventListener('pointerdown', () => { window.go=performance.now() })
      })
      await page.tap('[data-do=practice]')
      await page.waitForFunction(() => window.drawn && window.audioReady)
      const table = await page.evaluate(() => {
        const files = performance.getEntriesByType('resource')
        const sum = re => files.filter(r => re.test(r.name)).reduce((n,r) => n+r.encodedBodySize,0)
        return {
          engineBytes:sum(/\/vendor\//), audioBytes:sum(/\.mp3$/), pcmBytes:window.pcm,
          decodeReadyMs:Math.round(window.audioReady-window.go),
          boardMs:Math.round(window.drawn-window.go), renderer:document.querySelector('#board').dataset.renderer,
        }
      })
      runs.push({...lobby, ...table})
      await page.close()
    }
    console.table(runs)
    const medians = Object.fromEntries(Object.keys(runs[0]).map(key =>
      [key, runs.map(r => r[key]).sort((a,b) => a-b)[1]]))
    console.log(variant, JSON.stringify(medians))
  }
} finally {
  await browser?.close()
  server.close()
}
