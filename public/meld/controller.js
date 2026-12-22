import { wantsEffects, onPreferenceChange } from '../win/preference.js'
import { settleTiles } from './motion.js'

const names = { chi:'吃', peng:'碰', gang:'明杠', anGang:'暗杠', buGang:'补杠' }
const duration = 500

// Only a new, adjudicated call may start an animation. The voice protocol uses
// "gang" for both a claimed kong and the upgrade of an earlier pung.
export function confirmedMeld(previous, game) {
  const {call,turn,phase} = game
  if (!previous || phase!=='turn' || !call || call.seq <= (previous.call?.seq ?? 0)) return
  if (!Object.hasOwn(names,call.type)) return
  const before = previous.players[turn].melds
  return game.players[turn].melds.find(({type},i) => {
    if (type==='buGang') return call.type==='gang' && before[i]?.type==='peng'
    return type===call.type && !before[i]
  })
}

export function createMeldCue(board, cue) {
  let timer, lettering, loading, disposed = false
  function warm() {
    if (disposed || loading || document.hidden || !wantsEffects()) return
    loading = import('./lettering.js').then(module=>{
      if (!disposed) lettering = module.lettering
    }).catch(()=>{ /* A short text cue works without the decorative lettering. */ })
  }
  function clear() {
    if (cue.hidden) return
    clearTimeout(timer)
    cue.hidden = true
    cue.replaceChildren()
    cue.classList.remove('animated')
    delete cue.dataset.meld
    delete cue.dataset.seat
    delete cue.dataset.side
    board.stopEffect()
  }
  function changed() {
    if (document.hidden || !wantsEffects()) clear()
    else warm()
  }
  const unsubscribe = onPreferenceChange(changed)
  document.addEventListener('visibilitychange', changed)
  board.ready.then(warm)

  function show(previous, s) {
    if (document.hidden) return
    const meld = confirmedMeld(previous,s.game)
    if (!meld) return
    const seat = s.game.turn
    const kind = meld.type
    const title = names[kind]
    const start = performance.now()
    const animated = wantsEffects()
    const glyph = title.at(-1)
    const art = animated && lettering ? lettering(glyph==='杠'?'gang':kind) : glyph
    const seal = title.length===2 ? `<b>${title[0]}</b>` : ''
    cue.dataset.meld = kind
    cue.dataset.seat = seat
    cue.dataset.side = (seat-s.seat+4)%4
    cue.classList.toggle('animated',animated)
    cue.innerHTML = `<div class="meld-mark" aria-hidden="true">${art}${seal}</div>
      <span class="meld-caption">${'东南西北'[seat]}家<span class="meld-label">${title}</span></span>`
    cue.hidden = false
    timer = setTimeout(clear,duration)
    if (animated && board.canAnimate()) board.startEffect(settleTiles,{meld,start})
  }
  return {
    clear, show,
    destroy() {
      disposed = true
      clear()
      document.removeEventListener('visibilitychange',changed)
      unsubscribe()
    }
  }
}
