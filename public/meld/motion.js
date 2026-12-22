// Reuse only the freshly exposed group. The table may rebuild these meshes on resize.
export function settleTiles({meldMeshes, meld, start}) {
  let tiles = []
  function reset() {
    for (const {box,x,y,tilt} of tiles) {
      box.position.x = x
      box.position.y = y
      box.rotation.x = tilt
    }
  }
  return {
    resize() {
      reset()
      const group = meldMeshes.get(meld) || []
      const moving = meld.type==='buGang' ? group.slice(-1) : group
      tiles = moving.map(box=>({box,x:box.position.x,y:box.position.y,tilt:box.rotation.x}))
    },
    update() {
      const elapsed = performance.now() - start
      const chi = meld.type==='chi'
      const peng = meld.type==='peng'
      const duration = chi ? 190 : peng ? 165 : 215
      let active = false
      tiles.forEach(({box,x,y,tilt},i)=>{
        const delay = chi ? i*44 : 0
        const t = Math.min(1,Math.max(0,(elapsed-delay)/duration))
        const rest = (1-t)**3
        const lift = Math.max(0,1-(t/.7)**2) + .095*Math.max(0,1-((t-.85)/.15)**2)
        box.position.x = x + (chi ? .86 : peng ? (i-1)*.74 : 0)*rest
        box.position.y = y + (chi ? .36 : peng ? .54 : 1.2)*lift
        box.rotation.x = tilt - .46*rest
        if (t<1) active = true
      })
      return active
    },
    dispose:reset
  }
}
