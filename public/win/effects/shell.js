import { mesh, texture, haze, phase } from './shared.js'

// Bake studio lights into a small normal lookup. No HDR panorama, extra lights or shadow pass.
function metal(T, gold) {
  const canvas = document.createElement('canvas')
  const n = canvas.width = canvas.height = 160
  const c = canvas.getContext('2d')
  const pixels = c.createImageData(n,n)
  const tint = gold ? [1,.62,.21] : [.22,.30,.42]
  for (let i=0;i<n*n;i++) {
    const x = 2*(i%n+.5)/n-1, y = 1-2*(Math.floor(i/n)+.5)/n
    const r = Math.hypot(x,y)
    const soft = Math.exp(-((x+.39)**2+(y-.48)**2)*4)
    const key = Math.exp(-((x+.43)**2*19+(y-.5)**2*48))
    const edge = Math.exp(-((r-.94)**2)*260)
    const rim = Math.exp(-((x-.8)**2*82+(y-.22)**2*8))
    const glow = .08+.5*soft+.16*Math.max(0,y)+.35*edge
    const bounce = Math.exp(-((y+.82)**2)*78)*.31
    const grain = Math.sin(i*841.4+Math.sin(i)*85)*.016
    const lit = gold ? glow*1.48+.16 : glow
    const bright = key*.68 + rim*.72 + edge**3*.55
    for(let k=0;k<3;k++){
      const reflection = k===0 ? 1 : k===1 ? .69 : .33
      pixels.data[i*4+k] = (tint[k]*lit+grain+bright*(gold ? .48 : 1)+bounce*reflection)*255
    }
    pixels.data[i*4+3] = 255
  }
  c.putImageData(pixels,0,0)
  return new T.MeshMatcapMaterial({matcap:texture(T,canvas)})
}

function fuse(T, shell) {
  const path = new T.CatmullRomCurve3([
    new T.Vector3(0,1.44,0), new T.Vector3(.055,1.82,0),
    new T.Vector3(.4,2.01,.04), new T.Vector3(.9,1.94,.2), new T.Vector3(1.22,2.11,.23)
  ])
  const segments = 68
  const {normals,binormals} = path.computeFrenetFrames(segments,false)
  const rope = [0xffc072,0xb47139,0x774421].map((color,i)=>{
    const strand = path.getSpacedPoints(segments)
    strand.forEach((p,j)=>{
      const a = (i/3+6*j/segments)*2*Math.PI
      p.addScaledVector(normals[j],.042*Math.cos(a)).addScaledVector(binormals[j],.042*Math.sin(a))
    })
    return mesh(T,shell,new T.TubeGeometry(new T.CatmullRomCurve3(strand),segments,.045,5),
      new T.MeshStandardMaterial({color}))
  })
  const tip = new T.Group()
  shell.add(tip)
  const fire = haze(T,tip,[[0,'white'],[.14,'#fff991'],[.36,'#ff921ad9'],[1,'#ff240000']],1.36,0)
  fire.material.blending = T.AdditiveBlending
  const ember = mesh(T,tip,new T.SphereGeometry(.09,10,8),new T.MeshBasicMaterial({color:0xfffbd9}))
  const sparks = new T.InstancedMesh(new T.OctahedronGeometry(1),
    new T.MeshBasicMaterial({color:0xffd258}),22)
  sparks.frustumCulled = false
  tip.add(sparks)
  const spark = new T.Object3D()
  return (t,length) => {
    const steps = Math.ceil(length*segments)
    for(const line of rope) line.geometry.setDrawRange(0,steps*5*6)
    path.getPointAt(steps/segments,tip.position)
    fire.scale.setScalar(.88+.16*Math.sin(t*179)+.38*(1-length))
    ember.scale.setScalar(1+.3*Math.sin(t*236))
    for(let i=0;i<sparks.count;i++){
      const age = (t*12+i*.731)%1, angle = i*2.4+Math.floor(t*12+i*.731)
      const r = age*(.3+.098*(i%6))
      spark.position.set(Math.cos(angle)*r,Math.sin(angle)*r-.16*age**2,.1)
      spark.rotation.z = angle-Math.PI/2
      spark.scale.set(.023,.16,.023).multiplyScalar(1-age)
      spark.updateMatrix()
      sparks.setMatrixAt(i,spark.matrix)
    }
    sparks.instanceMatrix.needsUpdate = true
  }
}

export function createShell({group,T},hit) {
  const shell = new T.Group()
  group.add(shell)
  const steel = metal(T,false)
  const brass = metal(T,true)
  const dark = new T.MeshStandardMaterial({color:0x140e09,roughness:.76})
  mesh(T,shell,new T.SphereGeometry(1.13,48,32),steel)
  // Rolled brass rims, a recessed iron seam and a stepped, knurled fuse collar.
  const ring = (radius,y,tube,mat) => {
    mesh(T,shell,new T.TorusGeometry(radius,tube,8,56),mat,0,y).rotation.x = Math.PI/2
  }
  ring(1.08,-.31,.023,dark)
  ring(1.095,-.265,.013,brass)
  ring(1.071,-.36,.013,brass)
  ring(.62,.928,.032,dark)
  ring(.61,.95,.026,brass)
  mesh(T,shell,new T.CylinderGeometry(.33,.48,.29,32),brass,0,1.15)
  mesh(T,shell,new T.CylinderGeometry(.305,.32,.22,12),dark,0,1.34)
  ring(.329,1.265,.039,brass)
  ring(.286,1.42,.058,brass)
  const bolts = new T.InstancedMesh(new T.SphereGeometry(.052,9,6),brass,10)
  const m = new T.Matrix4()
  for(let i=0;i<bolts.count;i++){
    const a = 2*Math.PI*i/bolts.count
    bolts.setMatrixAt(i,m.makeTranslation(.746*Math.cos(a),.832,.746*Math.sin(a)))
  }
  shell.add(bolts)
  const burn = fuse(T,shell)
  const ignition = haze(T,shell,[[0,'#fffdd0'],[.32,'#ffb13aaf'],[1,'#ff2d0000']],2.76,.99)
  ignition.position.y = .86
  ignition.material.blending = T.AdditiveBlending
  return (t,x,y,roll) => {
    shell.visible = t<hit
    if (!shell.visible) return
    shell.position.set(x,y,0)
    shell.rotation.set(.28,Math.sin(t*13)*.29,roll)
    burn(t,1-phase(t,.015,hit))
    const heat = phase(t,hit-.09,hit)**2
    ignition.material.opacity = .06+heat
    steel.color.setRGB(1+heat*4,1,1-heat*.7)
  }
}
