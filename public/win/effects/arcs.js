import { ease, mesh, phase } from './shared.js'

// Two cross sections for every ribbon. The narrow white filament, coloured
// corona and soft falloff are baked once, with no bloom pass or extra canvas.
function filament(T) {
  const rgba = new Uint8Array(128*2*4)
  for (let i=0;i<128;i++) {
    const d = Math.abs(i-63.5)/63.5
    const core = Math.exp(-d*d*135)
    const glow = Math.exp(-d*d*6)
    const alpha = 255*Math.min(1,core+.64*glow+.18*(1-d))
    rgba.set([10+245*core,124+83*glow+48*core,255,alpha],i*4)
    rgba.set([255,138+117*glow,26+140*glow+89*core,alpha],(i+128)*4)
  }
  const map = new T.DataTexture(rgba,128,2)
  map.colorSpace = T.SRGBColorSpace
  map.magFilter = map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}

export function interceptArcs({T,group,win}) {
  const multi = win.winners.length>1
  const ids = [], uv = []
  function strip(n, gold=false) {
    const base = uv.length/2
    const row = gold ? .75 : .25
    for (let i=0;i<=n;i++) {
      uv.push(0,row,1,row)
      const a = base+i*2
      if (i<n) ids.push(a,a+1,a+2,a+2,a+1,a+3)
    }
    return Array.from({length:n+1},(_,i)=>({v:base+i*2,x:0,y:0,z:0,r:0}))
  }
  const arcs = [0,Math.PI].map(angle => ({
    angle, spine:strip(40), streak:strip(26,true),
    forks:[strip(9),strip(8),strip(6)]
  }))
  const geometry = new T.BufferGeometry()
  const pos = new T.BufferAttribute(new Float32Array(uv.length/2*3),3)
  pos.setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position',pos)
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geometry.setIndex(ids)
  const light = mesh(T,group,geometry,new T.MeshBasicMaterial({
    map:filament(T),transparent:true,depthWrite:false,side:T.DoubleSide,blending:T.AdditiveBlending
  }))
  light.material.forceSinglePass = true
  light.frustumCulled = false
  light.renderOrder = 1

  // Expand the moving centre lines in camera-local space. All branches share
  // a single dynamic buffer and material, including their end tapers.
  function write(path) {
    for (let i=0;i<path.length;i++) {
      const p = path[i], a = path[i-1] || p, b = path[i+1] || p
      const dx = b.x-a.x, dy = b.y-a.y
      const k = p.r/Math.max(.001,Math.hypot(dx,dy))
      pos.setXYZ(p.v,p.x-dy*k,p.y+dx*k,p.z)
      pos.setXYZ(p.v+1,p.x+dy*k,p.y-dx*k,p.z)
    }
  }

  return t => {
    light.visible = t>.06 && t<.96
    if (!light.visible) return
    const charge = phase(t,.06,.27), stop = phase(t,.27,.52)
    const strength = ease(charge)*(1-phase(t,.78,.96))
    const pulse = (1-stop)*Math.sin(stop*8)
    const spin = charge*2.3+ease(stop)*1.62+2.6*t
    const radius = (multi ? 1.48 : 1.61)+.64*(1-charge)+.26*pulse
    light.material.opacity = strength
    for (const {angle,spine,streak,forks} of arcs) {
      const head = spin+angle+.17*Math.sin(14*t+angle)
      const seed = angle*7.3+t*55
      const span = 2.54*ease(charge)+.16*Math.sin(seed*.23)
      for (let i=0;i<spine.length;i++) {
        const p = spine[i], u = i/40, a = head-span*(1-u)
        const jitter = .094*Math.sin(i*i*.38+seed)+.052*Math.cos(i*4.2-seed*1.27)
        const r = radius+jitter+.088*Math.sin(a*5+t*22)
        p.x = r*Math.cos(a)
        p.y = .08+(r+.23)*Math.sin(a)
        p.z = -.25+.53*Math.sin(a*2+t*7)
        p.r = (.32+.045*Math.sin(seed+i))*(.44+.81*u)*Math.min(1,(1-u)*9)
      }
      write(spine)
      for (let i=0;i<streak.length;i++) {
        const p = streak[i], u = i/26, a = head+.23-(1-u)*1.95
        p.x = (radius-.17)*Math.cos(a)
        p.y = .08+(radius+.07)*Math.sin(a)
        p.z = -.36+.44*Math.sin(a*2+t*7)
        p.r = .13*Math.sin(u*Math.PI)
      }
      write(streak)
      for (let j=0;j<forks.length;j++) {
        const path = forks[j], root = spine[10+j*12]
        const a = head-span*(1-(10+j*12)/40)
        const length = (multi ? .36 : .49)+.21*Math.sin(seed*.52+j*2.4)
        for (let i=0;i<path.length;i++) {
          const p = path[i], u = i/(path.length-1)
          const d = length*u
          const kink = .14*Math.sin(seed*1.4+i*7.9+j)*Math.sin(u*Math.PI)
          const bend = d*(j===1 ? -.85 : .83)+kink
          p.x = root.x+(d+kink)*Math.cos(a)-bend*Math.sin(a)
          p.y = root.y+(d+kink)*Math.sin(a)+bend*Math.cos(a)
          p.z = root.z-.44*u
          p.r = .175*(1-u)
        }
        write(path)
      }
    }
    pos.needsUpdate = true
  }
}
