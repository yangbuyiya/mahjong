import { mesh, phase, ease } from './shared.js'

// Keep each tip inside the stage so even the player behind the text gets a visible ray.
export function multi({T,group,win,direction,gold}) {
  const up = new T.Vector3(0,1,0)
  const rays = win.winners.map(seat => {
    const [x,y] = direction(seat)
    const path = new T.QuadraticBezierCurve3(new T.Vector3(0,0,-.76),
      new T.Vector3(x*1.45-y*.38,y*1.45+x*.38,-.2),new T.Vector3(x*2.21,y*2.08,.27))
    const trail = mesh(T,group,new T.TubeGeometry(path,28,.045,6),
      new T.MeshBasicMaterial({transparent:true,depthWrite:false,color:gold}))
    const arrow = mesh(T,group,new T.ConeGeometry(.18,.38,5),
      new T.MeshBasicMaterial({color:0xfff4ad,transparent:true,depthWrite:false}))
    trail.renderOrder = arrow.renderOrder = 5
    return t => {
      const p = ease(phase(t,win.type==='hu' ? .535 : .28,.73))
      const q = ease(phase(t,.84,.98))
      trail.visible = arrow.visible = p>0 && q<1
      trail.geometry.setDrawRange(36*Math.floor(q*28),36*Math.ceil((p-q)*28))
      trail.material.opacity = .88*(1-q)
      path.getPoint(p,arrow.position)
      arrow.quaternion.setFromUnitVectors(up,path.getTangent(p))
      arrow.scale.setScalar(1-q)
    }
  })
  return t => rays.forEach(sample => sample(t))
}
