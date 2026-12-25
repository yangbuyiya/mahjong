import { $, esc, icon, dialog, play, toast } from './ui.js'
import { suit, tileName, picture } from './tiles.js'
import { createBoard } from './board.js'
import { createWinDisplay } from './win/controller.js'
import { createMeldCue } from './meld/controller.js'
import { variants } from './themes.js'
import { remind } from './guidance/countdown.js'
import { showWaits } from './guidance/preview.js'
import { showStatement } from './guidance/statement.js'
import { agreement, seriesLog, totalFor } from './series/room.js'

const winds='东南西北', suits='万筒条'
const pts=n=>n>0?'+'+n:n
const modes={practice:'人机练习',match:'全球匹配',private:'好友房'}
let state, board, winDisplay, meldCue, chosen=[], deadline=0
// Every state packet rewrites these regions as whole markup. Skipping an
// identical write avoids re-parsing the large hand markup, and keeps keyboard
// focus from falling back to <body> between packets.
function paint(id, html, locator) {
  const box = $('#'+id)
  const active = document.activeElement
  const at = locator && box.contains(active)
    ? [...box.querySelectorAll(locator(active))].indexOf(active) : -1
  if (box.__painted !== html) {
    box.innerHTML = html
    box.__painted = html
  }
  if (at >= 0) box.querySelectorAll(locator(active))[at]?.focus({preventScroll:true})
}
function seats(){
  const {game:g,seat,players}=state
  paint('seats', players.map((p,i)=>{
    const data=g.players[i]
    const turn=g.phase==='turn' && g.turn===i
    const badge=data.won?'已胡':data.ready?'已选':turn?'出牌':''
    const label=i===seat?'牌桌互动':'向'+esc(p.name)+'送道具'
    const host=i===state.hostSeat
    const computer=p.filler||state.mode==='practice'?'电脑':'代打'
    const role=p.recovering?'托管':!p.online?'离线':p.bot?computer:p.trustee?'托管':seat===i?'我':''
    const highlight=g.win?.winners.includes(i)
    return `<button type="button" class="seat pos${(i-seat+4)%4} ${turn?'turn':''} ${highlight?'win-seat':''}" data-do="interact" data-seat="${i}" title="${label}" aria-label="${winds[i]}家 ${host?'房主':p.bot?computer:''}${esc(p.name)}，${label}">
      <span class="wind">${winds[i]}${i===0?'<em>庄</em>':''}</span>
      <span class="person"><strong class="${host?'host-name':''}">${esc(p.name)}</strong>
      <span>${role?`<bdi class="player-role${role==='托管'?' auto-label':''}">${role}</bdi> `:''}<b>${pts(data.score)}</b> 分
      ${data.lack!==null?'<i>缺'+suits[data.lack]+'</i>':''}</span></span>
      ${i===seat?'<span class="chat-icon">'+icon('chat')+'互动</span>':''}${badge?'<small>'+badge+'</small>':''}
    </button>`
  }).join(''), el=>`.seat[data-seat="${el.dataset.seat}"]`)
}

