// node scripts/install-check.js · 添加到桌面：能力检测、平台指引、取消后可再操作、
// 首局后唯一一次提醒、多窗口竞争、存储拒绝、安装后隐藏与无账号服务大厅。
// 每个场景使用独立 context（独立存储），模拟不同玩家的浏览器。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const errors = []
const hintVisible = page => page.locator('#install-hint:not([hidden])').waitFor({ timeout: 8000 })
const hintHidden = page => page.locator('#install-hint').evaluate(el => el.hidden)
const entrance = page => page.locator('[data-do="install"]')

async function writeHintState(page, value) {
  return page.evaluate(async state => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('mahjong-install', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('state')
      open.onsuccess = () => resolve(open.result)
      open.onerror = open.onblocked = reject
    })
    const tx = db.transaction('state', 'readwrite')
    if (state === null) tx.objectStore('state').clear()
    else tx.objectStore('state').put(state, 'hint')
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
  }, value)
}

async function newPage(context, { name = '青竹', ua, standalone = false, noStorage = false } = {}) {
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const init = [
    `localStorage.name = ${JSON.stringify(name)}`,
    `localStorage.voice = localStorage.sound = 'off'`,
  ]
  if (standalone) init.push(`{
    const native = matchMedia.bind(window)
    window.matchMedia = query => query.includes('display-mode')
      ? { matches: query.includes('standalone'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }
      : native(query)
  }`)
  if (noStorage) init.push(`{
    Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('denied', 'SecurityError') } })
  }`)
  if (ua) init.push(`{
    Object.defineProperty(navigator, 'userAgent', { get: () => ${JSON.stringify(ua)}, configurable: true })
  }`)
  await page.addInitScript(init.join('\n'))
  page.on('pageerror', e => errors.push(e.message))
  return page
}

async function lobby(page) {
  await page.waitForSelector('#net.online')
  await page.locator('body[data-screen="lobby"]').waitFor()
}

