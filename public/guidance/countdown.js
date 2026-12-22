import { play } from '../ui.js'

export const canVibrate = typeof navigator.vibrate === 'function'
export let vibrationEnabled = canVibrate && localStorage.getItem('countdownVibration') === 'on'
export function toggleVibration() {
  if (!canVibrate) return
  vibrationEnabled = !vibrationEnabled
  localStorage.setItem('countdownVibration', vibrationEnabled ? 'on' : 'off')
}

let step, lastSecond, restoredTimer
document.addEventListener('visibilitychange', () => {
  // app.js immediately ticks on resume. Redraw the current second silently.
  const timer = document.getElementById('timer')
  if (document.hidden) timer?.classList.remove('urgent')
  restoredTimer = document.hidden ? null : timer
})

export function remind(state, left, timer) {
  const resumed = restoredTimer === timer
  restoredTimer = null
  const {game, seat, players, id} = state
  const active = left > 0 && left <= 5 && !!game.options && !players[seat].trustee &&
    game.phase !== 'win' && game.phase !== 'over' && !document.hidden &&
    document.getElementById('lost')?.hidden !== false
  timer.classList.toggle('urgent', active)
  if (!active) return
  // A fresh snapshot can shift the local clock back across a second boundary.
  if (step === id && left >= lastSecond) return
  step = id
  lastSecond = left
  if (resumed || navigator.userActivation?.hasBeenActive === false) return
  play([left === 1 ? 1175 : 880], .105)
  if (vibrationEnabled) {
    try { navigator.vibrate(30) } catch { /* The browser can block haptics. */ }
  }
}
