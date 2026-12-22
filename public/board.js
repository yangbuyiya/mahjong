import {face} from './tiles.js'

// Table coordinates are in tile widths, with +z towards the local player.
function layout(s, w, h) {
  const span = Math.max(16,19*h/w)
  const width = span*w/h
  const across = Math.min(width*.391, 13)
  const deep = span/2-.78
  const pieces=[]
  for(let k=0;k<4;k++){
    const seat=(s.seat+k)%4
    const p=s.game.players[seat]
    const side=k%2
    const angle=k*Math.PI/2
    const put=(x,z,kind,tile,size,active=false) => pieces.push({
      x:x*Math.cos(angle)+z*Math.sin(angle), z:z*Math.cos(angle)-x*Math.sin(angle), angle,kind,tile,size,active
    })
    const edge=side?across:k===0?deep-1:deep
    const handScale=side?.87:1.07
    // Keep the live wall in four double rows. The last stack can be half full.
    const stacks=s.variant==='hongzhong'?8:7
    const wall=Math.min(stacks*2,Math.max(0,s.game.remaining-(3-k)*stacks*2))
    for(let j=0;j<wall;j++){
      put((Math.floor(j/2)-(stacks-1)/2)*.82, side?Math.min(8.2,across-1.85):k===0?5.43:5.13,'wall',-1,.81)
      pieces.at(-1).layer=j%2
    }
    const meldCount=p.melds.reduce((n,m)=>n+(['peng','chi'].includes(m.type)?3:4),0)
    const length=(p.count*handScale+meldCount*.75+p.melds.length*.18)
    let pos=k===0?-meldCount*.39:-length/2
    for(const meld of p.melds) {
      for(let i=0;i<(['peng','chi'].includes(meld.type)?3:4);i++){
        put(pos+.37,edge,'up',meld.tile+(meld.type==='chi'?i:0),.735)
        pos+=.75
      }
      pos+=.18
    }
    if(k!==0) for(let i=0;i<p.count;i++){
      put(pos+(i+.5)*handScale,edge,p.won?'down':'stand',-1,handScale*.983)
    }
    const last=s.game.last
    const limit=wall ? (side?Math.min(7.5,across-2.52):4.5) : edge-.82
    const scale=Math.min(.84, (limit-2.03)/(Math.max(2,Math.ceil(p.discards.length/6))*1.35))
    p.discards.forEach((t,i)=>{
      const selected=seat===last?.seat && i===p.discards.length-1 && last.tile===t
      put(((i%6)-2.5)*scale-.62,2.03+(.5+Math.floor(i/6))*scale*1.33,'up',t,scale*.968,selected)
    })
  }
  return {span,width,pieces}
}

function flat(canvas,hunan){
  const c=canvas.getContext('2d')
  return {
    draw({pieces,width,span},w,h){
      canvas.width=w*2;canvas.height=h*2
      c.translate(w,h);c.scale(w*2/width,h*2/span)
      for(const {x,z,angle,tile,size,active,layer} of pieces) {
        c.save()
        c.translate(x,z-(layer?.16:0));c.rotate(angle);c.scale(size,size)
        for(const [offset,color] of [[.21,'#1a332c88'],[.14,'#c5ab7e'],[0,tile<0?(hunan?'#a565b3':'#129174'):active?'#ffd789':'#fff9ea']]){
          c.fillStyle=color;c.beginPath();c.roundRect(-.48,-.64+offset,.96,1.28,.09);c.fill()
        }
        if(tile>=0)c.drawImage(face(tile),-.48,-.64,.96,1.28)
        c.restore()
      }
    },
    dispose(){}
  }
}

