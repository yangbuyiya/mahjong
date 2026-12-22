import { createMascot } from './mascot.js'
import { phase, arc, ease, ripple, burst } from './shared.js'

export function selfDraw(ctx) {
  const {T,group,hunan,direction,win} = ctx
  const {root,pose} = createMascot(T,hunan)
  group.add(root)
  const impact = .57
  const floor = ripple(ctx,impact)
  const spray = burst(ctx,impact)
  const [x,y] = direction(win.winners[0])
  return t => {
    const jump = phase(t,.15,impact)
    const flight = arc(jump)
    const origin = 1-ease(phase(t,.03,.48))
    const lift = flight*1.15+.14*arc(phase(t,.59,.7))
    root.position.set(x*origin*1.55,-1.46+lift+y*origin*.56,.38*flight)
    root.rotation.y = -x*origin*.66 + .24*Math.sin(t*9)
    root.rotation.z = -.14*x*flight
    root.scale.setScalar((1-.36*origin)*(1-.086*flight))
    pose(t)
    floor(t,flight,root.position.x)
    spray(t)
  }
}
