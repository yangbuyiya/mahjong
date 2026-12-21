// The SVGs are shared by the picker, the flying pieces and the flower bouquet.
const art = {
  egg: `<g transform="rotate(22 32 32)">
    <path d="M32 3C20 3 10 25 10 39a22 22 0 0 0 44 0C54 24 44 3 32 3Z" fill="#cf8550" stroke="#8d4826" stroke-width="2"/>
    <path d="M32 4C21 4 11 26 11 38c0 19 32 24 39 2C54 27 42 4 32 4" fill="#ffd59e"/>
    <ellipse cx="30" cy="27" rx="15" ry="21" fill="#fff0cb"/>
    <path d="M20 27q1-9 8-14" fill="none" stroke="#fff" stroke-linecap="round" stroke-width="6"/>
    <g fill="#c47b41"><circle cx="39" cy="38" r="1.8"/><circle cx="44" cy="34" r="1.2"/><circle cx="45" cy="41" r="1.4"/><circle cx="23" cy="47" r="1.5"/></g>
  </g>`,
  tomato: `<path d="M32 15C18 5 2 19 3 36c0 16 16 27 29 23 14 4 29-8 29-24S46 7 32 15" fill="#bf1722" stroke="#851221" stroke-width="2"/>
    <path d="M32 16C19 7 4 20 5 34s12 20 26 19C61 54 65 9 32 16" fill="#fa3d28"/>
    <path d="M30 18C12 12 1 37 14 45s40-17 16-27" fill="#ff7140"/>
    <path d="M12 31q0-6 7-9" fill="none" stroke="#fff4d5" stroke-width="4.5" stroke-linecap="round"/>
    <circle cx="12" cy="38" r="2.2" fill="#ffdfa9"/>
    <path d="M33 14Q45 8 51 15L39 17Q49 20 48 27L34 20Q32 27 24 29l4-10-13-2 10-4-5-7q7-1 10 7Q30 6 36 3l3 4Z" fill="#6dad37" stroke="#245d32" stroke-width="2" stroke-linejoin="round"/>
    <path d="M31 16q1-7 5-10m-5 10-7-6" fill="none" stroke="#d2e973" stroke-width="2.5" stroke-linecap="round"/>`,
  flower: `<path d="M17 60Q34 49 38 23" stroke="#246440" stroke-width="5" stroke-linecap="round" fill="none"/>
    <path d="M24 54Q4 53 6 30q18 4 18 24m3-1q9-16 26-9-8 17-26 9" fill="#7dbe44" stroke="#235f32" stroke-width="2"/>
    <path d="m11 38 11 13m9 1 15-6" stroke="#d4f383" stroke-width="2.5" stroke-linecap="round"/>
    <g transform="translate(38 23) rotate(20)">
      ${Array.from({length:5}, (_,i)=>`<g transform="rotate(${i*72})">
        <path d="M-5 0C-24-17-5-27 0-19 6-26 22-15 5 0Z" fill="#fc769a" stroke="#a92153" stroke-width="1.7"/>
        <path d="M-8-16q5-6 8 0 3-5 8-1-1 6-8 7Z" fill="#ffd6c6"/>
      </g>`).join('')}
      <circle r="8" fill="#ffca40" stroke="#bd5132" stroke-width="2"/>
      <circle cx="-2" cy="-2" r="3" fill="#fff4a7"/>
    </g>`,
}

const spill = `<path d="M17 20C11 12 9 2 15 6S23 24 28 12 39 3 36 13 40 22 48 14 60 13 51 21 46 31 56 32 64 44 54 41 43 35 46 49 38 62 36 53 27 44 23 54 11 61 16 50 18 39 9 42 0 31 10 32 22 27 12 24 4 15 17 20Z" stroke-width="1.7"/>`
const hits = {
  egg: `<g fill="#fff9e8" stroke="#cf9b5d">${spill}</g>
    <circle cx="32" cy="33" r="13" fill="#ffb915" stroke="#ec8114" stroke-width="2"/>
    <path d="M24 31q1-6 8-6" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/>`,
  tomato: `<g fill="#f3321e" stroke="#aa1021">${spill}</g>
    <path d="M19 33q12-23 24-4T19 33" fill="#ff6740"/>
    <path d="M28 25l-3 4m14 5-3-3m-6 9 1-4" stroke="#ffd877" stroke-width="3" stroke-linecap="round"/>`,
  flower: art.flower,
}