// 打一局托管练习并回到大厅；finish 为 false 时中途离桌。
async function practiceRound(page, { finish = true } = {}) {
  await page.locator('[data-do="practice"]').tap()
  await page.locator('#table:not([hidden])').waitFor({ timeout: 30000 })
  await page.locator('[data-do="trustee"]').tap()
  if (!finish) {
    await page.locator('[data-do="exit"]').tap()
    await page.locator('#modal [data-do="leave"]').tap()
    await lobby(page)
    return
  }
  // 托管代打直到本局结束：结算屏出现过即已完成一局
  await page.locator('#results [data-do="again"]').waitFor({ timeout: 120000 })
  await page.locator('#results [data-do="leave"]').tap()
  await page.locator('body[data-screen="lobby"]').waitFor({ timeout: 15000 })
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  const makeContext = () => browser.newContext({ hasTouch: true })

  // —— 场景一：能力检测、单次消费、取消后可再操作、手动全屏 ≠ 已安装 ——
  {
    const context = await makeContext()
    const page = await newPage(context)
    await page.goto(url)
    await lobby(page)
    assert.equal(await entrance(page).isHidden(), false, '普通浏览器大厅显示添加到桌面入口')
    // 无事件时点击给出菜单指引
    await entrance(page).tap()
    await page.locator('#modal[open] h2').filter({ hasText: '添加到桌面' }).waitFor()
    assert.match(await page.locator('#modal').innerText(), /安装|添加到主屏幕/)
    await page.locator('#modal .close').tap()
    // 注入假安装事件，验证单次消费流程
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt')
      let prompted = 0
      event.prompt = () => { prompted++; return Promise.resolve() }
      event.userChoice = Promise.resolve({ outcome: 'dismissed' })
      window.dispatchEvent(event)
      window.__prompted = () => prompted
    })
    // 单次消费：点击 → prompt 调用一次 → 取消 → toast 提示且入口保留
    await entrance(page).tap()
    await page.waitForFunction(() => window.__prompted() === 1)
    await page.locator('#notice.show').waitFor()
    assert.equal(await entrance(page).isHidden(), false, '取消后入口保留')
    // 事件已消费：再次点击给出菜单指引而非无效按钮
    await entrance(page).tap()
    await page.locator('#modal[open] h2').filter({ hasText: '添加到桌面' }).waitFor()
    assert.match(await page.locator('#modal').innerText(), /安装|添加到主屏幕/)
    await page.locator('#modal .close').tap()
    assert.ok(await hintHidden(page), '指引流程不触发主动提醒')
    // 手动全屏不等于已安装：全屏后入口仍在
    await page.locator('[data-do="full"]').tap()
    await page.waitForFunction(() => document.fullscreenElement)
    assert.equal(await entrance(page).isHidden(), false, '手动全屏后入口仍显示')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.fullscreenElement).catch(() => {})
    await context.close()
  }

  // —— 场景二：iOS 与微信的平台指引 ——
  {
    const context = await makeContext()
    const ios = await newPage(context, { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' })
    await ios.goto(url)
    await lobby(ios)
    await entrance(ios).tap()
    await ios.locator('#modal[open]').waitFor()
    assert.match(await ios.locator('#modal').innerText(), /分享[\s\S]*添加到主屏幕/)
    assert.equal(await ios.locator('#modal [data-copy-link]').count(), 0, 'iOS 指引无复制按钮')
    await ios.locator('#modal .close').tap()
    await ios.close()

    const wechat = await newPage(context, { ua: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 MicroMessenger/8.0.42' })
    await wechat.goto(url)
    await lobby(wechat)
    await wechat.locator('[data-do="install"]').tap()
    await wechat.locator('#modal[open]').waitFor()
    assert.match(await wechat.locator('#modal').innerText(), /在浏览器打开/)
    const copyButton = wechat.locator('#modal [data-copy-link]')
    await copyButton.waitFor()
    await context.grantPermissions(['clipboard-write', 'clipboard-read'], { origin: url })
    await copyButton.tap()
    await wechat.locator('#notice.show').waitFor()
    const copied = await wechat.evaluate(() => navigator.clipboard.readText().catch(() => ''))
    assert.equal(copied, url, '微信指引可复制有效邀请链接')
    await wechat.locator('#modal .close').tap()
    await context.close()
  }

  // —— 场景三：安装后（应用窗口）入口与提醒都隐藏 ——
  {
    const context = await makeContext()
    const app = await newPage(context, { standalone: true })
    await app.goto(url)
    await lobby(app)
    await writeHintState(app, 'pending')
    await app.waitForTimeout(1800)
    assert.equal(await entrance(app).isHidden(), true, '应用窗口模式入口隐藏')
    assert.ok(await hintHidden(app), '应用窗口模式不弹主动提醒')
    await context.close()
  }

  // —— 场景四：首局终局后唯一一次提醒（练习） ——
  {
    const context = await makeContext()
    const player = await newPage(context, { name: '松风' })
    await player.goto(url)
    await lobby(player)
    await practiceRound(player)
    // 模拟玩家切回该标签页：后台收到的终局在前台补弹
    await player.bringToFront()
    await hintVisible(player)
    // 提醒不遮挡开局操作
    for (const action of ['match', 'create', 'join', 'practice']) {
      const box = await player.locator(`[data-do="${action}"]`).evaluate(el => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return el.contains(hit)
      })
      assert.ok(box, '提醒显示时开局按钮仍可点：' + action)
    }
    // 提醒不抢焦点
    assert.equal(await player.evaluate(() => document.activeElement?.closest('#install-hint')), null, '提醒不获取焦点')
    // 关闭后仅保留手动入口
    await player.locator('#install-hint [data-hint="close"]').tap()
    await player.waitForTimeout(300)
    assert.ok(await hintHidden(player))
    assert.equal(await entrance(player).isHidden(), false, '提醒关闭后手动入口仍在')
    // 展示即消耗：刷新、换号后不再提醒
    await player.reload()
    await lobby(player)
    await player.waitForTimeout(1800)
    assert.ok(await hintHidden(player), '刷新后不再提醒')
    const other = await newPage(context, { name: '远山' })
    await other.goto(url)
    await lobby(other)
    await other.waitForTimeout(1800)
    assert.ok(await hintHidden(other), '同存储范围换号不再提醒')
    await other.close()
    await context.close()
  }

  // —— 场景五：两窗口竞争，同一存储范围恰好一个展示 ——
  {
    const context = await makeContext()
    const raceA = await newPage(context, { name: '白云' })
    const raceB = await newPage(context, { name: '青竹' })
    await Promise.all([raceA, raceB].map(async page => {
      await page.goto(url)
      await lobby(page)
      await writeHintState(page, 'pending')
      await page.reload()
      await lobby(page)
    }))
    // 后台窗口按住不动：领取即消耗，两窗口中恰好一个展示（无头模式下
    // 后台窗口的可见性语义不保证，展示可能落在任一窗口，唯一性不变）
    await raceA.bringToFront()
    const shown = await Promise.race([
      raceA.locator('#install-hint:not([hidden])').waitFor({ timeout: 8000 }).then(() => raceA),
      raceB.locator('#install-hint:not([hidden])').waitFor({ timeout: 8000 }).then(() => raceB),
    ]).catch(() => null)
    assert.ok(shown, '竞争后有窗口展示提醒')
    await shown.waitForTimeout(1500)
    const other = shown === raceA ? raceB : raceA
    assert.ok(await hintHidden(other), '竞争中另一窗口不重复展示')
    await shown.locator('#install-hint [data-hint="close"]').tap()
    await context.close()
  }

  // —— 场景六：中途离桌，未完成一局不提醒 ——
  {
    const context = await makeContext()
    const quitter = await newPage(context, { name: '白云' })
    await quitter.goto(url)
    await lobby(quitter)
    await practiceRound(quitter, { finish: false })
    await quitter.waitForTimeout(2000)
    assert.ok(await hintHidden(quitter), '中途离桌未完成一局不提醒')
    await context.close()
  }

  // —— 场景七：存储拒绝，放弃主动提醒，保留入口 ——
  {
    const context = await makeContext()
    const denied = await newPage(context, { name: '松风', noStorage: true })
    await denied.goto(url)
    await lobby(denied)
    await practiceRound(denied)
    await denied.waitForTimeout(2000)
    assert.ok(await hintHidden(denied), '存储拒绝时放弃主动提醒')
    await denied.evaluate(() => {
      const event = new Event('beforeinstallprompt')
      event.preventDefault = () => {}
      event.prompt = () => Promise.resolve()
      event.userChoice = Promise.resolve({ outcome: 'accepted' })
      window.dispatchEvent(event)
    })
    assert.equal(await entrance(denied).isHidden(), false, '存储拒绝时入口仍可用')
    await context.close()
  }

  assert.deepEqual(errors, [], '无页面错误：' + errors.join(' | '))
  server.close()
  console.log('✓ 添加到桌面：事件单次消费、取消可再操作、iOS/微信指引、应用窗口隐藏、')
  console.log('  首局后唯一提醒、关闭刷新换号不重弹、两窗口竞争唯一展示、中途离桌不提醒、存储拒绝保留入口')
} finally {
  await browser.close()
}
