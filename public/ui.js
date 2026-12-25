const shapes = {
  settings: '<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2.5"/><circle cx="9" cy="17" r="2.5"/>',
  voice: '<path d="M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 10v4"/>',
  chat: '<path d="M21 11c0 4.4-4 8-9 8a11 11 0 0 1-3-.4L4 21l1-5a7.8 7.8 0 0 1-2-5c0-4.4 4-8 9-8s9 3.6 9 8Z"/><path d="M8 11h.1M12 11h.1M16 11h.1"/>',
  music: '<path d="M9 17V6l12-3v12M9 10l12-3"/><ellipse cx="6" cy="18" rx="3" ry="2.5"/><ellipse cx="18" cy="16" rx="3" ry="2.5"/>',
  swap: '<path d="M3 8h17l-4-4m5 12H4l4 4"/>',
  edit: '<path d="m4 16 12-12 4 4-12 12-5 1zM14 6l4 4"/>',
  sound: '<path d="m3 9 4 0 5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14"/>',
  muted: '<path d="M3 9h4l5-5v16l-5-5H3zM16 10l5 5m0-5-5 5"/>',
  book: '<path d="M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6v14"/>',
  full: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
  install: '<path d="M12 3v10m0 0 4-4m-4 4L8 9"/><path d="M4 16v3q0 2 2 2h12q2 0 2-2v-3"/>',
  exit: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  globe: '<circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.5" ry="9.5"/><path d="M2.5 12h19M5 6q7 3 14 0M5 18q7-3 14 0"/>',
  create: '<path d="M2 11 12 3l10 8M5 10v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9M9 14h6m-3-3v6"/>',
  join: '<path d="M11 4h8q1 0 1 1v14q0 1-1 1h-8M3 12h12M10 7l5 5-5 5"/>',
  bot: '<rect x="4" y="7" width="16" height="13" rx="4"/><path d="M9 12v2m6-2v2m-3-7V4m-1 0h2M2 12v3m20-3v3M10 17h4"/>',
  next:'<path d="m9 6 6 6-6 6"/>',
  close:'<path d="M6 6l12 12M18 6 6 18"/>',
  copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4q0-1-1-1H4Q3 3 3 4v10q0 1 1 1h1"/>',
  log:'<path d="M8 6h13M8 12h13M8 18h13M3 6h1m-1 6h1m-1 6h1"/>',
  player:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 6 0 0 1 16 0v2"/>',
  friends:'<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a7 5 0 0 1 14 0v1M15 5a3.5 3.5 0 0 1 0 6.6M18 14q4 1 4 6"/>',
  addFriend:'<circle cx="8.5" cy="7" r="3.5"/><path d="M2 20v-1a6.5 5.5 0 0 1 13 0v1M19 7v7m-3.5-3.5h7"/>',
}
export const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85">${shapes[name]}</svg>`
export const $ = selector => document.querySelector(selector)
export function esc(value) {
  return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
}

let hide
export function toast(text, duration=2400) {
  clearTimeout(hide)
  $('#notice').textContent = text
  $('#notice').classList.add('show')
  hide = setTimeout(() => $('#notice').classList.remove('show'), duration)
}
export function dialog(title, body, formAction='') {
  const el = $('#modal')
  el.innerHTML = `<button class="close" aria-label="关闭" data-do="close">${icon('close')}</button>
    <h2>${title}</h2><form data-action="${formAction}">${body}</form>`
  el.showModal()
  el.querySelector('input:not([type=range])')?.select()
}
// Keep optional dialogs off the lobby request path. A failed module fetch needs a fresh URL.
export function lazyPanel(path) {
  let pending, attempt = 0
  return () => {
    if (pending) return pending
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = path+'.css'
    const styles = new Promise((resolve, reject) => {
      link.onload = resolve
      link.onerror = reject
      document.head.append(link)
    })
    const retry = attempt ? '?retry='+attempt : ''
    pending = Promise.all([import(path+'.js'+retry), styles]).then(([panel]) => panel)
      .catch(error => {
        link.remove()
        pending = null
        attempt++
        throw error
      })
    return pending
  }
}

let ac
let sound = localStorage.getItem('sound') !== 'off'
export function audioButton(toggle = false) {
  if (toggle) {
    sound = !sound
    localStorage.setItem('sound', sound ? 'on' : 'off')
  }
  const button = $('[data-do="sound"]')
  button.innerHTML = icon(sound ? 'sound' : 'muted')
  button.title = sound ? '关闭音效' : '打开音效'
  button.setAttribute('aria-label', button.title)
}
export function audioContext() {
  if (!window.AudioContext) return
  ac ??= new AudioContext()
  if (ac.state === 'suspended' || ac.state === 'interrupted') ac.resume().catch(() => {})
  return ac
}
export function play(notes=[640], duration=.12) {
  if (!sound || !audioContext()) return
  notes.forEach((hz,i) => {
    const at = ac.currentTime + .093*i
    const tone = ac.createOscillator(), gain = ac.createGain()
    tone.type = 'sine'
    tone.frequency.setValueAtTime(hz, at)
    tone.frequency.exponentialRampToValueAtTime(hz*.95, at+duration)
    gain.gain.setValueAtTime(.0001,at)
    gain.gain.exponentialRampToValueAtTime(.11,at+.005)
    gain.gain.exponentialRampToValueAtTime(.0001,at+duration)
    tone.connect(gain).connect(ac.destination)
    tone.start(at)
    tone.stop(at+duration)
  })
}
