// node scripts/win-layout-check.js — 两个独立前台会话，共用真实好友桌和 WebSocket。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'
import { Rooms } from '../server/rooms.js'
import { act, createGame, resumeWin } from '../server/game.js'

const names = ['东家今晚一起打麻将真好', '南家今晚一起打麻将真好', '西家今晚一起打麻将真好', '北家今晚一起打麻将真好']
const phones = [[568,320], [390,844], [844,390]]
const errors = []
const server = createServer({ timings: { bot:90000, exchange:90000, claim:90000, turn:90000, win:90000 } })
const enter = Rooms.prototype.enter
let browser, room, rooms
Rooms.prototype.enter = function (table, players) {
  room = table
  rooms = this
  enter.call(this, table, players)
}

// Only the local test process controls the deal and the end of the extended viewing window.
function deal() {
  const g = createGame()
  g.phase = 'turn'
  g.step = room.step + 1
  const hands = [
    [0,1,2,3,9,10,11,12,13,14,15,16,17,17],
    [0,1,3,4,5,6,7,8,9,10,11,12,12],
    [0,1,3,4,5,6,7,8,13,14,15,16,16],
    [0,1,3,4,5,6,7,8,18,19,20,21,21],
  ]
  g.wall = Array.from({length:108}, (_, i) => i % 27)
  for (const [i, hand] of hands.entries()) {
    room.players[i].name = names[i]
    g.players[i].hand = hand
    g.players[i].lack = i === 3 ? 1 : 2
    for (const tile of hand) {
      const index = g.wall.indexOf(tile)
      assert.notEqual(index, -1)
      g.wall.splice(index, 1)
    }
  }
  room.game = g
  act(g, 0, {type:'discard', tile:2})
  rooms.refresh(room)
}

async function open(url, name, skin, display, isMobile) {
  const viewport = isMobile ? {width:844,height:390} : {width:1366,height:768}
  const page = await browser.newPage({viewport, hasTouch:isMobile, isMobile, reducedMotion:'no-preference'})
  const press = selector => isMobile ? page.tap(selector) : page.click(selector)
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.text().includes('胡牌特效不可用')) errors.push(message.text())
  })
  page.on('websocket', ws => {
    ws.on('framereceived', ({payload}) => {
      const data = JSON.parse(payload)
      if (data.type === 'error') errors.push(data.message)
    })
    ws.on('framesent', ({payload}) => {
      if (room?.game?.phase === 'win' && JSON.parse(payload).type === 'act') errors.push('提示期间误触出牌')
    })
  })
  await page.addInitScript(({name,skin}) => {
    if (localStorage.name) return
    localStorage.name = name
    localStorage.skin = skin
    localStorage.voice = localStorage.sound = localStorage.music = 'off'
    localStorage.effects = 'on'
  }, {name,skin})
  await page.goto(url)
  await page.waitForSelector('#net.online')
  await press('[data-do=settings]')
  await press('[data-settings-tab=skin]')
  await press('[data-win-display=simple]')
  if (display === '3d') await press('[data-win-display="3d"]')
  await page.reload()
  await page.waitForSelector('#net.online')
  assert.deepEqual(await page.evaluate(() => [localStorage.skin, localStorage.winDisplay, localStorage.music,
    localStorage.voice, localStorage.sound, localStorage.effects]), [skin,display,'off','off','off','on'])
  return { page, press, skin, display }
}

async function checkView({page, skin, display}, width, height) {
  const label = [skin, display, width + 'x' + height].join('-')
  await page.setViewportSize({width,height})
  await page.waitForFunction(([w,h]) => innerWidth === w && innerHeight === h, [width,height])
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().filter(a => a.animationName === 'win-arrive').map(a => a.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await page.screenshot({path:'.tmp/win-layout/' + label + '.png'})
  const {issues,...info} = await page.evaluate(() => {
    const all = css => [...document.querySelectorAll(css)]
    const banner = document.querySelector('.win-banner')
    const issues = []
    // The panel ignores taps by design. Enable hit testing temporarily to detect an overlay.
    banner.style.pointerEvents = 'auto'
    for (const el of all('.win-title,.win-tile,.win-player,.win-source>span:last-child,.win-scores>span')) {
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2)
      if (!r.width || !r.height || r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight ||
          !el.contains(top) || el.scrollWidth > el.clientWidth+1) issues.push(el.textContent.trim())
    }
    banner.style.pointerEvents = ''
    function overlaps(a,b) {
      const r = a.getBoundingClientRect(), box = b.getBoundingClientRect()
      return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom
    }
    for (const el of all('.seat,.seat small,#hand,.tools')) {
      if (overlaps(el,banner)) issues.push(el.className || el.textContent)
    }
    for (const badge of all('.win-seat small')) {
      for (const button of all('.tools button,#match-info button')) {
        if (overlaps(badge,button)) issues.push('已胡与' + button.dataset.do + '重叠')
      }
    }
    return {
      issues, skin:document.body.dataset.skin, hidden:document.hidden,
      display:all('#win-panel.animated').length ? '3d' : 'simple',
      title:document.querySelector('.win-title').innerText,
      tile:document.querySelector('.win-tile').innerText.trim(),
      face:document.querySelector('.win-tile img').naturalWidth > 0,
      winners:all('.win-players .win-player').map(el => el.textContent),
      source:document.querySelector('.win-source').textContent.trim(),
      scores:all('.win-scores>span').map(el => el.textContent.trim()),
      seats:all('.win-seat').map(el => el.dataset.seat),
      blocked:all('dialog[open],#timer,#controls button,#hand button:enabled,#results .rank').length
    }
  })
  if (issues.length) errors.push(label + ' 遮挡或溢出 ' + issues.join(','))
  assert.deepEqual(info, {
    skin, hidden:false, display, title:'一炮多响', tile:'三万', face:true,
    winners:names.slice(1).map((name,i) => '南西北'[i]+name), source:'东'+names[0]+'点炮',
    scores:['东-3','南+1','西+1','北+1'], seats:['1','2','3'], blocked:0,
  }, label)
}

