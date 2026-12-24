import { $, esc, dialog } from './ui.js'
import { totalFor } from './series/room.js'

const label = item => item.kind==='update' ? '版本更新' : '公告'
const key = item => JSON.stringify([item.id,item.edition])
const seen = new Set()
let db

// A readwrite transaction serializes competing tabs. Do the final eligibility
// check and showModal() inside it, before writing anything. No text or identity
// is persisted. If storage is denied, keep just this page's record.
async function claim(item, show) {
  const id = key(item)
  function display() {
    if (seen.has(id) || !show()) return false
    seen.add(id)
    return true
  }
  try {
    db ??= new Promise((resolve,reject)=>{
      const request = indexedDB.open('mahjong-notices',1)
      request.onupgradeneeded = () => request.result.createObjectStore('shown')
      request.onsuccess = () => resolve(request.result)
      request.onerror = request.onblocked = reject
    })
    const store = await db
    await new Promise((resolve,reject)=>{
      const tx = store.transaction('shown','readwrite')
      tx.oncomplete = resolve
      tx.onabort = reject
      const records = tx.objectStore('shown')
      const check = records.get(id)
      check.onsuccess = () => {
        if (check.result) seen.add(id)
        else if (display()) records.put(true,id)
      }
    })
  } catch { display() }
}

const beijing = new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
})

