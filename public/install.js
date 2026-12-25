import { $, icon, dialog, toast } from './ui.js'

// 添加到桌面：能力检测 + 平台指引 + 首局后的一次性轻提醒。
// 提醒状态只存「待提醒/已展示」，不保存局号、身份或房间信息。

const button = $('[data-do="install"]')
const hint = $('#install-hint')

const standalone = () =>
  matchMedia('(display-mode: standalone)').matches ||
  matchMedia('(display-mode: minimal-ui)').matches ||
  matchMedia('(display-mode: window-controls-overlay)').matches ||
  navigator.standalone === true

let deferred = null          // 一次性的安装事件，只在用户手势中使用
let installed = standalone()
let idleTimer, hintBusy = false, lobbyOk = false

// —— 提醒状态的本地存储。存储拒绝时放弃主动提醒，入口保持可用 ——
function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mahjong-install', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('state')
    request.onsuccess = () => resolve(request.result)
    request.onerror = request.onblocked = reject
  })
}

async function withStore(mode, run) {
  try {
    const db = await openStore()
    await new Promise((resolve, reject) => {
      const t = db.transaction('state', mode)
      t.oncomplete = resolve
      t.onabort = t.onerror = () => reject(t.error ?? new Error('storage'))
      run(t.objectStore('state'))
    })
    return true
  } catch { return false }
}

// —— 平台识别 ——
function environment() {
  const ua = navigator.userAgent
  if (/MicroMessenger/i.test(ua)) return 'wechat'
  const iOS = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (iOS) return 'ios'
  if ('onbeforeinstallprompt' in window) return 'promptable'
  return 'menu'
}

function refresh() {
  button.hidden = installed
}

function busyElsewhere() {
  return document.querySelector('dialog[open],#invitations:not([hidden]),#notice.show')
}

// —— 入口与系统安装事件 ——
window.addEventListener('beforeinstallprompt', event => {
  // 不让浏览器自行弹出；事件只在玩家点击后使用一次，取消后保留入口。
  event.preventDefault()
  deferred = event
  refresh()
})

window.addEventListener('appinstalled', () => {
  installed = true
  deferred = null
  refresh()
  hideHint()
})

// —— 平台指引 ——
function guide() {
  const env = environment()
  const link = location.origin + '/'
  const menu = '点浏览器地址栏右侧的<b>安装</b>图标；若没有看到，请打开浏览器菜单（Android 上为右上角 <b>⋮</b>，电脑上为 <b>⋯</b>），选择「<b>安装应用</b>」或「<b>添加到主屏幕</b>」。安装后会打开独立的游戏窗口。'
  const steps = {
    ios: '在 Safari 中打开本页后，点底部工具栏的<b>分享</b>按钮（方框加向上箭头），选择「<b>添加到主屏幕</b>」，再按系统提示确认。若使用其他浏览器，请先在系统默认浏览器中打开。',
    promptable: menu,
    menu,
    wechat: '微信内置浏览器无法添加桌面图标。请点右上角「<b>…</b>」选择「<b>在浏览器打开</b>」，再按该浏览器的安装或「添加到主屏幕」步骤操作。',
  }
  const copy = env === 'wechat'
    ? `<button type="button" class="ivory" data-copy-link>${icon('copy')}复制游戏链接</button>`
    : ''
  dialog('添加到桌面', `<p>${steps[env]}</p>${copy}`)
  $('#modal [data-copy-link]')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(link).then(
      () => toast('已复制游戏链接'),
      () => toast('复制失败，请手动选中地址栏链接'))
  })
}

export function openInstall() {
  if (installed) return
  if (deferred) {
    deferred.prompt()
    const choice = deferred.userChoice
    deferred = null              // 事件只能消费一次
    choice.then(({ outcome }) => {
      if (outcome !== 'accepted') toast('可随时点此处的「添加到桌面」再试，或按指引从菜单添加')
      refresh()
    }).catch(() => refresh())
    return
  }
  guide()
}

// —— 首局终局：只记一次待提醒 ——
export function noteFinished() {
  if (installed) return
  withStore('readwrite', records => {
    const check = records.get('hint')
    check.onsuccess = () => { if (!check.result) records.put('pending', 'hint') }
  })
}

// —— 大厅空闲时机：公告、邀请、入房和维护都优先 ——
export function lobbyIdle(ok) {
  lobbyOk = ok
  clearTimeout(idleTimer)
  if (!ok || installed || hint.hidden === false) return
  // 稍等片刻，让入房确认、邀请和公告先展开
  idleTimer = setTimeout(tryShow, 1200)
}

export function hideHint() {
  hint.hidden = true
  clearTimeout(idleTimer)
}

function retryWhilePending(delay = 2500) {
  clearTimeout(idleTimer)
  if (lobbyOk && hint.hidden && !installed) idleTimer = setTimeout(tryShow, delay)
}

async function tryShow() {
  if (!lobbyOk || installed || hintBusy || !hint.hidden) return
  // 忙碌（toast、公告、邀请、弹窗）或页面不可见：稍后再试，直到状态被消费
  if (document.hidden || busyElsewhere()) return retryWhilePending()
  hintBusy = true
  let settled = false
  try {
    await withStore('readwrite', records => {
      const check = records.get('hint')
      check.onsuccess = () => {
        if (check.result !== 'pending') { settled = true; return }   // 无待提醒或已展示
        if (document.hidden || busyElsewhere()) return               // 事务内最终复查未通过
        records.put('shown', 'hint')                                 // 领取即消耗，多窗口只有一个展示
        hint.hidden = false
        settled = true
      }
    })
  } finally { hintBusy = false }
  if (!settled) retryWhilePending()
}

hint?.addEventListener('click', e => {
  const action = e.target.closest('[data-hint]')?.dataset.hint
  if (!action) return
  hideHint()
  if (action === 'add') openInstall()
})

// 页面回到前台：大厅待命的待提醒在这里补上唯一一次展示
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && lobbyOk) retryWhilePending(600)
})

refresh()
