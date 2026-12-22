// The lacquer and relief are drawn once, then shared by the 3D and 2D tables.
import { face, registerSpringTiles } from '../tiles.js'

function gradient(c,x0,y0,x1,y1,...colors) {
  const fill=c.createLinearGradient(x0,y0,x1,y1)
  colors.forEach((color,i)=>fill.addColorStop(i/(colors.length-1),color))
  return fill
}

function glyph(c,text,x,y,width,height,ink) {
  // Fit the actual ink rather than the font's em box across desktop and mobile.
  c.save()
  c.font='bold 120px KaiTi,STKaiti,"Kaiti SC","Noto Serif CJK SC",serif'
  const m=c.measureText(text)
  c.translate(x,y)
  c.scale(width/(m.actualBoundingBoxLeft+m.actualBoundingBoxRight),
    height/(m.actualBoundingBoxAscent+m.actualBoundingBoxDescent))
  const left=(m.actualBoundingBoxLeft-m.actualBoundingBoxRight)/2
  const top=(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2
  c.fillStyle='#fff5d2'
  c.fillText(text,left,top+2)
  c.fillStyle='#441100'
  c.fillText(text,left,top-1)
  c.fillStyle=ink
  c.fillText(text,left,top)
  c.restore()
}

function characters(c,t) {
  const red=gradient(c,0,-52,0,50,'#560600','#c91c0a','#880200','#b71a00')
  if(t===27)return glyph(c,'中',0,0,124,173,red)
  const navy=gradient(c,0,-45,0,45,'#031328','#203e5d','#091831','#2c4965')
  glyph(c,'一二三四五六七八九'[t],0,-54,100,[22,48,63,60,65,71,65,58,73][t],navy)
  glyph(c,'萬',0,39,86,94,red)
}

function coin(c,x,y,r,color) {
  c.save()
  c.translate(x,y)
  c.scale(r,r)
  const enamel=gradient(c,-.6,-1,.55,1,'#120903',color,color,color,color,'#080702')
  for(const [size,ink] of [[1,enamel],[.72,'#ffedd0'],[.63,enamel],[.33,'#f7dfbe'],[.25,enamel]]) {
    c.beginPath()
    c.arc(0,0,size,0,Math.PI*2)
    c.fillStyle=ink
    c.fill()
    c.lineWidth=.04
    c.strokeStyle='#fff3dc99'
    c.beginPath()
    c.arc(0,0,size-.05,.2,1.88)
    c.stroke()
  }
  c.restore()
}

function stalk(c,x,y,h,color,tilt=0) {
  c.save()
  c.translate(x,y)
  c.rotate(tilt)
  c.scale(h/48,h/48)
  const enamel=gradient(c,-9,0,9,0,'#090803',color,color,'#132204',color,'#080803')
  c.fillStyle=enamel
  c.beginPath()
  c.roundRect(-6,-22,12,44,2)
  c.fill()
  for(const yy of [-20,0,20]){
    c.fillStyle=enamel
    c.beginPath()
    c.roundRect(-8,yy-4,16,8,4)
    c.fill()
    c.fillStyle='#fff2bb92'
    c.fillRect(-5,yy-3,6,1.4)
  }
  c.restore()
}

let lacquer
function back() {
  if(lacquer)return lacquer
  lacquer=document.createElement('canvas')
  lacquer.width=336
  lacquer.height=436
  const c=lacquer.getContext('2d')
  c.scale(2,2)
  c.translate(84,109)
  c.fillStyle=gradient(c,-52,-100,50,110,'#c64d1a','#940300','#640000','#990300','#430000')
  c.fillRect(-84,-109,168,218)
  c.lineJoin='round'
  c.lineCap='round'
  const gold=gradient(c,-48,-90,38,90,'#ffefab','#f39927','#fff3b2','#ffd15b','#e89019','#ffe39b')
  function inlay(path,width) {
    c.save()
    c.translate(0,2)
    c.strokeStyle='#621000'
    c.lineWidth=width+2
    c.stroke(path)
    c.translate(0,-2)
    c.lineWidth=width
    c.strokeStyle=gold
    c.stroke(path)
    c.restore()
  }
  const frame=new Path2D()
  frame.roundRect(-73,-98,146,196,14)
  inlay(frame,2.5)
  const key=new Path2D('M-67 -39 V-65 H-43 V-91 H-20 M-65 -72 V-86 H-51 V-75 H-58 V-79')
  const cloud=new Path2D('M-45 -72 Q-35 -84 -23 -78 C-9 -71 -2 -87 -11 -87 Q0 -97 11 -87 C2 -87 9 -71 23 -78 Q35 -84 45 -72')
  for(const y of [1,-1]) {
    c.save()
    c.scale(1,y)
    inlay(cloud,3)
    inlay(key,2.4)
    c.scale(-1,1)
    inlay(key,2.4)
    c.restore()
  }
  const ring=new Path2D()
  ring.arc(0,0,63,0,Math.PI*2)
  inlay(ring,5)
  glyph(c,'福',0,0,96,96,gold)
  return lacquer
}

function backUV(geometry) {
  // Project the design across the bevel, never repeat 福 on each narrow edge.
  const {position,uv}=geometry.attributes
  const {width,height}=geometry.parameters
  for(let i=0;i<position.count;i++)
    uv.setXY(i,.5-position.getX(i)/width,.5+position.getY(i)/height)
}

function metrics(width,k,discards) {
  const side=k%2
  if(width<32)return {gap:side?2.9:k===0?2.8:2.28,offset:0,wallLimit:side?undefined:4.22}
  const across=Math.min(14.4,width*.245)
  const wallEdge=side?Math.min(9.36,across-1.85):k===0?5.29:discards?4.62:4.4
  return {
    edge:side?across:k===0?6.6:7.08,
    handScale:side?.945:1.24,
    wallEdge,wallScale:side?.82:.92,wallLimit:wallEdge-.72,
    gap:side?3.55:k===0?2.96:2.4,rows:1,columns:side?6:8,offset:0
  }
}

function drawFlat(c,pieces,width,span,match,matchColor) {
  // Same 22° field of view and tilt as the Three.js camera. Affine projection
  // per tile keeps the fallback free of the cost of a software 3D renderer.
  const height=span*(width/span<1.45?1:.91)
  c.imageSmoothingQuality='high'
  const distance=height/(2*Math.tan(11*Math.PI/180))
  const project=(x,y,z)=>{
    const scale=span/height*distance/(distance-.866*y-.5*z)
    return [x*scale,(z*.866-y*.5)*scale]
  }
  for(const {x,z,angle,tile,size,active,layer=0,kind} of pieces.sort((a,b)=>a.z-b.z)) {
    const hidden=tile<0
    const sin=Math.sin(angle),cos=Math.cos(angle)
    const step=hidden?-size:size
    const p=project(x,layer*.68*size,z)
    const dx=project(x+cos*step,layer*.68*size,z-sin*step)
    const dy=project(x+sin*step,layer*.68*size,z+cos*step)
    c.save()
    c.translate(...p)
    function plate(y,fill,texture) {
      c.save()
      c.translate(0,-size*y)
      c.transform(dx[0]-p[0],dx[1]-p[1],dy[0]-p[0],dy[1]-p[1],0,0)
      c.fillStyle=fill
      c.beginPath()
      c.roundRect(-.49,-.64,.98,1.28,.09)
      c.fill()
      if(texture){
        c.clip()
        c.drawImage(texture,-.49,-.64,.98,1.28)
      }
      c.restore()
    }
    const lift=kind==='stand'?.42:.35
    if(!layer)plate(-.06,'#19000081')
    plate(0,hidden?'#e2bb88':'#8c0600')
    plate(lift*.53,'#ffbd51')
    const same=tile===match
    plate(lift*.66,hidden?'#610500':same&&active?'#ffc749':'#c0996d')
    plate(lift,hidden?'#890600':same?matchColor:active?'#ffc749':'#fff1d8',hidden?back():face(tile))
    c.restore()
  }
}

const palette={red:'#bf0d04',green:'#166725',blue:'#152f53'}
registerSpringTiles({back,backUV,metrics,drawFlat,characters,coin,stalk,palette})