export function createSite(sync, modeChanged, entriesChanged) {
  const reader=$('#site-read'), toggle=$('#site-toggle'), list=$('#site-list')
  const banners=$('#site-banners'), roll=$('#site-roll'), prepare=$('#site-prepare')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let mode={phase:'open'}, screen, connected=false, offset=0, seq=-1, batch
  let items=[], rotation=[], at=0, reading, checking=false, busy=0, synced=false
  let next, expiry, recover, pending
  const now=()=>Date.now()+offset
  const active=item=>item.startAt<=now() && (item.endAt==null || now()<item.endAt)
  const expected=()=>!mode.expectedAt?'恢复时间待定':
    '预计恢复（北京时间）'+beijing.format(mode.expectedAt)+(mode.expectedAt<=now()?' · 维护仍在进行':'')
  const available=()=>connected && synced && !document.hidden && screen==='lobby' &&
    !busy && !document.querySelector('dialog[open],#invitations:not([hidden]),#notice.show')
  function read(item) {
    if (reader.open || !connected || screen!=='lobby' || (item && !active(item))) return false
    reading=item
    $('#site-read small').textContent=item?(mode.phase==='preparing'?'准备维护 · 暂停开局 / ':'')+label(item):'准备维护'
    $('#site-headline').textContent=item?item.title:'暂时不能开局或邀约'
    $('#site-read article').textContent=item?item.body:mode.message+'\n\n'+expected()
    reader.showModal()
    reader.scrollTop=$('#site-read article').scrollTop=0
    return reader.open
  }
  // Give the initial state, invitations, account panels and final results
  // precedence. Re-check the live snapshot even if another tab held the lock.
  function pump() {
    clearTimeout(pending)
    if (!available() || mode.phase!=='open' || checking) return
    const candidate=()=>items.find(i=>i.popup && active(i) && !seen.has(key(i)))
    if (!candidate()) return
    pending=setTimeout(async()=>{
      const item=candidate()
      if (!item || !available() || mode.phase!=='open') return
      checking=true
      try {
        await claim(item,()=>available() && mode.phase==='open' && candidate()===item && read(item))
      } finally {
        checking=false
        pump()
      }
    },120)
  }
  const watch=new MutationObserver(pump)
  watch.observe($('#invitations'),{attributes:true,attributeFilter:['hidden']})
  watch.observe($('#notice'),{attributes:true,attributeFilter:['class']})
  document.addEventListener('close',pump,true)
  reader.onclick=e=>{if (e.target.closest('button')) reader.close()}
  reader.addEventListener('close',()=>{
    if (reader.open) return
    reading=undefined
    $('#site-read article').textContent=$('#site-headline').textContent=''
  })
  function rotate(step=0) {
    clearTimeout(next)
    roll.hidden=!rotation.length
    if (roll.hidden) {
      $('#site-title span').textContent=''
      return
    }
    at=(at+step)%rotation.length
    const current=rotation[at]
    $('#site-title b').textContent=label(current)
    const title=$('#site-title span')
    title.textContent=current.title
    if (step && !reduced.matches) title.animate([{opacity:0,transform:'translateY(70%)'},{}],240)
    $('#site-next').hidden=rotation.length===1
    $('#site-next small').textContent=(at+1)+' / '+rotation.length
    if (rotation.length>1 && !document.hidden && !reduced.matches &&
        !roll.matches(':focus-within,:hover') && !reader.open) next=setTimeout(()=>rotate(1),5500)
  }
  $('#site-title').onclick=()=>read(rotation[at])
  $('#site-next').onclick=()=>rotate(1)
  prepare.onclick=()=>read()
  roll.addEventListener('focusout',()=>setTimeout(()=>rotate(),0))
  roll.addEventListener('pointerleave',()=>rotate())
  reader.addEventListener('close',()=>rotate())
  reduced.addEventListener('change',()=>rotate())
  function expand(value) {
    toggle.setAttribute('aria-expanded',String(value))
    list.hidden=!value
  }
  toggle.onclick=()=>expand(list.hidden)
  $('#site-table').onkeydown=e=>{
    if (e.key==='Escape') {expand(false);toggle.focus({preventScroll:true})}
  }
  function refresh() {
    clearTimeout(expiry)
    items=items.filter(active)
    const preparing=mode.phase==='preparing'
    const closed=mode.phase==='maintenance'
    const lobby=screen==='lobby' && !closed
    const table=screen==='game' && !closed
    if (reader.open && (!lobby || (reading?!items.some(i=>key(i)===key(reading)):!preparing))) reader.close()
    // Do not uncover the game between the reopen broadcast and the first
    // authenticated state. The replacement socket may itself need to retry.
    const returning=!closed && document.body.dataset.screen==='maintenance'
    $('#maintenance').hidden=!closed && !returning
    $('#maintenance h2').textContent=returning?'正在进入大厅':'游戏维护中'
    $('#maintenance strong').hidden=returning
    if (closed) {
      $('#maintenance p').textContent=mode.message
      $('#maintenance strong').textContent=expected()
    } else if (returning) {
      $('#maintenance p').textContent='服务已恢复，正在重新连接。'
    }
    prepare.hidden=!preparing
    if (preparing) {
      $('#site-prepare span').textContent=mode.message
      $('#site-prepare small').textContent=expected()
      if (reader.open && !reading) $('#site-read article').textContent=mode.message+'\n\n'+expected()
    }
    rotation=lobby?items.filter(i=>i.lobby):[]
    at=0
    rotate()
    banners.hidden=!lobby || (!preparing && !rotation.length)
    const inGame=table?items.filter(i=>i.table):[]
    $('#site-table').hidden=!table || (!preparing && !inGame.length)
    if ($('#site-table').hidden) expand(false)
    toggle.textContent=preparing?'准备维护 · 本局后散桌':'公告 '+inGame.length
    list.innerHTML=(table && preparing?'<strong>本局正常结算，结束后散桌</strong><p>'+
      esc(mode.message)+'\n'+esc(expected())+'</p>':'')+
      inGame.map(i=>'<strong>'+label(i)+' · '+esc(i.title)+'</strong><p>'+esc(i.body)+'</p>').join('')
    const times=items.map(i=>i.endAt).filter(t=>t!=null)
    if (mode.expectedAt>now()) times.push(mode.expectedAt)
    if (times.length) expiry=setTimeout(refresh,Math.min(2147483647,Math.max(1,Math.min(...times)-now())))
    pump()
  }

  function resync() {
    if (!connected) return
    synced=false
    sync()
    clearTimeout(recover)
    recover=setTimeout(resync,5000)
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && seq>=0) resync()
    refresh()
  })
  function receive(site,first=false) {
    if (!connected || !site || site.seq<seq || (site.seq===seq && !batch)) return
    const {parts=1,part=0}=site
    if (site.seq>seq) {
      seq=site.seq
      offset=site.now-Date.now()
      const before=mode.phase
      mode=site.mode
      synced=false
      clearTimeout(recover)
      batch={parts,chunks:new Map()}
      if (before!==mode.phase) {
        document.body.dataset.service=mode.phase
        if (mode.phase!=='open' && reader.open) reader.close()
        modeChanged(mode.phase,before)
      }
      // The access switches have their own lifetime. Apply them with the
      // first received part, even on a same-phase announcement refresh.
      if (site.entries && mode.phase!=='maintenance') entriesChanged(site.entries,first)
    }
    if (batch.parts!==parts || part<0 || part>=parts) return
    batch.chunks.set(part,site.announcements)
    if (mode.phase==='maintenance' || batch.chunks.size===parts) {
      // The server supplies newest first, with a stable ID tie-break.
      items=mode.phase==='maintenance'?[]:Array.from({length:parts},(_,i)=>batch.chunks.get(i)).flat()
      synced=true
      batch=undefined
      clearTimeout(recover)
    } else {
      clearTimeout(recover)
      recover=setTimeout(resync,2500)
    }
    if (part===0 || synced) refresh()
  }
  return {
    receive,
    get phase(){return mode.phase},
    welcome(site) {
      connected=true
      $('#maintenance').removeAttribute('data-offline')
      $('#maintenance small').textContent='已连接 · 恢复后自动进入大厅'
      receive(site,true)
    },
    disconnect() {
      clearTimeout(recover)
      connected=synced=false
      seq=-1
      screen=batch=undefined
      items=[]
      refresh()
      $('#maintenance').setAttribute('data-offline','')
      $('#maintenance small').textContent='连接已断开，正在重连…'
    },
    screen(value) {
      if (screen===value) return
      screen=value
      expand(false)
      refresh()
    },
    async defer(open) {
      busy++
      try {await open()} finally {busy--;pump()}
    },
  }
}

// The server releases the table immediately. Show a local, read-only receipt
// after the lobby state arrives, without keeping a seat or live voice session.
export function showFinalScore({round,players,seat,game,series}) {
  const rows=players.map((p,i)=>{
    const score=game.players[i].score
    return '<tr><th scope="row">'+esc(p.name)+(seat===i?'（我）':'')+'</th><td>'+
      (score>0?'+':'')+score+'</td>'+(series?'<td>'+totalFor(series,p.memberId)+'</td>':'')+'</tr>'
  }).join('')
  dialog('第 '+round+' 局结算','<p>准备维护，牌桌已结束'+
    (series?' · 本组已打 '+series.index+' / '+series.length+' 局':'')+'</p>'+
    '<table id="site-score"><thead><tr><th>牌友</th><th>本局</th>'+(series?'<th>累计</th>':'')+
    '</tr></thead><tbody>'+rows+'</tbody></table><button type="button" class="jade" data-do="close">返回大厅</button>')
}
