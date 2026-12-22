// Geometry is local to the announcement. Nothing here owns the table or its tile cache.
export const clamp = x => Math.max(0, Math.min(1, x))
export const phase = (t, from, to) => clamp((t - from) / (to - from))
export const ease = x => 1 - (1 - x) ** 3
export const arc = x => 4*x*(1-x)

export function mesh(T, parent, geometry, material, x=0, y=0, z=0) {
  const m = new T.Mesh(geometry,material)
  m.position.set(x,y,z)
  parent.add(m)
  return m
}

export function texture(T, canvas) {
  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  return tex
}

export function haze(T, group, stops, size, z) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const c = canvas.getContext('2d')
  const gradient = c.createRadialGradient(64,64,0,64,64,64)
  for (const [at, color] of stops) gradient.addColorStop(at,color)
  c.fillStyle = gradient
  c.fillRect(0,0,128,128)
  return mesh(T,group,new T.PlaneGeometry(size,size),new T.MeshBasicMaterial({
    map:texture(T,canvas),transparent:true,depthWrite:false
  }),0,0,z)
}

export function ripple({T,group,gold}, hit) {
  const floor = new T.Group()
  floor.position.y = -1.48
  floor.rotation.x = -1.2
  group.add(floor)
  const shadow = haze(T,floor,[[0,'#0a100eef'],[1,'#0a100e00']],3,0)
  const rings = [0,.065].map((delay,i) => {
    const ring = mesh(T,floor,new T.RingGeometry(.93+i*.04,1,64),
      new T.MeshBasicMaterial({color:i?gold:0xfff4b8,transparent:true,depthWrite:false}))
    ring.renderOrder = 1
    return t => {
      const p = phase(t,hit+delay,hit+delay+.28)
      ring.scale.setScalar(.36+ease(p)*2.16)
      ring.material.opacity = p===0 ? 0 : 1-p*p
    }
  })
  return (t, altitude=0, x=0) => {
    shadow.scale.setScalar(1-altitude*.34)
    shadow.material.opacity = .9-altitude*.5
    shadow.position.x = x
    rings.forEach(sample => sample(t))
  }
}

// One instanced draw call for the spray of gilded chips, sampled in absolute time.
export function burst({T,group,gold,accent},hit) {
  const chips = new T.InstancedMesh(new T.OctahedronGeometry(1),
    new T.MeshStandardMaterial({roughness:.4,metalness:.14}),32)
  const part = new T.Object3D()
  chips.frustumCulled = false
  group.add(chips)
  for (let i=0;i<chips.count;i++)
    chips.setColorAt(i,new T.Color([gold,0xfff4b0,accent,0xffb224][i%4]))
  return t => {
    const p = phase(t,hit,hit+.48)
    chips.visible = p>0 && p<1
    if (!chips.visible) return
    for (let i=0;i<chips.count;i++) {
      const angle = i*2.4
      const r = (.37+ease(p)*(1.52+(i%5)*.23))
      const w = (.06+.027*(i%3))*(1-p*p)
      part.position.set(Math.cos(angle)*r,Math.sin(angle)*r*.78+.18+1.65*p-2.36*p*p,Math.sin(i*17)*.7)
      part.rotation.set(p*7+i,p*10,angle-1.57)
      part.scale.set(w,w*(1.65+2*(1-p)**5),w*.64)
      part.updateMatrix()
      chips.setMatrixAt(i,part.matrix)
    }
    chips.instanceMatrix.needsUpdate = true
  }
}

export function glints({T,group}) {
  const star = new T.Shape()
  star.moveTo(0,1)
  for(const [x,y] of [[-.2,.22],[-.82,0],[-.2,-.22],[0,-1],[.2,-.22],[.82,0],[.2,.22]])
    star.lineTo(x,y)
  const glints = new T.InstancedMesh(new T.ShapeGeometry(star),
    new T.MeshBasicMaterial({color:0xffeb9c}),16)
  glints.frustumCulled = false
  group.add(glints)
  const part = new T.Object3D()
  return t => {
    for(let i=0;i<glints.count;i++){
      const angle = i*2.4+.42*t
      const radius = 1.5+.17*(i%5)
      part.position.set(radius*Math.cos(angle),radius*Math.sin(angle)+.1,-.92)
      part.rotation.z = .24*Math.sin(i+t*6)
      part.scale.setScalar(.035+.13*((1+Math.sin(t*21+i*12.8))/2)**3)
      part.updateMatrix()
      glints.setMatrixAt(i,part.matrix)
    }
    glints.instanceMatrix.needsUpdate = true
  }
}

export function release(group) {
  group.removeFromParent()
  const resources = new Set()
  group.traverse(obj => {
    if (obj.isInstancedMesh) resources.add(obj)
    if (obj.geometry) resources.add(obj.geometry)
    if (obj.material) {
      resources.add(obj.material)
      if (obj.material.map) resources.add(obj.material.map)
      if (obj.material.matcap) resources.add(obj.material.matcap)
    }
  })
  resources.forEach(r => r.dispose())
}
