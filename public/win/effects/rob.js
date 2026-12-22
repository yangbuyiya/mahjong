import { face, tileSkin } from '../../tiles.js'
import { mesh, phase, texture, burst, ripple } from './shared.js'
import { interceptArcs } from './arcs.js'

function tile({T,group,win,accent,RoundedBoxGeometry}) {
  const piece = new T.Group()
  group.add(piece)
  const art = tileSkin()
  const back = new RoundedBoxGeometry(1.83,2.42,.45,3,.14)
  art?.backUV(back)
  mesh(T,piece,back,new T.MeshStandardMaterial({
    color:art?0xffdda8:accent,map:art?texture(T,art.back()):null,roughness:.29
  }),0,0,-.39)
  mesh(T,piece,new RoundedBoxGeometry(1.83,2.42,.73,3,.17),
    new T.MeshStandardMaterial({color:art?0xffe0a8:0xfff2d8,roughness:.37}))
  mesh(T,piece,new T.PlaneGeometry(1.74,2.28),new T.MeshBasicMaterial({
    map:texture(T,face(win.tile)),transparent:true,alphaTest:.08
  }),0,0,.378)
  return piece
}

export function robKong(ctx) {
  const {win,direction} = ctx
  const piece = tile(ctx)
  const arcs = interceptArcs(ctx)
  const [x,y] = direction(win.from)
  const [tx,ty] = win.winners.length===1 ? direction(win.winners[0]) : [0,0]
  const hit = .27
  const spray = burst(ctx,hit)
  // Keep the floor behind the tumbling tile, even when it enters from below.
  const ground = new ctx.T.Group()
  ctx.group.add(ground)
  const floor = ripple({...ctx,group:ground},hit)
  return t => {
    // The throw accelerates into the catch. Match its velocity on contact,
    // then damp the recoil and let the tile balance toward the winner.
    const approach = phase(t,0,hit)
    const dt = Math.max(0,t-hit)
    const recoil = Math.exp(-dt*11)*Math.sin(dt*24)
    const flight = 1-approach*(.5+.5*approach)
    const offset = flight-.235*recoil
    const lift = .18*Math.sin(11*dt)*Math.exp(-dt*3)
    piece.position.set(1.96*x*offset+.1*tx,.06+1.64*y*offset+.08*ty+lift,.32-1.7*flight+.48*recoil)
    piece.rotation.set(.2+.13*ty-.68*offset,
      -.28+.5*tx+3.8*flight-.64*recoil+.095*Math.sin(9*dt),
      .15-.82*offset+.21*recoil+.045*Math.sin(dt*12))
    piece.scale.setScalar(1-.27*flight)
    ground.position.z = -3*flight
    arcs(t)
    spray(t)
    floor(t,.48+lift,piece.position.x)
  }
}
