import { esc, icon } from '../ui.js'

const mic = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4m-3 0h6"/></svg>'
const stopMic = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 9v3a3 3 0 0 0 5 2m1-5V5a3 3 0 0 0-6-1M5 11a7 7 0 0 0 12 5m2-4v-1M12 18v4m-3 0h6M2 2l20 20"/></svg>'
const ear = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 16v-4a9 9 0 0 1 18 0v4"/><rect x="3" y="12" width="5" height="9" rx="2"/><rect x="16" y="12" width="5" height="9" rx="2"/></svg>'
const meter = '<span class="vc-meter" aria-hidden="true"><i></i><i></i><i></i></span>'
const modes = {listen:'只听',open:'自由麦',push:'按住说话'}
const options = {echo:'回声消除',noise:'降噪',duck:'说话时降低音乐'}
const winds = '东南西北'

const layout = `
  <div class="vc-dock">
    <button type="button" data-vc="toggle" aria-controls="vc-panel" aria-expanded="false"></button>
    <button type="button" data-vc="stop" hidden>${stopMic}<span>关麦</span></button>
    <button type="button" data-vc="hold" aria-label="按住说话" hidden>${mic}<span>按住说话</span></button>
  </div>
  <div class="vc-notice" role="status" hidden></div>
  <section id="vc-panel" aria-labelledby="vc-title" hidden>
    <div class="vc-bar">
      ${ear}<h2 id="vc-title">牌桌语音</h2>
      <span class="vc-status" role="status"></span>
      <button type="button" data-vc="close" aria-label="收起语音面板">${icon('close')}</button>
    </div>
    <div class="vc-scroll">
      <div class="vc-error" role="alert"></div>
      <button type="button" data-vc="resume" hidden>${icon('sound')}点按恢复播放</button>
      <div class="vc-intro">
        <strong>先只听，想说话时再开麦</strong>
        <p>仅限本桌主动加入的真人，游戏不录音。离桌会自动退出语音。</p>
        <p class="vc-route"></p>
      </div>
      <div class="vc-settings" hidden>
        <div class="vc-mine">
          <div class="vc-modes" role="group" aria-label="发言模式">
            ${Object.entries(modes).map(([id,text])=>`<button type="button" data-vc="${id}">${text}</button>`).join('')}
          </div>
          <p class="vc-hint"></p>
          <label class="vc-volume">${icon('sound')}音量<input type="range" data-vc="volume" aria-label="通话音量" min="0" max="100"><output></output></label>
          ${Object.entries(options).map(([id,text])=>`<button type="button" role="switch" data-vc="${id}">${text}<small>不支持</small><i></i></button>`).join('')}
        </div>
        <div class="vc-peers" aria-label="同桌牌友"></div>
      </div>
    </div>
    <button type="button" class="jade" data-vc="join">加入语音</button>
    <button type="button" data-vc="leave" hidden></button>
  </section>`

function statusOf(member) {
  if (!member) return '未加入'
  if (member.connection==='failed') return '连接异常'
  if (member.muted) return '已屏蔽'
  if (member.connection==='connecting') return '连接中'
  if (member.speaking) return '发言中'
  return member.mic ? '已开麦' : '只听'
}

// The table re-creates seats on every action. Only decorate the current DOM.
// The score table is sorted by points, and a substitute can reuse a member ID.
function showBadge(state, seat, member, status) {
  const host = state.screen==='room' ? document.querySelectorAll('#waiting .slot .face')[seat] :
    state.game?.phase==='over' ? document.querySelector(`[data-rank-seat="${seat}"] > span:first-child`) :
    document.querySelector(`#seats [data-seat="${seat}"] .wind`)
  if (!host) return
  let badge = host.querySelector('.vc-badge')
  if (!member) return badge?.remove()
  if (!badge) {
    badge = document.createElement('span')
    badge.className='vc-badge'
    badge.setAttribute('role','img')
    host.append(badge)
  }
  if (badge.dataset.member===String(member.memberId) && badge.title===status) return
  badge.dataset.member = member.memberId
  badge.dataset.speaking = String(status==='发言中')
  badge.title = status
  badge.setAttribute('aria-label',status)
  badge.innerHTML = status==='发言中' ? meter : status==='连接异常' ? '!' :
    status==='已屏蔽' ? icon('muted') : status==='连接中' ? '…' : member.mic ? mic : ear
}

