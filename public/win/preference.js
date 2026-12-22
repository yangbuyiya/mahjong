// Choosing a display mode never changes the table clock or the prop/voice switches.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const changes = new EventTarget()
export let winDisplay = localStorage.getItem('winDisplay') === 'simple' ? 'simple' : '3d'

export function wantsEffects() {
  return winDisplay === '3d' && !reducedMotion.matches
}

export function setWinDisplay(mode) {
  if (!['3d', 'simple'].includes(mode) || mode === winDisplay) return
  localStorage.setItem('winDisplay', mode)
  winDisplay = mode
  changes.dispatchEvent(new Event('change'))
}

export function onPreferenceChange(fn) {
  const update = () => fn(wantsEffects())
  reducedMotion.addEventListener('change', update)
  changes.addEventListener('change', update)
  return () => {
    reducedMotion.removeEventListener('change', update)
    changes.removeEventListener('change', update)
  }
}
