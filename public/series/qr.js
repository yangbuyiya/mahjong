import { $, dialog, esc, icon } from '../ui.js'
import { inviteHint } from './room.js'

// The encoder ships as a classic browser script. Share its request across
// dialogs, dropping a failed request so the next attempt can fetch it again.
let encoder
function loadEncoder() {
  if (encoder) return encoder
  encoder = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const timeout = setTimeout(finish, 8000)
    function finish() {
      clearTimeout(timeout)
      script.remove()
      if (typeof window.qrcode === 'function') resolve(window.qrcode)
      else reject(new Error('二维码生成器加载失败'))
    }
    script.onload = script.onerror = finish
    script.src = '/vendor/qrcode.js'
    document.head.append(script)
  }).catch(error => {
    encoder = null
    throw error
  })
  return encoder
}

function draw(encode, invite) {
  const qr = encode(0, 'Q')
  qr.addData(invite)
  qr.make()
  // Leave four blank modules on every side. Never overlay art on the code.
  const count = qr.getModuleCount(), cell = 12
  const canvas = document.createElement('canvas')
  canvas.setAttribute('role','img')
  canvas.setAttribute('aria-label','好友房邀请二维码')
  canvas.width = canvas.height = (count+8)*cell
  const pen = canvas.getContext('2d')
  pen.fillStyle = '#fff'
  pen.fillRect(0,0,canvas.width,canvas.height)
  pen.fillStyle = '#102a25'
  for (let y=0;y<count;y++) {
    for (let x=0;x<count;x++) {
      if (qr.isDark(y,x)) pen.fillRect((x+4)*cell,(y+4)*cell,cell,cell)
    }
  }
  return canvas
}

export function showQr(invite, code) {
  dialog('扫码加入好友房', `<div class="room-qr">
    <div class="qr-mark">
      <div role="status"></div>
      <button data-qr-retry class="ivory" type="button" hidden>重新生成</button>
    </div>
    <div class="qr-info">
      <div class="qr-number">房间号 <strong>${esc(code)}</strong></div>
      <p class="qr-scope">${inviteHint(invite)}</p>
      <div class="qr-link" aria-label="邀请链接">${esc(invite)}</div>
      <button type="button" class="jade" data-qr-copy>${icon('copy')}<span aria-live="polite">复制邀请链接</span></button>
    </div>
  </div>`)
  const panel = $('#modal .room-qr')
  const mark = panel.querySelector('.qr-mark')
  const status = mark.querySelector('[role=status]')
  const retry = mark.querySelector('[data-qr-retry]')
  const active = () => panel.closest('#modal[open]')
  async function generate() {
    retry.hidden = true
    status.textContent = '正在生成二维码…'
    try {
      const encode = await loadEncoder()
      if (active()) mark.replaceChildren(draw(encode,invite))
    } catch {
      if (!active()) return
      status.textContent = '二维码生成失败\n请分享链接或房间号'
      retry.hidden = false
    }
  }
  retry.onclick = generate
  generate()
  const copy = panel.querySelector('[data-qr-copy]')
  copy.onclick = async () => {
    let copied = false
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(invite)
        copied = true
      } else {
        // HTTP LAN pages usually have no Clipboard API. Select the visible URL.
        window.getSelection().selectAllChildren(panel.querySelector('.qr-link'))
        copied = document.execCommand('copy')
      }
    } catch { /* The address stays selectable if clipboard permission is denied. */ }
    if (active()) copy.querySelector('span').textContent = copied ? '已复制邀请链接' : '请长按上方链接复制'
  }
}
