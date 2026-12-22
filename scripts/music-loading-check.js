// node scripts/music-loading-check.js · 本机 Chrome，独立端口
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const server = createServer()
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome', args: ['--no-proxy-server'] })
  const page = await browser.newPage({ viewport: {width: 844, height: 390}, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    localStorage.voice = localStorage.sound = 'off'
    const log = window.musicLog = { fetches: [], aborts: 0, decodes: 0, loops: [] }
    const fetch = window.fetch
    window.fetch = function (url, options) {
      if (typeof url === 'string' && url.endsWith('.mp3')) {
        log.fetches.push(url)
        // Keep just one song in flight until the game cancels it.
        if (url.endsWith('/table.mp3')) return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => {
            log.aborts++
            reject(options.signal.reason)
          }, { once: true })
        })
      }
      return fetch.apply(this, arguments)
    }
    const ids = new WeakMap()
    const decode = AudioContext.prototype.decodeAudioData
    AudioContext.prototype.decodeAudioData = async function (bytes) {
      const id = ++log.decodes
      const result = await decode.call(this, bytes)
      ids.set(result, id)
      if (window.holdNext) {
        window.holdNext = false
        await new Promise(resolve => { window.finishDecode = resolve })
      }
      return result
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args)
      if (this.loop) log.loops.push(ids.get(this.buffer))
    }
  })
  const log = () => page.evaluate(() => window.musicLog)
  const loops = count => page.waitForFunction(n => window.musicLog.loops.length >= n, count)
  const track = id => page.tap('[data-track="' + id + '"]')
  const toggle = () => page.tap('[data-audio=bgm]')
  const volume = value => page.fill('#music-volume', String(value))
  const hide = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  const hold = async id => {
    await page.evaluate(() => { window.holdNext = true })
    await track(id)
    await page.waitForFunction(() => !!window.finishDecode)
  }
  const release = () => page.evaluate(() => {
    window.finishDecode()
    delete window.finishDecode
  })
  const reload = async () => {
    await page.reload()
    await page.waitForSelector('#net.online')
  }

  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.evaluate(() => {
    localStorage.music = 'on'
    localStorage.musicTrack = 'menu'
  })
  await reload()
  await page.tap('[data-do=music]')
  assert.equal(await page.evaluate(() => localStorage.music), 'off')
  await page.tap('[data-do=settings]')
  await volume(0)
  await toggle()
  assert.deepEqual((await log()).fetches, [])
  await reload()
  await page.tap('[data-do=settings]')
  assert.deepEqual((await log()).fetches, [])
  await volume(37)
  await loops(1)
  await reload()
  assert.deepEqual((await log()).fetches, [])
  await page.tap('[data-do=settings]')
  await loops(1)
  await hide(true)
  await hide(false)
  await loops(2)
  await volume(0)
  await volume(28)
  await loops(3)
  assert.deepEqual(await log(), { fetches: ['/audio/menu.mp3'], aborts: 0, decodes: 1, loops: [1, 1, 1] })
  await toggle()
  await toggle()
  await loops(4)
  assert.deepEqual((await log()).loops, [1, 1, 1, 2])
  console.log('✓ 首击关闭和零音量无下载，保存后首次点击恢复，前后台与音量复用当前歌曲，关闭释放')

  await track('table')
  await hide(true)
  await hide(false)
  await volume(0)
  await volume(42)
  await toggle()
  await toggle()
  await hold('cards')
  assert.equal((await log()).aborts, 4)
  await hide(true)
  await hide(false)
  await release()
  await loops(5)
  await hold('folk')
  await track('menu')
  await loops(6)
  await release()
  assert.deepEqual((await log()).loops, [1, 1, 1, 2, 3, 5])
  assert.equal((await log()).decodes, 5)
  await page.route('**/audio/chinatown.mp3', route => route.fulfill({ body: 'bad audio' }))
  await track('chinatown')
  await page.waitForFunction(() => localStorage.musicTrack === 'auto')
  assert.match(await page.innerText('.track-info'), /恢复地区/)
  assert.deepEqual(errors, [])
  console.log('✓ 隐藏、音量归零、关闭、切歌取消下载，解码复用与过期隔离，损坏音频回退')
} finally {
  await browser?.close()
  server.close()
}
