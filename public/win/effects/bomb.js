import { arc, phase, ripple, burst } from './shared.js'
import { createShell } from './shell.js'
import { blast } from './blast.js'
import { createHu } from './calligraphy.js'

export function bomb(ctx) {
  const {T,group,win,direction} = ctx
  const hit = .465
  const shell = createShell(ctx,hit)
  const explosion = blast(ctx,hit)
  const spray = burst(ctx,hit)
  const floor = ripple(ctx,hit)
  const glyph = createHu(T)
  const [side,vertical] = direction(win.from)
  group.add(glyph)
  return t => {
    // A parabolic drop followed by two bounces with decreasing time of flight.
    const fall = phase(t,0,.214)
    const hop = arc(phase(t,.214,.32))
    const settle = arc(phase(t,.32,.362))
    const height = (1-fall**2)*(.83+.22*vertical)+.32*hop+.058*settle
    const approach = (1-phase(t,0,.36))**2
    const x = (side||-.74)*1.37*approach
    const roll = -.12+.38*Math.sin(13*t)*approach+.092*hop+.08*Math.sin(t*32)*(1-phase(t,.3,.45))
    shell(t,x,-.34+height,roll-x*.57)
    floor(t,height,x)
    explosion(t)
    spray(t)
    const reveal = phase(t,hit+.124,hit+.348)
    glyph.visible = reveal>0
    if (glyph.visible) {
      // A short spring settle keeps the lettering readable after the flash.
      const easeOut = 1-(1-reveal)**3
      glyph.position.set(.1,-.27+.36*easeOut+.06*arc(reveal),1.12)
      glyph.rotation.set(-.08,.32+1.28*(1-easeOut)-.32*reveal,.075-.34*(1-easeOut))
      glyph.scale.setScalar(easeOut+.22*Math.sin(reveal*Math.PI*2)*(1-reveal))
    }
  }
}