function peerRow(player, seat, member) {
  const id = player.memberId
  const blocked = member?.muted
  const label = winds[seat]+'家 '+esc(player.name)
  return `<div class="vc-peer">
    <b>${winds[seat]}</b><span><strong>${esc(player.name)}</strong><small></small></span>
    ${member?.connection==='failed' ? `<button type="button" data-vc="retry" data-member="${id}" aria-label="重连${label}">重试</button>` :
      member ? `<button type="button" data-vc="mute" data-member="${id}" aria-pressed="${!!blocked}" aria-label="${blocked?'取消静音':'静音'}${label}">${icon(blocked?'muted':'sound')}</button>` : ''}
  </div>`
}

// One gesture owns the mic. Capture keeps pointerup local, so releasing over a
// tile cannot trigger a discard. Capture itself does not detect a slide-out.
function holdGesture(button, actions, signal) {
  let active
  function release() {
    if (active === undefined) return
    active = undefined
    actions.press(false)
  }
  const start = id => {
    if (active !== undefined || button.hidden) return
    active = id
    actions.press(true)
  }
  button.onpointerdown = event => {
    if (event.button!==0 || !event.isPrimary) return
    event.preventDefault()
    button.setPointerCapture(event.pointerId)
    start(event.pointerId)
  }
  button.onpointermove = ({pointerId,clientX:x,clientY:y}) => {
    if (pointerId !== active) return
    const {left,right,top,bottom} = button.getBoundingClientRect()
    if (x<left || x>=right || y<top || y>=bottom) release()
  }
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = button.onpointerleave = event => {
    if (event.pointerId===active) release()
  }
  button.oncontextmenu = event => event.preventDefault()
  button.onkeydown = event => {
    if (![' ','Enter'].includes(event.key)) return
    event.preventDefault()
    if (!event.repeat) start(event.key)
  }
  button.onkeyup = event => { if (event.key===active) release() }
  button.onblur = release
  for (const name of ['blur','pagehide','orientationchange']) window.addEventListener(name,release,{signal})
  matchMedia('(orientation:portrait)').addEventListener('change',release,{signal})
  document.addEventListener('visibilitychange',release,{signal})
  return release
}

