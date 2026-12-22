// This module only receives display rows. No room code, session, invitation or hands.
export async function makePoster({rows,title,progress,spring}) {
  const logo = new Image()
  logo.src = '/art/logo.webp'
  await logo.decode().catch(() => {}) // The wordmark still works if the logo is unavailable.
  const width = 960, top = 325, step = 130, height = top+rows.length*step+150
  const scale = Math.min(1,4096/height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width*scale)
  canvas.height = Math.round(height*scale)
  const c = canvas.getContext('2d')
  c.scale(scale,scale)
  c.textBaseline = 'middle'
  const ink = spring ? '#86200f' : '#06493d'
  const dark = spring ? '#53100c' : '#032b29'
  const gold = '#f6d694'
  const serif = 'KaiTi,"Songti SC",SimSun,serif'
  function text(value,x,y,size,color,maxWidth,align='center',family='system-ui,sans-serif') {
    c.fillStyle = color
    c.textAlign = align
    c.font = 'bold '+size+'px '+family
    c.fillText(value,x,y,maxWidth)
  }
  function plate(x,y,w,h,r,fill,border) {
    c.beginPath()
    c.roundRect(x,y,w,h,r)
    if (fill) { c.fillStyle = fill; c.fill() }
    if (border) { c.strokeStyle = border; c.lineWidth = 2; c.stroke() }
  }
  const lacquer = c.createLinearGradient(0,0,width,height)
  lacquer.addColorStop(0,dark)
  lacquer.addColorStop(.42,spring?'#b72a14':'#0a6a51')
  lacquer.addColorStop(1,dark)
  c.fillStyle = lacquer
  c.fillRect(0,0,width,height)
  c.strokeStyle = '#ffe19326'
  c.lineWidth = 2
  for (const x of [0,width]) {
    for (let r=35; r<342; r+=23) {
      c.beginPath()
      c.arc(x,0,r,0,Math.PI*2)
      c.stroke()
    }
  }
  for (const inset of [17,26]) plate(inset,inset,width-2*inset,height-2*inset,29,null,gold)
  if (logo.naturalWidth) c.drawImage(logo,72,61,160,160)
  text(title,480,120,85,'#ffe5a3',450,'center',serif)
  text(progress,480,202,31,'#fff5d7',490)
  plate(756,91,121,92,13,'#a92212',gold)
  text('川 湘',816,117,33,'#ffeab1',100,'center',serif)
  text('麻 将',816,160,33,'#ffeab1',100,'center',serif)

  const paper = c.createLinearGradient(65,250,width-65,height-110)
  paper.addColorStop(0,'#fff9e8')
  paper.addColorStop(1,'#ffebc5')
  plate(55,250,850,rows.length*step+84,23,paper,gold)
  const columns = [117,177,527,608,689,817]
  const headings = ['排名','牌友','胡牌','自摸','杠牌','总分']
  headings.forEach((label,i) => text(label,columns[i],293,27,'#885a24',75,i===1?'left':'center'))
  rows.forEach((p,i) => {
    const y = top+i*step, line = y+step/2
    if (p.rank === 1) c.fillStyle = '#ffe2a2'
    else c.fillStyle = i%2 ? '#ffffff44' : '#fff7e033'
    c.fillRect(56,y,848,step)
    c.fillStyle = '#d5ad69'
    c.fillRect(76,y,808,1)
    if (p.rank<=3) plate(87,line-30,60,60,30,['','#f5bd48','#d5e1e4','#ecb486'][p.rank],'#c69752')
    text(p.rank,117,line,36,'#76471b',54)
    const name = p.name + (p.status ? '（'+p.status+'）' : '')
    text(name,177,p.awards.length ? line-23 : line,33,'#332c24',304,'left')
    let x = 177
    for (const label of p.awards) {
      const w = 21+label.length*22
      plate(x,line+7,w,37,9,'#ffe6a1','#ca8e37')
      text(label,x+w/2,line+26,22,'#8c430d',w-12)
      x += w+9
    }
    const stats = [p.hu,p.zimo,p.gang]
    stats.forEach((value,j) => text(value,columns[2+j],line,34,'#4e402b',73))
    text(p.total>0?'+'+p.total:p.total,817,line,46,p.total>0?'#065e43':p.total<0?'#b93014':'#6a5234',148)
  })
  text('川湘麻将  ·  胡牌次数含自摸',480,height-72,26,gold,780)
  return new Promise((resolve,reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob)
    else reject(new Error('无法生成战报'))
  },'image/png'))
}
