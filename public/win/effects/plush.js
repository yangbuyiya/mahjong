// Build one vertex-coloured mesh per moving joint, including the little details.
// Tiny facial features share the same material, without a texture download.
export function plush(T) {
  const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: .72 })
  return function part(parent, x, y, z, build) {
    const points = [], colors = [], indices = []
    function surface(tint, sides, rings, sample) {
      const gradient = typeof tint === 'function'
      const color = new T.Color(gradient ? 0 : tint)
      let prev
      for (let j = 0; j <= rings; j++) {
        const start = points.length / 3
        const count = j === 0 || j === rings ? 1 : sides
        const v = j / rings
        for (let i = 0; i < count; i++) {
          const a = Math.PI * 2 * i / sides
          sample(v, Math.cos(a), Math.sin(a))
          if (gradient) color.setHex(tint(v, a))
          colors.push(color.r, color.g, color.b)
        }
        if (j > 0) {
          for (let i = 0; i < sides; i++) {
            const k = (i + 1) % sides
            if (j === 1) indices.push(prev, start + i, start + k)
            else if (j === rings) indices.push(prev + i, start, prev + k)
            else indices.push(prev + i, start + i, prev + k, prev + k, start + i, start + k)
          }
        }
        prev = start
      }
    }
    // Tilt about Z, then turn about Y to follow the curve of the face.
    function oval(tint, x, y, z, w, h, d, tilt = 0, turn = 0, taper = 0) {
      const cs = Math.cos(tilt), sn = Math.sin(tilt)
      const cy = Math.cos(turn), sy = Math.sin(turn)
      const n = w > .6 ? 32 : w > .12 ? 16 : w > .065 ? 12 : 8
      surface(tint, n, Math.ceil(n * .6), (v, u, s) => {
        const t = -Math.cos(Math.PI * v)
        const r = Math.sin(Math.PI * v) * (1 - t * taper)
        const px = w * u * r * cs - h * t * sn
        const py = w * u * r * sn + h * t * cs
        points.push(x + px * cy + d * s * r * sy, y + py, z + d * s * r * cy - px * sy)
      })
    }
    // Variable-radius tube around a quadratic arc in the local XY plane.
    function arc(tint, a, b, c, width, depth, taper = 0) {
      surface(tint, width > .1 ? 16 : 8, width > .1 ? 18 : 12, (t, u, s) => {
        const k = 1 - t
        const dx = k * (b[0] - a[0]) + t * (c[0] - b[0])
        const dy = k * (b[1] - a[1]) + t * (c[1] - b[1])
        const r = Math.pow(Math.sin(Math.PI * t), .42) * (1 + taper * (1 - 2 * t))
        const offset = width * r * u / Math.hypot(dx, dy)
        points.push(k*k*a[0] + 2*k*t*b[0] + t*t*c[0] + offset * dy,
          k*k*a[1] + 2*k*t*b[1] + t*t*c[1] - offset * dx,
          k*k*a[2] + 2*k*t*b[2] + t*t*c[2] + depth * r * s)
      })
    }
    build(oval, arc)
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(points, 3))
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    geometry.setIndex(indices)
    geometry.computeVertexNormals()
    const mesh = new T.Mesh(geometry, material)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
}
