import { $, dialog, toast } from './ui.js'

// Clear sensitive views before waiting for the new lobby connection. A
// handoff gives up this tab's seat, not its signed-in account.
export function releaseSeat(render,name) {
  sessionStorage.removeItem('session')
  $('#skin-detail').close()
  $('#modal').close()
  $('#modal').replaceChildren()
  $('#waiting').replaceChildren()
  render({screen:'lobby',name})
  const notify = () => {
    if (document.body.dataset.screen==='lobby') toast('牌局已转到另一台设备，本机已回到大厅')
  }
  if (document.hidden) document.addEventListener('visibilitychange',notify,{once:true})
  else notify()
}

export function resumeNotice({handoff,restored}) {
  if (handoff) return '已在本机接手，另一台设备已回到大厅'
  if (restored) return '牌局已恢复，欢迎回来'
}

// Only a click on this offer's confirmation can transfer control.
export function offerTakeover(send,{id,remainingMs}) {
  const modal = $('#modal')
  if (modal.open) return send('takeover',{action:'cancel',id})
  dialog('接管牌局', `<p>接管后，本机继续打牌，原设备将退出通话并回到大厅。</p>
    <div class="seat-actions">
      <button type="button" class="ivory" data-takeover="no">留在大厅</button>
      <button type="button" class="jade" data-takeover="yes">接管此桌</button>
    </div>`, 'confirmSeat')
  const form = modal.querySelector('form')
  const timer = setTimeout(() => {
    if (form.isConnected && modal.open) {
      modal.close()
      toast('接管请求已过期，可在「我的」中重新申请')
    }
  }, remainingMs)
  const cancel = () => {
    if (modal.open && form.isConnected) return modal.addEventListener('close',cancel,{once:true})
    clearTimeout(timer)
    if (form.isConnected) send('takeover',{action:'cancel',id})
  }
  modal.addEventListener('close',cancel,{once:true})
  form.querySelector('[data-takeover=yes]').onclick = () => {
    clearTimeout(timer)
    modal.removeEventListener('close',cancel)
    modal.close()
    send('takeover',{action:'confirm',id})
  }
  form.querySelector('[data-takeover=no]').onclick = () => modal.close()
}
