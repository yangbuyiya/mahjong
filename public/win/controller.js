import { onPreferenceChange, wantsEffects } from './preference.js'
import { showPanel, repaintTile } from './panel.js'

// One controller per table. Only the server can advance to the next hand or to results.
export function createWinDisplay(board, table) {
  const panel = table.querySelector('#win-panel')
  const stage = () => panel.querySelector('.win-stage')
  let current, timer, effects, preload, idle, disposed = false

  function warm() {
    clearTimeout(idle)
    if (disposed || preload || !board.canAnimate() || document.hidden || !wantsEffects()) return
    idle = setTimeout(() => {
      if (disposed || document.hidden || !wantsEffects()) return
      preload = import('./effects/index.js').then(module => {
        if (!disposed) effects = module
      }).catch(() => { /* Keep the text layer independent of 3D. */ })
    }, 0)
  }

  function simplify() {
    panel.classList.remove('animated')
    board.stopEffect()
  }
  function clear() {
    clearTimeout(timer)
    simplify()
    panel.hidden = true
    panel.replaceChildren()
    delete table.dataset.win
    current = null
  }
  function visibility() {
    if (document.hidden || !wantsEffects()) simplify()
    else warm()
  }
  const unsubscribe = onPreferenceChange(visibility)
  document.addEventListener('visibilitychange', visibility)
  table.addEventListener('webglcontextlost', simplify, true)
  board.ready.then(warm)

  function update(s, resumed) {
    const win = s.game.win
    if (s.game.phase !== 'win' || !win) {
      if (current) clear()
      return
    }
    const id = [s.code, s.round, win.seq].join('/')
    const remaining = Math.max(0, s.winEndsAt - s.now)
    const end = performance.now() + remaining
    if (current?.id === id) {
      current.end = Math.min(current.end, end)
      if (resumed) simplify()
      return
    }
    clear()
    current = { id, end, tile:win.tile }
    table.dataset.win = win.type
    const animate = !!effects && remaining>0 && !document.hidden && !resumed && wantsEffects() && board.canAnimate()
    showPanel(panel, win, s.players.map(p => p.name), animate)
    // A late snapshot can only shorten the window. Keep the static result until the next state.
    if (animate) {
      const ok = board.startEffect(effects.createEffect, {
        win, seat:s.seat, stage:stage(), remaining:() => current.end - performance.now()
      })
      if (!ok) simplify()
      else timer = setTimeout(simplify, Math.max(0, end-performance.now()))
    }
  }

  return {
    update,
    repaint() { if (current) repaintTile(panel, current.tile) },
    suspend: simplify,
    destroy() {
      disposed = true
      clearTimeout(idle)
      clear()
      document.removeEventListener('visibilitychange', visibility)
      table.removeEventListener('webglcontextlost', simplify, true)
      unsubscribe()
    }
  }
}