function webgl(canvas,hunan,T,RoundedBoxGeometry) {
  const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true})
  renderer.setPixelRatio(Math.min(2,window.devicePixelRatio||1))
  const scene=new T.Scene()
  const camera=new T.PerspectiveCamera(22,1,.1,300)
  const light=new T.DirectionalLight(0xfff4dd,2.1)
  light.position.set(-7,14,6)
  scene.add(new T.HemisphereLight(0xfffaff,0xc6dedd,1.92),light)
  const group=new T.Group()
  scene.add(group)
  const cream=new T.MeshStandardMaterial({color:0xfff2d6,roughness:.38})
  const backCanvas=document.createElement('canvas')
  backCanvas.width=128;backCanvas.height=168
  const brush=backCanvas.getContext('2d')
  const enamel=brush.createLinearGradient(0,0,90,168)
  enamel.addColorStop(0,hunan?'#bb82cb':'#23c6a0')
  enamel.addColorStop(1,hunan?'#804191':'#048367')
  brush.fillStyle=enamel
  brush.fillRect(0,0,128,168)
  brush.strokeStyle='#fff5cc53'
  brush.lineWidth=3
  brush.beginPath();brush.roundRect(11,11,106,146,12);brush.stroke()
  brush.translate(64,84)
  for(let n=0;n<6;n++){
    brush.rotate(Math.PI/3)
    brush.beginPath();brush.ellipse(0,18,9,18,0,0,Math.PI*2);brush.stroke()
  }
  const backTexture=new T.CanvasTexture(backCanvas)
  backTexture.colorSpace=T.SRGBColorSpace
  const jade=new T.MeshStandardMaterial({map:backTexture,roughness:.29})
  const highlight=new T.MeshStandardMaterial({color:0xffc74a})
  const front=new RoundedBoxGeometry(.99,1.29,.49,2,.09)
  const back=new RoundedBoxGeometry(.987,1.287,.235,2,.08)
  const plane=new T.PlaneGeometry(.94,1.218)
  const shadowPlane=new T.PlaneGeometry(1.48,1.81)
  const shadowCanvas=document.createElement('canvas')
  shadowCanvas.width=128;shadowCanvas.height=128
  const ctx=shadowCanvas.getContext('2d')
  ctx.filter='blur(7px)';ctx.fillStyle='#001c19da';ctx.fillRect(19,16,90,96)
  const shadow=new T.MeshBasicMaterial({map:new T.CanvasTexture(shadowCanvas),transparent:true,depthWrite:false})
  const patterns=new Map()
  function pattern(t) {
    if(!patterns.has(t)) {
      const map=new T.CanvasTexture(face(t))
      map.colorSpace=T.SRGBColorSpace
      map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy())
      patterns.set(t,new T.MeshBasicMaterial({map,transparent:true,alphaTest:.08}))
    }
    return patterns.get(t)
  }
  function makePiece({x,z,angle,size,tile,kind,active,layer=0}) {
    const stand=kind==='stand', down=kind==='down'||kind==='wall'
    const piece=new T.Group()
    const box=new T.Group()
    const body=new T.Mesh(front,active?highlight:cream)
    body.position.z=.09
    const base=new T.Mesh(back,jade)
    base.position.z=-.225
    box.add(body,base)
    if(tile>=0){
      const mark=new T.Mesh(plane,pattern(tile))
      mark.position.z=.338
      box.add(mark)
    }
    box.rotation.x=stand?.81:down?Math.PI/2:-Math.PI/2
    box.position.y=stand?.7:.35+layer*.68
    piece.add(box)
    if(!layer){
      const sh=new T.Mesh(shadowPlane,shadow)
      sh.rotation.x=-Math.PI/2
      sh.position.set(.07,0,.08)
      if(stand)sh.scale.y=.87
      piece.add(sh)
    }
    piece.position.set(x,0,z)
    piece.rotation.y=angle
    piece.scale.setScalar(size)
    group.add(piece)
    return box
  }
  let timer,prev,sizeKey
  return {
    draw({pieces,width,span},w,h) {
      cancelAnimationFrame(timer)
      if(sizeKey!==w+','+h){
        renderer.setSize(w,h,false)
        sizeKey=w+','+h
        camera.aspect=w/h
        const distance=span*(camera.aspect<1.45?1:.91)/(2*Math.tan(camera.fov*Math.PI/360))
        camera.position.set(0,distance*.866,distance*.5)
        camera.lookAt(0,0,0)
        camera.updateProjectionMatrix()
      }
      group.clear()
      let anim,key
      for(const piece of pieces){
        const mesh=makePiece(piece)
        if(piece.active) {
          key=[piece.x,piece.z,piece.tile].join(',')
          if(key!==prev && !matchMedia('(prefers-reduced-motion: reduce)').matches) anim=mesh
        }
      }
      prev=key
      const start=performance.now()
      function frame(){
        if(anim){
          const t=Math.min(1,(performance.now()-start)/205)
          anim.position.y=.35+(1-t)**2*2.4
          anim.rotation.x=-Math.PI/2-(1-t)*.6
          if(t<1)timer=requestAnimationFrame(frame)
        }
        renderer.render(scene,camera)
      }
      frame()
    },
    dispose(){
      cancelAnimationFrame(timer)
      for(const obj of [cream,jade,highlight,front,back,plane,shadow,shadowPlane,...patterns.values()]){
        obj.map?.dispose();obj.dispose()
      }
      renderer.dispose()
      renderer.forceContextLoss()
    }
  }
}

export function createBoard(root,hunan) {
  let renderer,current,disposed=false
  let drawnId,drawnWidth,drawnHeight
  function mount(){
    const canvas=document.createElement('canvas')
    root.replaceChildren(canvas)
    return canvas
  }
  const resize=()=>{
    if(!current||!renderer||disposed||document.hidden)return
    const w=root.clientWidth, h=root.clientHeight
    if(!w||!h||(drawnId===current.id&&drawnWidth===w&&drawnHeight===h))return
    renderer.draw(layout(current,w,h),w,h)
    drawnId=current.id
    drawnWidth=w
    drawnHeight=h
  }
  const observer=new ResizeObserver(resize)
  observer.observe(root)
  document.addEventListener('visibilitychange',resize)
  const start=async()=>{
    try {
      const [T,{RoundedBoxGeometry}]=await Promise.all([
        import('three'), import('/vendor/RoundedBoxGeometry.js')
      ])
      // The board root may already belong to a new round when imports settle.
      if(disposed)return
      renderer=webgl(mount(),hunan,T,RoundedBoxGeometry)
      root.dataset.renderer='webgl'
    } catch(error) {
      if(disposed)return
      console.warn('已切换至兼容牌桌',error)
      renderer=flat(mount(),hunan)
      root.dataset.renderer='canvas'
    }
    resize()
  }
  start()
  return {
    show(s){current=s;resize()},
    destroy(){
      disposed=true
      observer.disconnect()
      document.removeEventListener('visibilitychange',resize)
      renderer?.dispose()
      root.replaceChildren()
      delete root.dataset.renderer
    }
  }
}