export function createPanel(actions) {
  const el = document.createElement('aside')
  el.id='voice-chat'
  el.setAttribute('aria-label','牌桌语音')
  el.innerHTML = layout
  document.body.append(el)
  const find = selector => el.querySelector(selector)
  const button = id => find(`[data-vc="${id}"]`)
  const panel=find('#vc-panel'), toggle=button('toggle'), hold=button('hold'), stop=button('stop')
  const controller = new AbortController()
  const {signal} = controller
  const release = holdGesture(hold,actions,signal)
  const notice=find('.vc-notice'), peers=find('.vc-peers')
  let vm, previousRows, lastButton, lastNotice, noticeTimer, winning
  function expand(open) {
    panel.hidden = !open
    toggle.setAttribute('aria-expanded',String(open))
    if (open) {
      notice.hidden=true
      release()
    }
  }
  document.addEventListener('pointerdown',event=>{
    if (!panel.hidden && !el.contains(event.target)) expand(false)
  }, {signal,capture:true})
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !panel.hidden) {
      expand(false)
      toggle.focus()
    }
  }, {signal})
  el.onclick = event => {
    event.stopPropagation()
    const control = event.target.closest('button')
    if (!control || control.disabled) return
    const id = control.dataset.vc
    switch (id) {
      case 'toggle': expand(panel.hidden); break
      case 'close': expand(false); toggle.focus(); break
      case 'join': actions.join(); break
      case 'leave': expand(false); actions.leave(); break
      case 'resume': actions.resume(); break
      case 'mute': case 'retry': actions[id](Number(control.dataset.member)); break
      case 'listen': case 'open': case 'push':
        actions.setMode(id)
        if (id==='push') {
          expand(false)
          queueMicrotask(()=>hold.focus({preventScroll:true}))
        }
        break
      case 'stop': actions.setMode('listen'); break
      case 'echo': case 'noise': case 'duck': actions.option(id,!vm[id]); break
    }
  }
  button('volume').oninput = event => actions.volume(Number(event.target.value))

  function render(next) {
    const {state,status,mode,canSpeak,pending,members,pressing} = next
    const joined = status==='joined', idle = status==='idle'
    const view = state.screen==='room' ? 'room' : state.game?.phase==='over' ? 'result' : 'table'
    const win = state.game?.phase==='win'
    const moved = el.dataset.view && (view!==el.dataset.view || winning!==win)
    winning=win
    vm = next
    el.dataset.status=status
    el.dataset.mode=mode
    el.dataset.view=view
    if (moved) {
      expand(false)
      for (const badge of document.querySelectorAll('.vc-badge')) badge.remove()
    }
    hold.hidden = !joined || mode!=='push'
    if (moved || hold.hidden) release()
    hold.setAttribute('aria-pressed',String(pressing))
    hold.setAttribute('aria-busy',String(pending))
    hold.querySelector('span').textContent = pending ? '等待授权' : pressing ? '松开结束' : '按住说话'
    stop.hidden = !joined || mode!=='open'
    stop.setAttribute('aria-label',pending ? '取消开麦' : '关闭麦克风')
    stop.querySelector('span').textContent = pending ? '取消' : '关麦'
    const me = members.find(m=>m.memberId===state.players[state.seat]?.memberId)
    const title = idle ? '语音' : !joined ? (status==='joining'?'连接中':'重连中') :
      pending ? '授权中' : vm.standby ? '麦待命' : mode==='push' ? '语音' : me?.speaking ? '发言中' : mode==='open' ? '已开麦' : '只听'
    const content = (me?.speaking ? meter : mode==='open' && !pending ? mic : ear)+'<span>'+title+'</span>'
    if (lastButton!==content) toggle.innerHTML=lastButton=content
    toggle.setAttribute('aria-label','牌桌语音 · '+title)
    toggle.title = vm.error || '牌桌语音 · '+title
    const alert=vm.error || (vm.resume ? '打开语音面板，点按恢复播放' : '')
    if (alert!==lastNotice) {
      lastNotice=alert
      clearTimeout(noticeTimer)
      notice.hidden=!alert || !panel.hidden
      if (!notice.hidden) {
        notice.textContent=alert
        noticeTimer=setTimeout(()=>{notice.hidden=true},4200)
      }
    }
    toggle.classList.toggle('vc-alert',!!(alert || members.some(m=>m.connection==='failed')))
    find('.vc-status').textContent = joined ? members.length+' 人通话' : idle ? '好友房' : title
    find('.vc-error').textContent = vm.error || ''
    button('resume').hidden = !vm.resume
    button('join').hidden = !idle || !vm.supported
    button('leave').hidden = idle
    button('leave').textContent = joined ? '退出语音' : '取消连接'
    find('.vc-intro').hidden = !idle
    find('.vc-route').textContent = !vm.supported ? '当前环境无法通话，请用支持语音的浏览器通过 HTTPS 打开游戏。' :
      vm.policy==='relay' ? '本桌经服务器中转，不向牌友公开你的直连地址。' :
      '本桌允许直连，牌友可能获知你的公网 IP 地址。'+(vm.turn?'':'未配置中转，跨网通话可能失败。')
    find('.vc-settings').hidden = !joined
    for (const key of Object.keys(modes)) {
      button(key).setAttribute('aria-pressed',String(key===mode))
      button(key).disabled = key!=='listen' && !canSpeak
    }
    find('.vc-hint').textContent = !canSpeak ? '此设备无法开麦，可继续收听。' :
      pending ? '等待麦克风授权，可点「只听」取消。' :
      mode==='open' ? '麦克风已打开，点「只听」关闭。' :
      vm.standby ? '已停发，麦克风待命。选「只听」释放。' :
      mode==='push' ? '按住桌边麦克风发言，松开即停发。' : '麦克风已关闭，仅收听同桌声音。'
    button('volume').value = vm.volume
    find('output').textContent = vm.volume+'%'
    for (const key of Object.keys(options)) {
      const control = button(key)
      control.disabled = vm[key+'Supported']===false
      control.setAttribute('aria-checked',String(!control.disabled && vm[key]))
    }
    let rows=''
    const statuses=[]
    for (const [seat,player] of state.players.entries()) {
      const member = joined && !player.bot && members.find(m=>m.memberId===player.memberId)
      const status = statusOf(member)
      showBadge(state,seat,member,status)
      if (joined && seat!==state.seat && !player.bot) {
        rows+=peerRow(player,seat,member)
        statuses.push(status)
      }
    }
    if (rows!==previousRows) {
      const active = document.activeElement
      const focused = peers.contains(active) ? active.dataset : null
      peers.innerHTML=rows||'<p>等牌友入座后，就能一起聊天了。</p>'
      if (focused) peers.querySelector(`[data-vc="${focused.vc}"][data-member="${focused.member}"]`)?.focus({preventScroll:true})
      previousRows=rows
    }
    // Voice activity can change while a mute button is pressed.
    statuses.forEach((status,i)=>{
      const row=peers.children[i], label=row.querySelector('small')
      if (label.textContent!==status) {
        label.textContent=status
        row.dataset.speaking=String(status==='发言中')
      }
    })
  }
  return {
    render,
    destroy() {
      controller.abort()
      clearTimeout(noticeTimer)
      release()
      el.remove()
      for (const badge of document.querySelectorAll('.vc-badge')) badge.remove()
    },
  }
}