async function play(url, spring, isMobile) {
  const [host,guest] = await Promise.all([
    open(url, names[0], spring ? 'spring' : 'classic', '3d', isMobile),
    open(url, names[1], spring ? 'classic' : 'spring', 'simple', isMobile),
  ])
  const both = fn => Promise.all([host,guest].map(fn))
  await host.press('[data-do=create]')
  await guest.press('[data-do=join]')
  await guest.page.fill('#code', await host.page.innerText('#digits'))
  await guest.press('form[data-action=join] button')
  await host.press('[data-do=fillBots]')
  await host.press('#modal button[type=submit]')
  for (const triple of [true,false]) {
    await both(async ({page,display}) => {
      await page.waitForSelector('#board[data-renderer=webgl] canvas')
      await page.waitForSelector('[data-do=exchange]')
      if (display === '3d') {
        await page.waitForFunction(() => performance.getEntriesByType('resource')
          .some(entry => entry.name.endsWith('/win/effects/index.js')))
        await page.evaluate(() => import('/win/effects/index.js').then(() => {}))
      }
    })
    deal()
    await guest.press(triple ? '[data-do=hu]' : '[data-do=pass]')
    await guest.page.waitForSelector('[data-do=hu]', {state:'hidden'})
    await host.press(triple ? '[data-do=settings]' : '[data-do=rules]')
    if (triple && spring) {
      await host.press('[data-settings-tab=skin]')
      await host.press('[data-skin-detail]')
      await host.page.waitForSelector('#skin-detail[open]')
    }
    await guest.press('.seat.pos0')
    await both(({page}) => page.waitForSelector('#modal[open]'))
    act(room.game, 2, {type:'hu'})
    act(room.game, 3, {type:'hu'})
    rooms.refresh(room)
    await both(({page}) => page.waitForSelector('#win-panel'))
    if (triple) {
      for (const [w,h] of isMobile ? phones : [[1366,768]]) await both(client => checkView(client, w, h))
    }
    await both(async ({page}) => {
      assert.equal(await page.locator('dialog[open],#hand button:enabled,#timer,#results .rank').count(), 0)
      for (const selector of ['#hand button', '.seat.pos0', '.win-title']) {
        const r = await page.locator(selector).first().boundingBox()
        if (isMobile) await page.touchscreen.tap(r.x+r.width/2, r.y+r.height/2)
        else await page.mouse.click(r.x+r.width/2, r.y+r.height/2)
      }
      assert.equal(await page.locator('dialog[open],#hand .up').count(), 0)
    })
    assert.equal(room.game.phase, 'win')
    resumeWin(room.game)
    rooms.refresh(room)
    if (triple) {
      await both(({press}) => press('#results [data-do=again]'))
    } else {
      await guest.press('#hand .tile.drawn:enabled')
      await guest.press('[data-do=discard]')
      await host.page.waitForSelector('#recent img[alt="九条"]')
      await both(async ({page}) => assert.equal(await page.locator('#win-panel:visible,.win-seat,#table[data-win]').count(),0))
    }
  }
  await both(({page}) => page.close())
}

try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  browser = await chromium.launch({channel:'chrome', args:['--enable-unsafe-swiftshader','--no-proxy-server']})
  for (const isMobile of [true,false]) {
    for (const spring of [false,true]) await play('http://127.0.0.1:'+server.address().port, spring, isMobile)
  }
  assert.deepEqual(errors, [])
  console.log('✓ 同桌两套皮肤、3D 与简洁偏好、四种尺寸转屏、长名三响、弹窗清理、误触和续打')
} finally {
  Rooms.prototype.enter = enter
  await browser?.close()
  server.close()
}