const svg = body => `<svg class="prop-art" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${body}</svg>`
export function propIcon(key) {
  return Object.hasOwn(art,key) ? svg(art[key]) : ''
}

function scatter(root, key, size) {
  const fragment = {egg:'shell',tomato:'sauce',flower:'petal'}[key]
  for (let i=0; i<10; i++) {
    const angle = i*Math.PI/5
    const speed = size*(i%2 ? .82 : 1.23)
    const x = speed*Math.cos(angle), y = speed*Math.sin(angle)
    const bit = document.createElement('i')
    bit.className = i%3===0 ? 'spark' : fragment
    root.append(bit)
    const frames = [0,.25,.5,.75,1].map(t=>{
      const rise = size*(1.15*t*t-.6*t)
      return {
        transform:`translate(${x*t}px,${y*t+rise}px) rotate(${i*37+240*t}deg) scale(${1-.6*t})`,
        opacity:Math.min(1,3-3*t),
      }
    })
    bit.animate(frames,{duration:480+i*19,easing:'ease-out',fill:'forwards'})
  }
}

function impact(root, key, size, reduced, onHit) {
  if (!root.isConnected) return
  root.innerHTML = svg(hits[key])
  if (!reduced) scatter(root,key,size)
  root.firstChild.animate(reduced ? [{opacity:1},{opacity:0}] : [
    {transform:'scale(.5)'}, {transform:'scale(1.46)',offset:.14},
    {transform:'scale(1.1)',offset:.32}, {opacity:1,offset:.68},
    {transform:'translateY(12%) scale(.94)',opacity:0},
  ],reduced ? 300 : 720).onfinish = () => root.remove()
  onHit?.()
}

export function throwProp(key, fromElement, toElement, onHit) {
  const table = document.querySelector('#table')
  if (document.hidden || !table || table.hidden || !Object.hasOwn(art,key)) return
  const a = fromElement?.getBoundingClientRect(), b = toElement?.getBoundingClientRect()
  if (!a?.width || !b?.width) return
  // Seats are rebuilt on each state packet. Freeze coordinates before leaving this frame.
  const bounds = table.getBoundingClientRect()
  const x = a.left+a.width/2, y = a.top+a.height/2
  const tx = b.left+b.width/2, ty = b.top+b.height/2
  const dx = tx-x, dy = ty-y, distance = Math.hypot(dx,dy)
  const size = Math.min(74,Math.max(38,b.width*1.55))
  const root = document.createElement('div')
  if (!root.animate) return onHit?.()
  root.className = 'prop-effect'
  root.setAttribute('aria-hidden','true')
  Object.assign(root.style,{left:tx-bounds.left+'px',top:ty-bounds.top+'px',width:size+'px',height:size+'px'})
  // Keep the unclickable effects below the action bar and hand in the paint order.
  table.insertBefore(root,table.querySelector(':scope > #controls'))
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return impact(root,key,size,true,onHit)
  }
  root.innerHTML = propIcon(key)
  // A ballistic arc with extra lateral clearance for nearly vertical throws.
  const headroom = Math.sqrt(Math.max(0,y-size/2)) + Math.sqrt(Math.max(0,ty-size/2))
  const arc = Math.min(distance*.26, bounds.height*.19, headroom**2/4)
  const bend = (x<bounds.width/2 ? 1 : -1) * Math.max(0,Math.abs(dy)-Math.abs(dx))*.22
  const frames = Array.from({length:21}, (_,i)=>{
    const t = i/20, lift = 4*t*(1-t)
    const left = dx*(t-1)+bend*lift, top = dy*(t-1)-arc*lift
    const spin = (dx<0 ? -1 : 1) * t * (key==='flower' ? 325 : 515)
    return {transform:`translate(${left}px,${top}px) rotate(${spin}deg) scale(${.75+.52*lift})`}
  })
  root.firstChild.animate(frames, {duration:450+Math.min(distance*.13,130),fill:'both'})
    .onfinish = () => impact(root,key,size,false,onHit)
}

export function clearProps() {
  for (const root of document.querySelectorAll('.prop-effect')) {
    for (const animation of root.getAnimations({subtree:true})) {
      animation.onfinish = null
      animation.cancel()
    }
    root.remove()
  }
}
window.addEventListener('resize',clearProps)
window.addEventListener('pagehide',clearProps)
document.addEventListener('visibilitychange',clearProps)
