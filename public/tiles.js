// One drawing for each face, shared by the handheld tiles and the WebGL table.
const classic={faces:new Map(),urls:[]}
let spring
// Registered only by the optional tile module, never fetched on the classic path.
export function registerSpringTiles(art) {
  spring={...art,faces:new Map(),urls:[]}
}
export function tileSkin() {
  return document.body.dataset.skin==='spring' ? spring : undefined
}
export const suit = t => Math.floor(t/9)
export const tileName = t => t===27?'红中':'一二三四五六七八九'[t%9]+'万筒条'[suit(t)]
const inks={red:'#bb2821', blue:'#14335b', green:'#00734c'}
const grids = [
  [],[[0,0]],[[0,-1],[0,1]],[[-1,-1],[0,0],[1,1]],
  [[-1,-1],[1,-1],[-1,1],[1,1]],
  [[-1,-1],[1,-1],[0,0],[-1,1],[1,1]],
  [[-1,-1],[1,-1],[-1,0],[1,0],[-1,1],[1,1]],
  [[-1,-1],[0,-.65],[1,-.3],[-1,.35],[1,.35],[-1,1],[1,1]],
  [-1,-.33,.33,1].flatMap(y=>[[-1,y],[1,y]]),
  [-1,0,1].flatMap(y=>[[-1,y],[0,y],[1,y]])
]
function classicCoin(ctx,x,y,r,color) {
  for(const [scale,ink] of [[1,color],[.74,'#fff6dd'],[.65,color],[.36,'#ffefcc'],[.24,color]]) {
    ctx.beginPath()
    ctx.arc(x,y,r*scale,0,Math.PI*2)
    ctx.fillStyle=ink
    ctx.fill()
  }
}
function classicStalk(ctx,x,y,h,ink,tilt=0) {
  ctx.save()
  ctx.translate(x,y)
  ctx.rotate(tilt)
  ctx.scale(h/48,h/48)
  ctx.fillStyle=ink
  ctx.fillRect(-7,-21,14,42)
  ctx.fillStyle='#ffffff7d'
  ctx.fillRect(-3,-21,3,42)
  for(const yy of [-21,0,21]) {
    ctx.fillStyle=ink
    ctx.beginPath()
    ctx.roundRect(-10,yy-4,20,8,4)
    ctx.fill()
    ctx.fillStyle='#ffffff65'
    ctx.fillRect(-5,yy-3,9,2)
  }
  ctx.restore()
}
function sparrow(c,coin,{red,green,blue}) {
  // A little green peacock for one bamboo.
  c.lineWidth=6
  c.lineCap='round'
  for(let i=-3;i<=3;i++){
    const a=i*.41
    const x=Math.sin(a)*65,y=-Math.cos(a)*72-6
    c.strokeStyle=green
    c.beginPath(); c.moveTo(0,32);c.lineTo(x,y);c.stroke()
    coin(c,x,y,12,i%2?green:blue)
  }
  c.fillStyle=blue
  c.beginPath()
  c.moveTo(32,8);c.bezierCurveTo(7,6,2,22,-16,28);c.lineTo(-52,81)
  c.bezierCurveTo(-11,68,34,66,25,23);c.closePath();c.fill()
  coin(c,23,9,13,red)
  c.fillStyle=red;c.beginPath();c.moveTo(35,6);c.lineTo(53,12);c.lineTo(34,16);c.fill()
  c.strokeStyle='#fff2d5';c.beginPath();c.moveTo(-24,57);c.lineTo(4,35);c.stroke()
}
export function face(t) {
  const art=tileSkin()
  const {faces:cache,coin=classicCoin,stalk=classicStalk,palette=inks}=art||classic
  const {red,green,blue}=palette
  if(cache.has(t)) return cache.get(t)
  const canvas=document.createElement('canvas')
  canvas.width=168;canvas.height=218
  const c=canvas.getContext('2d')
  c.translate(84,109)
  const n=t%9+1
  if(art && (t===27 || suit(t)===0)) art.characters(c,t)
  else if(t===27) {
    c.textAlign='center'
    c.textBaseline='middle'
    c.fillStyle=red
    c.font='bold 161px KaiTi,STKaiti,serif'
    c.fillText('中',0,13)
  } else if(suit(t)===0) {
    c.textAlign='center'
    c.textBaseline='middle'
    c.fillStyle='#162f39'
    c.font='bold 109px KaiTi,STKaiti,serif'
    c.fillText('一二三四五六七八九'[n-1],0,-47)
    c.fillStyle=red
    c.font='bold 101px KaiTi,STKaiti,serif'
    c.fillText('萬',0,55)
  } else if(suit(t)===1) {
    if(n===1) {
      coin(c,0,0,64,green)
      coin(c,0,0,34,red)
    } else {
      const colors=['','',[green,blue],[blue,red,green],[blue,green,green,blue],art?[green,blue,red,blue,green]:[green,green,red,green,green],
        [green,green,red,red,red,red],[red,red,red,green,green,green,green],Array(8).fill(blue),[green,green,green,red,red,red,blue,blue,blue]]
      const r=[0,0,40,32,31,29,29,22,22,22][n]
      grids[n].forEach(([x,y],i)=>coin(c,x*(n===9?49:36),y*(n===2?46:n===4?42:n===8?72:60),r,colors[n][i]))
    }
  } else if(n===1) sparrow(c,coin,palette)
  else {
    let layout=grids[n]
    if(n===3)layout=[[0,-1],[-1,1],[1,1]]
    if(n===7)layout=[[0,-1],[-1,0],[0,0],[1,0],[-1,1],[0,1],[1,1]]
    if(n===8)layout=[[-1,-1],[-.36,-1],[.36,-1],[1,-1],[-1,1],[-.36,1],[.36,1],[1,1]]
    const h=[0,0,79,72,74,59,52,51,65,52][n]
    layout.forEach(([x,y],i)=>stalk(c,x*(n===8?53:42),y*(n<5?43:n===8?40:61),h,
      (n===7&&i===0)||(n===5&&i===2)||(n===9&&x===0)?red:(n===6&&y===0||n===8&&Math.abs(x)<.5)?blue:green,
      n===8?Math.sign(x)*y*(Math.abs(x)<.5?-.2:.2):0))
  }
  cache.set(t,canvas)
  return canvas
}
export function picture(t) {
  const {urls}=tileSkin()||classic
  urls[t] ??= face(t).toDataURL()
  return urls[t]
}
