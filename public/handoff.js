import { $, toast } from './ui.js'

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
