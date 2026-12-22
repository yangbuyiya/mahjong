// Brush contours drawn top to bottom in a 250-unit square. Keep the counter in 口 open.
function strokes(T) {
  const brush = points => {
    const path = new T.Shape()
    const [[x,y], ...lines] = points
    path.moveTo(x,-y)
    for (const [a,b,c,d,e,f] of lines) {
      if (e !== undefined) path.bezierCurveTo(a,-b,c,-d,e,-f)
      else if (c !== undefined) path.quadraticCurveTo(a,-b,c,-d)
      else path.lineTo(a,-b)
    }
    path.closePath()
    return path
  }
  const left = brush([
    [49,11], [69,3,100,17,93,28], [88,35,84,55],
    [96,49,104,48], [112,48,114,58], [114,62,109,64],
    [104,65,81,73], [72,110], [83,106,92,100],
    [98,96,112,110,107,117], [99,126,88,154],
    [98,163,87,166], [74,166,44,178],
    [44,193,36,192], [28,188,27,174],
    [24,149,19,132,10,123], [18,119,30,122], [53,115],
    [59,80], [42,86,25,95], [16,99,5,91,0,79],
    [13,81,26,75,61,62], [64,37,67,23,49,11],
  ])
  left.holes.push(brush([[39,137],[58,130,86,121],[73,153],[43,163]]))
  const right = brush([
    [119,36], [127,35,137,39], [164,33,193,18,206,8],
    [213,1,236,13,249,29], [251,34,245,42],
    [235,62,240,145,240,174], [241,202,229,225,210,237],
    [205,240,201,233], [193,217,178,200,157,187],
    [183,194,198,193], [206,194,207,169], [211,82,213,49,210,33],
    [184,39,161,51], [157,80], [176,71,183,72],
    [195,72,199,82], [200,88,185,90], [155,98],
    [148,124], [164,116,176,113], [191,111,197,122],
    [197,129,183,130], [163,134,143,140],
    [130,182,99,215,44,231], [70,217,85,198],
    [99,179,100,174], [91,182], [108,158,117,125],
    [127,89,132,57,119,36],
  ])
  return [left,right]
}

// A small studio reflection map. Tilted faces catch the softboxes as the seal spins.
function reflection(T) {
  const n = 64, pixels = new Uint8Array(n*n*4)
  for (let i=0; i<n*n; i++) {
    const x = (i%n+.5)/n*2-1, y = (Math.floor(i/n)+.5)/n*2-1
    const band = y-.29*x+.12*x*x
    const broad = Math.exp(-28*(band-.08)**2)
    const edge = Math.exp(-100*(Math.abs(band)-.48)**2)
    const shine = Math.exp(-360*(band-.12)**2) + Math.exp(-250*(x+.55)**2) +
      Math.exp(-900*(band+.16)**2) + Math.exp(-480*(band-.54)**2)
    const light = Math.min(1, broad+edge+.34*shine)
    pixels.set([170+85*light,65+148*light+40*Math.min(1,shine),
      10+52*light+184*Math.min(1,shine),255],i*4)
  }
  const texture = new T.DataTexture(pixels,n,n)
  texture.colorSpace = T.SRGBColorSpace
  texture.magFilter = texture.minFilter = T.LinearFilter
  texture.needsUpdate = true
  return texture
}

export function createHu(T) {
  const root = new T.Group()
  const depth = 15
  const shape = new T.ExtrudeGeometry(strokes(T), {
    depth, curveSegments:6, bevelThickness:4, bevelSize:3.4, bevelSegments:2,
  })
  const {position, normal} = shape.attributes
  const colors = new T.BufferAttribute(new Float32Array(position.count*3),3)
  const ink = new T.Color()
  const n = new T.Vector3()
  for (let i=0; i<position.count; i++) {
    const x = position.getX(i), y = -position.getY(i), z = position.getZ(i)
    if (z > depth) {
      ink.setHex(z > depth+3.9 ? 0xfffce5 : 0xffffc4)
      // Slightly convex broad strokes carry the highlight across the front.
      if (normal.getZ(i) > .99) {
        n.set((x-124)*.0022,(118-y)*.0035,1).normalize()
        normal.setXYZ(i,n.x,n.y,n.z)
      }
    } else {
      ink.setHex(z < 0 ? 0xffdb63 : z === depth ? 0xca210e : 0x900817)
      const shift = 1-Math.max(0,z)/depth
      position.setXY(i,x+shift*1.8,-y-shift*4.5)
    }
    colors.setXYZ(i,ink.r,ink.g,ink.b)
  }
  shape.setAttribute('color',colors)
  shape.center()
  const scale = 2.2 / (shape.boundingBox.max.y - shape.boundingBox.min.y)
  shape.scale(scale,scale,scale)
  root.add(new T.Mesh(shape, new T.MeshMatcapMaterial({matcap:reflection(T),vertexColors:true})))
  return root
}
