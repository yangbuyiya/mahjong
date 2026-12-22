import { bomb } from './bomb.js'
import { selfDraw } from './self.js'
import { robKong } from './rob.js'
import { multi } from './multi.js'
import { haze, phase, release, glints } from './shared.js'

const effects = { hu:bomb, zimo:selfDraw, qiangganghu:robKong }
const directions = [[0,-1],[1,0],[0,1],[-1,0]]

// Project a responsive CSS slot into the existing camera, with world lighting and depth.
export function createEffect({T,camera,canvas,stage,hunan,RoundedBoxGeometry,win,seat,remaining}) {
  const anchor = new T.Group()
  const group = new T.Group()
  anchor.add(group)
  const ctx = {
    T,group,hunan,RoundedBoxGeometry,win,gold:0xffcc54,
    accent:document.body.dataset.skin==='spring' ? 0xde2723 : hunan ? 0x9553d4 : 0x11ab8c,
    direction:i => directions[(i-seat+4)%4]
  }
  let sample, extra, shimmer
  try {
    const backdrop = haze(T,group,[[0,'#020d18f5'],[.53,'#020d18c8'],[1,'#020d1800']],6.7,-2)
    backdrop.renderOrder = -3
    const halo = haze(T,group,[[0,'#ffe488cb'],[.57,'#ffb33266'],[1,'#ffa91900']],5.2,-1.35)
    halo.renderOrder = -2
    shimmer = glints(ctx)
    sample = effects[win.type](ctx)
    if (win.winners.length>1) extra = multi(ctx)
    camera.add(anchor)
  } catch (error) {
    release(anchor)
    throw error
  }
  return {
    resize() {
      const box = canvas.getBoundingClientRect()
      const slot = stage.getBoundingClientRect()
      const depth = 8
      const unit = 2*depth*Math.tan(camera.fov*Math.PI/360)/box.height
      const scale = Math.min(slot.width/5.2,slot.height/4.9)
      const x = slot.left+slot.width/2
      const y = Math.max(box.top+scale*2.43,Math.min(box.bottom-scale*2.14,slot.top+slot.height/2))
      anchor.position.set((x-box.left-box.width/2)*unit,(box.top+box.height/2-y)*unit,-depth)
      anchor.scale.setScalar(unit*scale)
    },
    update() {
      const left = remaining()
      if (left<=0) return false
      const t = phase(2000-left,0,2000)
      group.scale.setScalar(1-.18*(1-phase(t,0,.08))-.24*phase(t,.94,1))
      sample(t)
      extra?.(t)
      shimmer(t)
      return true
    },
    dispose() { release(anchor) }
  }
}