function drawHand(){
  const {hand,drawn,options:o}=state.game
  const index=o?.discard && chosen.length===1 ? chosen[0] : null
  const match=index===null ? null : hand[index]
  board.setMatch(match)
  showWaits(state,index)
  paint('hand', hand.map((t,i)=>{
    const selected=chosen.includes(i)
    const disabled=!o?.exchange && !o?.discard?.includes(t)
    const dim=o?.discard && disabled
    return `<button data-do="tile" class="tile ${selected?'up':t===match?'same':''} ${dim?'dim':''} ${drawn!==null&&i===hand.length-1?'drawn':''}"
      aria-label="${tileName(t)}" aria-pressed="${selected}" data-index="${i}" data-tile="${t}" ${disabled?'disabled':''}>
      <img src="${picture(t)}" draggable="false" alt=""></button>`
  }).join(''), el=>`.tile[data-index="${el.dataset.index}"]`)
}
function button(doWhat,label,style='',extra='') {
  return `<button data-do="${doWhat}" class="act ${style}" ${extra}>${label}</button>`
}
function controls(){
  const {game:g,seat}=state
  const me=g.players[seat],o=g.options
  const counts=[0,1,2].map(s=>g.hand.filter(t=>suit(t)===s).length)
  let text='',buttons=''
  if(state.players[seat].trustee){
    text='电脑托管中'
    buttons+=button('takeover','自己打','gold')
  } else if(o?.exchange){
    text='选同花色的三张牌'
    buttons+=button('hint','推荐')
    buttons+=button('exchange',`换三张 · ${chosen.length}/3`,'gold',chosen.length!==3?'disabled':'')
  } else if(o?.lack){
    text='请选择缺门'
    buttons=counts.map((n,i)=>button('lack',`缺${suits[i]} <small>${n} 张</small>`,n===Math.min(...counts)?'gold':'',`data-suit="${i}"`)).join('')
  } else if(o) {
    if(o.discard){
      const missing=counts[me.lack]>0
      text=chosen.length?'再点所选手牌确认':missing?'请先打缺门 · '+suits[me.lack]:'请选择手牌'
      if(chosen.length) buttons+=button('discard','出牌','gold')
    } else text=winds[g.last.seat]+'家 · '+tileName(g.last.tile)
    if(o.pass)buttons+=button('pass','过')
    if(o.chi)buttons+=button('chi','吃','gold')
    if(o.peng)buttons+=button('peng','碰','gold')
    for(const tile of o.gang||[])buttons+=button('gang','杠 '+tileName(tile),'gold',`data-tile="${tile}"`)
    if(o.hu)buttons+=button('hu',o.discard?'自摸':'胡','red')
  } else if(me.won)text='你已胡牌 · 观战中'
  else if(g.phase==='exchange'||g.phase==='lack')text='已确认 · 等待其他玩家'
  else text=g.phase==='claim'?'等待其他玩家响应':winds[g.turn]+'家出牌中'
  paint('controls', `<span class="hint">${text}</span><div class="actions">${buttons}</div>`,
    el=>'[data-do="'+el.dataset.do+'"]'+
      (el.dataset.suit!=null?'[data-suit="'+el.dataset.suit+'"]':'')+
      (el.dataset.tile!=null?'[data-tile="'+el.dataset.tile+'"]':''))
}
function result(){
  const {game:g,mode,seat,players,round,code,hostSeat,waitFriends,series}=state
  const practice=mode==='practice', match=mode==='match'
  const ready=players[seat].nextReady
  const missing=players.some(p=>p.bot && !p.filler)
  const mixed=players.some(p=>p.filler)
  const humans=players.filter(p=>!p.bot)
  const count=humans.filter(p=>p.nextReady && p.online).length
  const status=missing ? (match?'牌友已离桌，可重新匹配':'有人离桌，准备后原房补位')
    : waitFriends?'等朋友，准备后电脑腾位'
    : humans.some(p=>!p.online)?'等待牌友重连':series?.finished?'全员准备后重新计分':mixed?'下一局保留电脑':'准备下一局'
  const playerStatus=p=>p.filler?'电脑':p.bot?'已离桌':!p.online?'离线':p.nextReady?'已准备':'未准备'
  const ranks=players.map((p,i)=>({...p,i,...g.players[i]})).sort((a,b)=>b.score-a.score)
  const finishedVariant=g.variant || state.variant
  paint('results', `<div class="panel ${practice?'':'social-results'} ${series?'series-results':''}">
    <h2><span class="game-logo" aria-hidden="true"></span>${practice?'本局':'第 '+round+' 局'}结算
      ${series?`<button data-do="report" aria-haspopup="dialog">${series.finished?'总战报':'本组战报'}${icon('next')}</button>`:''}
    </h2>
    <p>${mode==='private'?code+' · ':''}${variants[finishedVariant].label} · ${esc(g.reason||'牌局结束')}
      ${finishedVariant===state.variant?'':' · 下局'+variants[state.variant].label}</p>
    ${g.birds?.length?`<p class="birds">${finishedVariant==='changsha'?'扎鸟':'抓鸟'} · ${g.birds.map(tileName).join('、')}</p>`:''}
    ${series?`<div class="score-head"><span>第 ${series.number} 组 · ${series.index}/${series.length} 局</span><span>本局</span><span>累计</span><span>状态</span></div>`:''}
    ${ranks.map(p=>`<div class="rank ${p.i===seat?'me':''}" data-rank-seat="${p.i}"><span>${winds[p.i]}</span>
      <strong>${p.i===hostSeat?'<span class="rank-host">房主</span>':''}${esc(p.name)}${p.i===seat?'（我）':''}</strong>
      <span>${p.won?'已胡':'未胡'}</span><b>${pts(p.score)}</b>
      ${series?`<span class="aggregate">${totalFor(series,p.memberId)}</span>`:''}
      ${practice?'':'<span class="ready-state '+(p.nextReady&&p.online?'confirmed':'')+'">'+playerStatus(p)+'</span>'}
    </div>`).join('')}
    <div class="round-links">
      ${g.statement?`<button class="minor" data-do="statement">${icon('book')}结算明细</button>`:''}
      <button class="minor" data-do="log">牌局记录 ${icon('next')}</button>
      ${mode==='private'&&hostSeat===seat?`<button class="minor" data-do="roomVariants" title="下一局使用新玩法">${icon('swap')}切换玩法</button>`:''}
      ${mixed&&!missing&&hostSeat===seat&&!waitFriends?`<button class="minor" data-do="waitFriends" title="准备并在全员准备后腾出电脑座位">${icon('player')}等朋友</button>`:''}
      ${match&&!missing?'<button class="minor" data-do="rematch">重新匹配 '+icon('swap')+'</button>':''}
    </div>
    ${series?.finished?agreement(state):''}
    ${practice?'':`<div class="next-status" role="status">${status}${match&&missing?'':' · 真人 '+count+' / '+humans.length}</div>`}
    <div class="pair"><button class="ivory" data-do="leave">返回大厅</button>
    ${match&&missing?'<button class="jade" data-do="rematch">重新匹配</button>':
      `<button class="jade" data-do="again" aria-pressed="${!!ready}">${practice?'再练一局':ready?'取消准备':series?.finished?'再开一组':'下一局'}</button>`}
    </div></div>`, el=>'[data-do="'+el.dataset.do+'"]')
}
export function tick(){
  const timer=$('#timer')
  if(!timer)return
  const ms=Math.max(0,deadline-Date.now())
  const left=Math.ceil(ms/1000)
  if(timer.textContent!==String(left)){
    timer.textContent=left
    timer.classList.toggle('soon',left<=5)
  }
  remind(state,left,timer)
  if(left)return ms-(left-1)*1000
}
export function updateTable(s,initialSnapshot) {
  const g=s.game
  // Presence, trustee and pending choices can change within a single game step.
  const advanced=!state || state.id!==s.id
  const handChanged=advanced || !!state.game.options!==!!g.options
  if(advanced || !g.options)chosen=[]
  if(!state) {
    board=createBoard($('#board'),s.variant!=='sichuan')
    winDisplay=createWinDisplay(board,$('#table'))
    meldCue=createMeldCue(board,$('#meld-cue'))
    if(g.phase!=='win')play([392,494,587,784],.25)
  } else if (s.id!==state.id){
    if(g.phase==='over')play([659,784,988,1319],.36)
    else if(g.options)play([587,784],.24)
    else if(g.phase!=='win'&&g.last)play([330],.09)
  }
  const resumed=initialSnapshot || !state
  const previous=state?.game
  state=s
  const next=s.deadline==null?0:Date.now()+s.deadline-s.now
  deadline=advanced || resumed ? next : Math.min(deadline,next)
  const auto=s.players[s.seat].trustee
  const trustee=$('[data-do=trustee]')
  trustee.hidden=g.phase==='over'
  trustee.setAttribute('aria-pressed',String(!!auto))
  trustee.querySelector('span').textContent=auto?'取消托管':'托管'
  trustee.title=auto?'取消托管，自己出牌':'由电脑自动打牌，随时可以接管'
  const progress=s.series ? `<span class="series-index">${s.series.index}/${s.series.length} 局</span>` : ''
  $('#match-label').innerHTML=`${s.mode==='private'?s.code:modes[s.mode]}${progress}<span class="mode-detail"> · ${variants[s.variant].label}${!s.series&&s.round>1?' · 第'+s.round+'局':''}</span>`
  $('#match-info [data-do=log]').title=s.series?'牌局记录与累计分':'牌局记录'
  seats()
  if(advanced || resumed)meldCue.clear()
  if(advanced){
    board.show(s)
    if(!resumed)meldCue.show(previous,s)
    if(g.phase==='win'){
      for(const id of ['center','recent','controls']) $('#'+id).replaceChildren()
      $('#controls').__painted=''
    } else {
      const phase={exchange:'换三张',lack:'定缺',claim:'响应',turn:'出牌',over:'结束'}
      $('#center').innerHTML=`<div class="dial"><span>${phase[g.phase]}</span><strong id="timer"></strong><span>余 ${g.remaining} 张</span></div>`
      $('#recent').innerHTML=g.last?`<span>${winds[g.last.seat]}家<br>${tileName(g.last.tile)}</span>
        <img src="${picture(g.last.tile)}" alt="${tileName(g.last.tile)}">`:''
    }
  }
  if(handChanged)drawHand()
  winDisplay.update(s,resumed)
  if(g.phase!=='win')controls()
  if(g.phase==='over')result()
}
export function suspendTable(){
  meldCue?.clear()
  winDisplay?.suspend()
}
export function clearTable(){
  meldCue?.destroy()
  meldCue=null
  winDisplay?.destroy()
  winDisplay=null
  board?.destroy()
  showWaits(null,null)
  state=board=null
  // Clear the skip-write cache too, or a new table whose controls match the
  // last painted markup byte-for-byte would render as an empty panel.
  for(const id of ['results','hand','seats','controls','center','match-label','recent']){
    const box=$('#'+id)
    box.replaceChildren()
    box.__painted=''
  }
}
document.addEventListener('skinchange',()=>{
  if(!state)return
  // Repaint the existing choices only; updateTable would also reset the deadline.
  board.show(state)
  winDisplay.repaint()
  if(state.game.options?.discard && chosen.length)showWaits(state,chosen[0])
  document.querySelectorAll('#hand img').forEach((img,i)=>img.src=picture(state.game.hand[i]))
  const recent=$('#recent img')
  if(recent && state.game.last)recent.src=picture(state.game.last.tile)
})
export function tableClick(target,send) {
  const {game:g}=state
  const o=g.options
  const type=target.dataset.do
  const index=Number(target.dataset.index)
  if(type==='statement' && g.phase==='over' && g.statement)return showStatement(state)
  if(type==='log')return dialog('牌局记录',seriesLog(state)+'<article>'+g.logs.slice().reverse().map(line=>'<p>'+esc(line)+'</p>').join('')+'</article>')
  if(!o)return
  if(type==='tile'){
    if(o.exchange) {
      if(chosen.includes(index))chosen=chosen.filter(i=>i!==index)
      else if(chosen.length===3)return toast('先取消一张，再重新选牌')
      else if(chosen.length && suit(g.hand[index])!==suit(g.hand[chosen[0]]))return toast('换三张需要同一花色')
      else chosen.push(index)
    } else if(o.discard) {
      if(chosen[0]===index)return send({type:'discard',tile:g.hand[index]})
      chosen=[index]
    }
  } else if(type==='hint'){
    const groups=[0,1,2].map(s=>g.hand.map((_,i)=>i).filter(i=>suit(g.hand[i])===s))
    chosen=groups.filter(a=>a.length>=3).sort((a,b)=>a.length-b.length)[0].slice(0,3)
  } else if(type==='exchange')return send({type,tiles:chosen.map(i=>g.hand[i])})
  else if(type==='lack')return send({type,suit:Number(target.dataset.suit)})
  else if(type==='discard')return send({type,tile:g.hand[chosen[0]]})
  else if(type==='gang')return send({type,tile:Number(target.dataset.tile)})
  else if(type==='chi'){
    if(o.chi.length===1)return send({type,tile:o.chi[0]})
    const choices=o.chi.map(start=>button('sequence',[start,start+1,start+2].map(tileName).join(' '),'',`data-tile="${start}"`))
    dialog('选择顺子',`<div class="sequences">${choices.join('')}</div>`)
    return
  }
  else if(type==='sequence'){
    $('#modal').close()
    return send({type:'chi',tile:Number(target.dataset.tile)})
  }
  else if(o[type])return send({type})
  drawHand()
  controls()
}
