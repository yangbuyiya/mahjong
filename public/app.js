import { $, esc, icon, play, dialog, toast, audioButton, lazyPanel } from './ui.js'
import { updateTable, clearTable, tableClick, tick, suspendTable } from './table.js'
import { variants, choose, selector, variant, regionalRules, onlineRules } from './themes.js'
import { toggleMusic, resumeMusic, setVoiceDucking, pauseMusic } from './music.js'
import { hearTable, preloadCalls, resetVoice, toggleVoice } from './voice.js'
import { soundSettings } from './sound-settings.js'
import { syncSkin } from './skin.js'
import { interact, hearInteraction, clearInteractions } from './interactions.js'
import { agreement, canConfigure, configureSeries, inviteBox, loadQr, loadReport } from './series/room.js'
import { releaseSeat, resumeNotice, offerTakeover } from './handoff.js'
import { createSocial } from './social.js'
import { createSite, showFinalScore } from './site.js'
import { openInstall, noteFinished, lobbyIdle, hideHint } from './install.js'
import { nudge } from './updates.js'

document.querySelectorAll('[data-icon]').forEach(el => el.outerHTML = icon(el.dataset.icon))
audioButton()
choose(localStorage.getItem('variant'))
// A saved session may resume directly at a table. Wait for its screen before
// requesting a seasonal backdrop.
if (!sessionStorage.getItem('session') || !document.body.hasAttribute('data-skin-boot')) syncSkin()
if (!document.fullscreenEnabled) $('[data-do="full"]').hidden = true
const nick = localStorage.getItem('name') || '牌友' + Math.floor(1000 + Math.random()*9000)
$('#name').textContent = nick
let state, socket, lan, retry=500, ready=false, queueStart=0, ping, first=true
const loadAccount = lazyPanel('/account/panel')
const social = createSocial(send)
const site = createSite(()=>send('siteSync'),modeChanged,entriesChanged)
const newTable = new Set(['create','practice','match','join','again','rematch','waitFriends',
  'fillBots','configureSeries','seriesOptions','roomVariants','pickVariant','revariant','qr','copy'])
let finalScore
const loadVoicePanel = lazyPanel('/voice-chat/panel')
let voiceChat, voiceConfig, voiceLoading, voiceAttempt=0, entries={}
function clearVoiceChat() {
  voiceChat?.destroy()
  voiceChat=voiceLoading=null
  $('#voice-reload')?.remove()
}
// Keep optional WebRTC code off the lobby path, including on a guest-only site.
function syncVoiceChat() {
  if (!ready || !voiceConfig || state?.mode!=='private' || !state.voiceRoom) return clearVoiceChat()
  if (voiceChat) return voiceChat.sync(state,voiceConfig)
  if (voiceLoading || $('#voice-reload')) return
  const loading=voiceLoading={}
  const suffix=voiceAttempt ? '?retry='+voiceAttempt : ''
  Promise.all([loadVoicePanel(),import('/voice-chat/client.js'+suffix),import('/voice-chat/audio.js'+suffix)]).then(([ui,client,audio])=>{
    if (loading!==voiceLoading || !ready || !voiceConfig || !state?.voiceRoom) return
    voiceChat = client.createVoiceChat(ui.createPanel,audio.createAudio,send,setVoiceDucking)
    voiceChat.sync(state,voiceConfig)
  }).catch(()=>{
    voiceAttempt++
    if (loading!==voiceLoading || !ready || !voiceConfig || !state?.voiceRoom) return
    const retry = document.createElement('button')
    retry.className = 'ivory'
    retry.id = 'voice-reload'
    retry.textContent = '重试加载通话'
    retry.style.cssText = 'position:fixed;left:8px;top:15%;z-index:12;font-size:12px;padding:5px'
    retry.onclick = () => { retry.remove(); syncVoiceChat() }
    document.body.append(retry)
  }).finally(()=>{ if (loading===voiceLoading) voiceLoading=null })
}
let user = null, enabled = false, reconnect, seatHeld=false
// 尽早读取本次导航中唯一合法的六位房号：只保留在该页内存，立即清除地址参数。
// 邀请不写入启动地址、资源键或日志；非法或缺失参数按普通启动处理。
let invitation = null
{
  const raw = new URLSearchParams(location.search).get('room')
  if (/^\d{6}$/.test(raw ?? '')) invitation = raw
  if (raw !== null) history.replaceState(null, '', '/')
}

// —— 冷启动品牌等待画面：反映真实连接阶段，可操作后立即移除，前台恢复不重播 ——
const boot = document.getElementById('boot')
const bootStatus = $('#boot-status'), bootRetry = $('#boot-retry')
const bootInvite = $('#boot-invite'), bootLink = $('#boot-link'), bootGuide = $('#boot-guide')
let bootGone = !boot
function showBoot(status, { retry = true, invite = false, guide = false } = {}) {
  if (bootGone) return
  bootStatus.textContent = status
  bootRetry.hidden = !retry
  bootInvite.hidden = !invite || !invitation
  bootGuide.hidden = !guide
  if (invite && invitation) {
    bootLink.value = (lan || location.origin) + '/?room=' + invitation
    $('#boot-copy-link').dataset.copy = bootLink.value
    $('#boot-copy-code').dataset.copy = invitation
  }
}
function closeBoot() {
  if (bootGone) return
  bootGone = true
  boot.remove()
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { return false }
}
bootRetry?.addEventListener('click', () => {
  bootStatus.textContent = '正在连接…'
  wake(true)
})
for (const [id, label] of [['boot-copy-link', '已复制邀请链接'], ['boot-copy-code', '已复制房号']]) {
  document.getElementById(id)?.addEventListener('click', async e => {
    const text = e.currentTarget.dataset.copy
    if (await copyText(text)) bootStatus.textContent = label
    else bootStatus.textContent = '复制失败，请手动选取下方链接'
  })
}
// 联网恢复后自动重试；断网时如实显示连接状态。
const weChat = /MicroMessenger/i.test(navigator.userAgent)
$('#retry-now').addEventListener('click',()=>wake(true))
window.addEventListener('online',()=>wake())
window.addEventListener('pageshow',event=>{ if (event.persisted) wake() })
document.addEventListener('visibilitychange',()=>{ if (!document.hidden) wake() })
window.addEventListener('offline', () => showBoot('网络已断开，等待恢复…', { retry: false, guide: weChat }))

// 牌桌优先横屏：仅在设备支持方向锁定时尝试，玩家可随时用系统手势退出。
// 结算属于本局延续，保持方向；回大厅释放限制。
let orientationBusy = false
function orientTable(lock) {
  const orientation = screen.orientation
  if (!orientation?.lock) return
  orientationBusy = true
  orientation.lock(lock ? 'landscape' : 'any')
    .catch(() => {})
    .finally(() => { orientationBusy = false })
}

function refreshEntries() {
  const preparing=site.phase==='preparing'
  const paused={
    create:entries.createEnabled===false && '暂停创建',
    match:entries.matchEnabled===false && '匹配暂停',
    practice:entries.practiceEnabled===false && '练习暂停',
    rematch:entries.matchEnabled===false && '匹配暂停',
    again:state?.mode==='practice' && entries.practiceEnabled===false && '练习暂停',
  }
  for (const button of document.querySelectorAll('#lobby .choices button,#results :is([data-do=again],[data-do=rematch])')) {
    const message=paused[button.dataset.do]
    button.disabled=preparing || !!message
    button.title=preparing?'准备维护，暂时不能开局或邀约':message || ''
    const label=Array.from(button.childNodes).find(node=>node.nodeType===3 && node.textContent.trim())
    if (label) {
      button.dataset.label??=label.textContent
      label.textContent=message || button.dataset.label
    }
  }
  const status=$('#results .next-status')
  if (status && state?.mode==='match' && state.players.some(p=>p.bot)) {
    status.textContent=paused.rematch?'牌友已离桌，匹配暂时关闭':'牌友已离桌，可重新匹配'
  }
}
function entriesChanged(next,firstSnapshot) {
  entries=next
  refreshEntries()
  const nextVoice=next.voice?.enabled ? next.voice : null
  // A missed close followed by a reopen still revokes the old join intent.
  if (voiceConfig?.version!==nextVoice?.version || !nextVoice) clearVoiceChat()
  if (!firstSnapshot && voiceConfig && !nextVoice && state?.mode==='private') toast('实时语音已暂停，牌局继续')
  voiceConfig=nextVoice
  if (!firstSnapshot) syncVoiceChat()
}
function modeChanged(phase,previous) {
  const preparing=phase==='preparing'
  refreshEntries()
  if (phase==='open') {
    if (previous==='preparing') toast('已取消维护准备，可以重新约局',4000)
    return
  }
  first=false
  social.clearInbox()
  if (preparing) {
    if ($('#modal[open] form:is([data-action=join],[data-action=fillBots],[data-action=configureSeries])') ||
        $('#modal[open] [data-do=pickVariant]')) $('#modal').close()
    return
  }
  sessionStorage.removeItem('session')
  voiceConfig=finalScore=state=user=lan=null
  enabled=false
  syncVoiceChat()
  social.reset()
  clearTimeout(clock)
  clearInteractions()
  resetVoice()
  pauseMusic()
  clearTable()
  $('#modal').close()
  $('#modal').replaceChildren()
  $('#skin-detail').close()
  $('#waiting').replaceChildren()
  $('#notice').classList.remove('show')
  $('#name').textContent=$('#notice').textContent=''
  $('[data-do=account] span').textContent='账号'
  document.body.dataset.screen='maintenance'
}
function send(type, fields={}) {
  if (site.phase==='maintenance' && !['ping','siteSync'].includes(type)) return
  if (site.phase==='preparing' && (newTable.has(type) ||
      type==='friend' && ['invite','accept'].includes(fields.action))) return toast('准备维护，暂时不能开局或邀约')
  if (!ready || socket.readyState !== WebSocket.OPEN) return toast('正在连接牌桌，请稍候')
  socket.send(JSON.stringify({type,...fields}))
  if (type === 'practice') preloadCalls()
}
// A game token belongs to the current identity only. Reconnect with the new
// HttpOnly cookie, never with an account number supplied by the client.
function accountChanged() {
  if (site.phase==='maintenance') return
  social.reset()
  voiceChat?.disconnect(true)
  sessionStorage.removeItem('session')
  $('#modal').close()
  $('#modal').replaceChildren()
  user = null
  ready = false
  $('#name').textContent = localStorage.getItem('name') || nick
  $('[data-do=account] span').textContent = '账号'
  socket?.close()
  connect()
}
// 唤醒只请求最新视图，绝不缓存或重发玩家的操作。心跳超时时即使 TCP
// 仍显示 OPEN 也先让旧回调失效，按普通断线处理。
let watchdog, wakeTimer, manual=false, stopped=false, connecting=false
function wake(force=false) {
  if (stopped) return
  manual ||= force
  if (wakeTimer) return
  wakeTimer=setTimeout(()=>{
    wakeTimer=null
    const retryNow=manual
    manual=false
    if (ready) {
      site.resync()
      heartbeat(true)
    } else if (!connecting || retryNow) connect()
  },100)
}
function heartbeat(sync=false) {
  if (!ready || (watchdog && !sync)) return
  if (!watchdog) {
    const ws=socket
    ping=performance.now()
    watchdog=setTimeout(()=>ws.fail(),8000)
  }
  send('ping',sync ? {sync:true} : {})
}
function connect() {
  if (stopped) return
  clearTimeout(reconnect)
  clearTimeout(wakeTimer)
  wakeTimer=null
  manual=false
  clearTimeout(watchdog)
  connecting=true
  ready=false
  socket?.close()
  site.disconnect()
  let initialSnapshot=true, notice, offer
  const ws = socket = new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws')
  ws.fail = () => {
    if (ws!==socket) return
    disconnected({code:1006})
    ws.close()
  }
  watchdog=setTimeout(ws.fail,12000)
  socket.onopen = () => {
    if (ws!==socket) return
    ws.send(JSON.stringify({
      type:'hello', seatConfirm:true, token:sessionStorage.getItem('session'), name:localStorage.getItem('name') || nick,
    }))
  }
  socket.onmessage = event => {
    if (ws!==socket) return
    const message = JSON.parse(event.data)
    if (message.type==='siteUpdate') {
      const restricted=site.phase==='maintenance'
      site.receive(message.site)
      if (restricted && site.phase!=='maintenance') {
        // This connection has no valid game subscription. A fresh hello
        // resolves the current cookie once, never replaying old commands.
        ready=false
        ws.close()
        connect()
      }
      return
    }
    if (message.type==='pong') {
      clearTimeout(watchdog)
      watchdog=null
    }
    if (site.phase==='maintenance' && message.type!=='welcome') return
    switch (message.type) {
      case 'welcome':
        retry=500
        connecting=false
        ready=true
        clearTimeout(watchdog)
        watchdog=null
        heartbeat()
        $('#lost').hidden=true
        closeBoot()
        site.welcome(message.site)
        if (site.phase==='maintenance') break
        if (!message.site?.entries) voiceConfig = message.voiceChat
        notice = resumeNotice(message)
        // 另一设备正在控制座位：只提示，接管须本人主动确认
        seatHeld = !!message.seatHeld
        offer = message.seatOffer
        if (seatHeld) invitation = null
        if (message.handoff) initialSnapshot=true
        if (user?.uid !== message.user?.uid) {
          $('#modal').close()
          $('#modal').replaceChildren()
        }
        enabled = !!message.accounts
        user = message.user ?? null
        social.identify(user?.uid)
        $('[data-do=account] span').textContent = user?'我的':'账号'
        lan=message.lanUrl
        if (message.token) sessionStorage.setItem('session',message.token)
        $('#net').textContent = '已连接'
        $('#net').classList.add('online')
        break
      case 'pong':
        $('#net').textContent='已连接 · '+Math.max(1,Math.round(performance.now()-ping))+' ms'
        $('#net').title=$('#net').textContent
        break
      case 'playerNotice':
        if (['active','disconnected'].includes(message.status)) {
          first=false
          sessionStorage.removeItem('session')
          voiceChat?.disconnect(true)
          social.reset()
          user=null
          $('#modal').close()
          $('#modal').replaceChildren()
          $('#skin-detail').close()
          render({screen:'lobby',name:localStorage.getItem('name') || nick})
        }
        toast(message.message,5500)
        break
      case 'roomNotice':
      case 'roomDissolved':
        if (state?.code!==message.code || state?.round!==message.round) break
        if (message.type==='roomDissolved') {
          voiceChat?.disconnect(true)
          $('#modal').close()
          $('#modal').replaceChildren()
          toast('房间已由管理员解散，已结算的成绩保留',5000)
        } else toast('房间通知 · '+message.text,6500)
        break
      case 'siteNotice':
        toast(message.message,5500)
        break
      case 'state':
        if (message.maintenanceEnd) {
          finalScore=message
          voiceChat?.destroy()
          voiceChat=null
          break
        }
        render(message,initialSnapshot)
        if (initialSnapshot && notice && ['game','room'].includes(message.screen)) toast(notice)
        initialSnapshot=false
        hearTable(message)
        // 本人真实终局（含练习）：待回大厅空闲后才有唯一一次轻提醒
        if (state.screen!=='lobby' && state.game?.phase==='over') noteFinished()
        if (state.screen==='lobby') lobbyIdle(ready && site.phase==='open')
        else hideHint()
        if (state.screen!=='lobby') seatHeld=false
        if (offer && seatHeld) {
          offerTakeover(send,offer)
          offer=null
        } else if (first && seatHeld) toast('其他设备正在打牌，可在「我的」中申请接管',5000)
        else if (finalScore && state.screen==='lobby') showFinalScore(finalScore)
        else if (first && invitation && state.screen==='lobby' && site.phase==='open') {
          join(invitation)
          invitation = null   // 邀请只对本次主动打开有效，确认一次后不再重放
        }
        finalScore=null
        first=false
        site.screen(state.game?.phase==='over'?'results':state.screen)
        break
      case 'seatOffer':
        if (state?.screen==='lobby') offerTakeover(send,message)
        break
      case 'voiceTicket':
        voiceChat?.ticket(message)
        break
      case 'interact':
        hearInteraction(message,state)
        break
      case 'error':
        if($('#modal').open && $('#modal .warning')) $('#modal .warning').textContent=message.message
        else { $('#modal').close(); toast(message.message) }
        break
      default:
        if (message.type==='invitations') {
          if (site.phase==='open') site.defer(()=>social.receive(message))
        } else social.receive(message)
    }
  }
  socket.onclose = disconnected
  function disconnected(e) {
    if (ws!==socket) return
    socket=null
    connecting=false
    clearTimeout(watchdog)
    watchdog=null
    if ($('#modal[open] form[data-action=confirmSeat]')) $('#modal').close()
    voiceChat?.disconnect([4001,4002,4003].includes(e.code))
    social.reset()
    resetVoice()
    suspendTable()
    clearInteractions()
    ready=false
    site.disconnect()
    $('#net').textContent='连接断开'
    $('#net').removeAttribute('title')
    $('#net').classList.remove('online')
    $('#lost').hidden=false
    if (site.phase==='maintenance' || document.body.dataset.screen==='maintenance') {
      closeBoot()
      reconnect=setTimeout(connect,retry)
      retry=Math.min(30000,retry*2)
      return
    }
    if (e.code===4001) {
      stopped=true
      clearTimeout(wakeTimer)
      closeBoot()
      sessionStorage.removeItem('session')
      $('#lost').innerHTML='该座位已在另一页面打开 <button onclick="location.reload()">重新进入大厅</button>'
      return
    }
    if (e.code===4002) {
      closeBoot()
      releaseSeat(render,user?.name ?? $('#name').textContent)
      first=false
      return connect()
    }
    if (e.code===4003) {
      closeBoot()
      first=false
      $('#modal').close()
      $('#modal').replaceChildren()
      user = null
      $('#name').textContent=localStorage.getItem('name') || nick
      sessionStorage.removeItem('session')
    }
    // 启动画面阶段如实显示连接失败与可用操作；进过游戏后沿用既有断线提示
    if (!bootGone) showBoot('连接失败，请检查网络后重试', { invite: true, guide: weChat })
    reconnect=setTimeout(connect,retry)
    retry=Math.min(5000,retry*1.6)
  }
}

function join(code='') {
  dialog('加入房间', `<label for="code">请输入好友分享的 6 位房号</label>
    <input id="code" name="code" value="${esc(code)}" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="off" placeholder="000000">
    <div class="warning" role="alert"></div><button class="jade">进入房间</button>`, 'join')
}
function canFill(s) {
  return s.screen==='room' && s.mode==='private' && s.hostSeat===s.seat &&
    s.players.length>=2 && s.players.length<4 && s.players.every(p=>p.online)
}
function fillSummary(s) {
  return `当前 ${s.players.length} 位真人，将补入 ${4-s.players.length} 名电脑。`
}
function waiting(s) {
  const queue = s.screen==='queue'
  const fill = canFill(s)
  if ($('#modal').open && $('#fill-summary')) {
    if (fill) $('#fill-summary').textContent=fillSummary(s)
    else $('#modal').close()
  }
  if (queue && state?.screen!=='queue') queueStart=Date.now()
  const slots = Array.from({length:4},(_,i)=>{
    const player=s.players?.[i]
    const occupied=queue ? i<s.count : !!player
    const me=queue ? i===0 : i===s.seat
    if (!occupied && s.mode==='private' && user) return `<button type="button" class="slot invite-seat" data-do="friends" aria-haspopup="dialog">
      <span class="face" aria-hidden="true">+</span><strong>邀请好友</strong></button>`
    return `<div class="slot"><span class="face ${me?'game-logo':occupied?'seated':''}">${me?'':occupied?icon('player'):'+'}
      ${s.hostSeat===i?'<span class="host-badge">房主</span>':''}</span>
      <strong>${me?'我':player?esc(player.name):occupied?'牌友':'等待中'}</strong>
      ${player && !player.online?'<small>离线</small>':''}</div>`
  }).join('')
  const invite=(lan||location.origin)+'/?room='+s.code
  $('#waiting').innerHTML=`<div class="panel ${queue?'':'friend-panel'}">
    <h2>${queue?'全球匹配':'好友房间'} · ${variants[s.variant].label}</h2>
    <p>${queue?'正在寻找真人牌友':s.round>1?'第 '+s.round+' 局 · 等待新牌友加入原房间':'房间号'}</p>
    <div class="digits" id="digits">${queue?'00:00':s.code}</div>
    <div class="slots">${slots}</div>
    <p class="waiting-info">${queue?s.count:s.players.length} / 4 人 · <span>${queue?'匹配到四人自动开局':s.players.some(p=>!p.online)?'等待牌友重连':
      s.players.length===1?'两人起可邀请电脑':fill?'四人到齐自动开局':'房主可补齐或等满四人'}</span><span class="pending-invites" role="status"></span></p>
    ${queue?'':`${agreement(s)}${inviteBox(invite)}
      <div class="room-actions">
        <button class="${fill?'ivory':'jade'}" data-do="copy">${icon('copy')}复制邀请链接</button>
        ${fill?`<button class="jade" data-do="fillBots">${icon('bot')}补齐并开局</button>`:''}
        ${s.mode==='private'&&s.hostSeat===s.seat?`<button class="minor" data-do="roomVariants" title="下一局使用新玩法">${icon('swap')}切换玩法</button>`:''}
        <button class="minor" data-do="leave">离开房间</button>
      </div>`}
    ${queue?'<button class="ivory" data-do="cancel">取消匹配</button>':''}
  </div>`
}
function render(s,initialSnapshot) {
  const game=s.screen==='game', lobby=s.screen==='lobby'
  if ($('#modal[open] form[data-action=configureSeries]') && (!canConfigure(s) ||
      state?.code!==s.code || state?.round!==s.round)) $('#modal').close()
  if(state?.id!==s.id && $('#modal .sequences')) $('#modal').close()
  const changed = s.variant && s.variant!==variant
  if (changed) choose(s.variant)
  if (['win','over'].includes(s.game?.phase) && state?.id!==s.id) {
    clearInteractions()
    $('#skin-detail').close()
    $('#modal').close()
    $('#notice').classList.remove('show')
  }
  if (s.screen!==state?.screen || $('#modal form')?.dataset.action==='name') $('#modal').close()
  if (state?.game && (!game || state.code!==s.code || state.round!==s.round ||
      (state.game.phase==='over' && s.game.phase!=='over'))) {
    $('#modal').close()
    clearInteractions()
    resetVoice()
    clearTable()
  }
  if (s.name!==state?.name || $('#name').textContent!==s.name) {
    $('#name').textContent=s.name
    if (user) user.name=s.name
    else localStorage.setItem('name',s.name)
  }
  if (s.screen!==state?.screen) {
    document.body.dataset.screen=s.screen
    $('#lobby').hidden=!lobby
    $('#waiting').hidden=lobby||game
    if (lobby||game) $('#waiting').replaceChildren()
    $('#table').hidden=!game
    // 牌桌（含结算）优先横屏；离开牌桌释放本局方向限制
    if (s.screen==='game') orientTable(true)
    else if (state?.screen==='game') orientTable(false)
    // 回到大厅即可催一次更新检查（忙碌与空闲判定由更新模块自理）
    if (s.screen==='lobby') nudge()
  }
  if (changed || s.screen!==state?.screen) syncSkin()
  if (!game&&!lobby) waiting(s)
  if (game) updateTable(s,initialSnapshot)
  if (entries.voice && !entries.voice.enabled && s.mode==='private' && state?.code!==s.code) toast('实时语音已暂停')
  state=s
  if (s.game?.phase==='over') refreshEntries()
  syncVoiceChat()
  social.screen(s)
  updateClock()
}

const rules=`<article>
  <h3>血战到底</h3>
  <p>四人共用万、筒、条 108 张牌。东家坐庄，先选三张同花色手牌，四家按随机统一方向交换。然后各选一门定缺，手里有缺门必须先打完。</p>
  <p>轮到你时点选手牌，再点同一张或“出牌”确认。可碰、杠、胡，不能吃。缺门不能碰杠，有缺不能胡。胡牌优先，可一炮多响、抢补杠。三家胡牌或牌墙摸完并处理完响应后结算。</p>
  <h3>本桌积分</h3>
  <p>平胡 1 分，碰碰胡 2 分，七对 4 分，清一色再乘 4。自摸时其他未胡者每家多付 1 分，点炮由出牌者独付。暗杠每家 2 分，补杠每家 1 分，直杠由出牌者付 2 分。已胡玩家不参与后续支付。</p>
  <p>本桌不查叫、不查花猪、不退税，过胡不锁。</p>
  <h3>联机与托管</h3>
  ${onlineRules}
</article>`
document.addEventListener('click', async e=>{
  const button=e.target.closest('button')
  if(!button || button.disabled || button.closest('#voice-chat,#site-banners,#site-table,#site-read') || site.phase==='maintenance') return
  const action=button.dataset.do
  if (site.phase==='preparing' && (newTable.has(action) || button.matches('.invite-seat'))) return toast('准备维护，暂时不能开局或邀约')
  if (state?.game?.phase==='win' && !['exit','leave','close','voice','music','sound','full','trustee'].includes(action)) return
  if(action!=='sound') play()
  switch(action) {
    case 'requestSeat':
      $('#modal').close()
      return send('takeover',{action:'request'})
    case 'friends': return site.defer(()=>social.open())
    case 'account': case 'history': {
      if (!ready) return toast('正在连接，请稍候')
      const active = socket
      try {
        await site.defer(async()=>{
          const panel = await loadAccount()
          if (active!==socket || !ready || state?.screen!=='lobby' || $('#modal').open) return
          const show = action==='account' ? panel.showAccount : panel.showHistory
          show({user,enabled,held:seatHeld,onChange:accountChanged})
        })
      } catch { toast('账号面板加载失败，请重试') }
      break
    }
    case 'sound': audioButton(true); play([440,660]);break
    case 'music': toggleMusic();break
    case 'voice': toggleVoice();break
    case 'settings': soundSettings();break
    case 'interact': case 'target': case 'phrase': case 'prop':
    case 'propTab': case 'sayTab': case 'funTab': case 'classicTab': case 'chatVoice': case 'effects':
      interact(button,state,send)
      break
    case 'variants': selector();break
    case 'roomVariants':
      if (state?.mode==='private' && state.hostSeat===state.seat) selector(true)
      break
    case 'pickVariant': {
      const next=button.dataset.variant
      if (next && next!==variant) send('revariant',{code:state.code,round:state.round,variant:next})
      $('#modal').close()
      break
    }
    case 'select':
      choose(button.dataset.variant)
      syncSkin()
      $('#modal').close()
      break
    case 'rules': dialog(variants[variant].label+' · 玩法',regionalRules[variant]||rules);break
    case 'install': openInstall();break
    case 'full':
      try {
        if(document.fullscreenElement) await document.exitFullscreen()
        else await document.documentElement.requestFullscreen()
      } catch {toast('当前浏览器无法切换全屏')}
      break
    case 'name':
      dialog('修改昵称',`<label for="nickname">牌友看到的名字，最多 12 个字</label>
        <input id="nickname" name="name" maxlength="12" required value="${esc($('#name').textContent)}">
        <div class="warning" role="alert"></div><button class="jade">保存昵称</button>`,'name')
      break
    case 'close': $('#modal').close();break
    case 'join': join();break
    case 'seriesOptions': configureSeries(state);break
    case 'qr': {
      const room = state
      try {
        const { showQr } = await loadQr()
        if (site.phase==='open' && state?.screen==='room' && state.code===room.code && state.round===room.round && !$('#modal').open) {
          const invite = $('.invite').value
          showQr(invite,room.code)
        }
      } catch { toast('二维码加载失败，可复制邀请链接或分享房号') }
      break
    }
    case 'report': {
      const id = state.id
      try {
        const { showReport } = await loadReport()
        if (state?.id===id && state.game?.phase==='over' && state.series && !$('#modal').open) showReport(state)
      } catch { toast('战报暂时无法打开，请重试') }
      break
    }
    case 'fillBots':
      if (canFill(state)) dialog('补齐并开局',`
        <p id="fill-summary" aria-live="polite">${fillSummary(state)}</p>
        <p>按确认时的空位补齐，开局后需等下局再邀请。</p>
        <div class="pair">
          <button type="button" class="ivory" data-do="close">继续等人</button>
          <button type="submit" class="jade">确认开局</button>
        </div>`,'fillBots')
      break
    case 'copy': {
      const input=$('.invite')
      input.select()
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(input.value)
        else if(!document.execCommand('copy')) throw new Error()
        toast('邀请链接已复制')
      } catch {toast('请长按或手动复制链接')}
      break
    }
    case 'exit':
      dialog('离开牌桌',`<p>${state.mode==='practice'?'离开后本局练习将结束。':'离开后由电脑接管，无法重新入座。'}</p>
        <div class="pair"><button type="button" class="ivory" data-do="close">继续游戏</button>
        <button type="button" class="jade" data-do="leave">确认离开</button></div>`)
      break
    case 'create': case 'match': case 'practice': send(action,{variant});break
    case 'cancel': send(action);break
    case 'leave':
      voiceChat?.leave()
      send('leave',{code:state.code,round:state.round,screen:state.screen});break
    case 'trustee': case 'takeover':
      send('trustee',{code:state.code,round:state.round,enabled:action==='trustee' && !state.players[state.seat].trustee})
      break
    case 'again':
      send('again',{code:state.code,round:state.round,ready:!state.players[state.seat].nextReady})
      break
    case 'waitFriends': case 'rematch': send(action,{code:state.code,round:state.round});break
    default:
      if(state?.game && action) tableClick(button, move=>send('act',{id:state.id,action:move}))
  }
})
$('#modal').addEventListener('submit', e=>{
  e.preventDefault()
  const form=e.target, info=Object.fromEntries(new FormData(form))
  if (form.dataset.action==='confirmSeat') return
  if (form.dataset.action==='configureSeries') {
    if (canConfigure(state)) send('configureSeries',{
      code:state.code,round:state.round,length:Number(info.length),seconds:Number(info.seconds)
    })
    $('#modal').close()
    return
  }
  if(form.dataset.action==='fillBots') {
    if(canFill(state)) send('fillBots',{code:state.code,round:state.round})
    $('#modal').close()
    return
  }
  if(form.dataset.action) send(form.dataset.action,info)
})
$('#modal').addEventListener('click', e=>{
  if (e.target!==$('#modal')) return
  const box=e.target.getBoundingClientRect()
  if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom) e.target.close()
})
// Wake only at the next visible second. Recompute from wall time after a hidden tab resumes.
let clock
function updateClock(){
  clearTimeout(clock)
  if (document.hidden) return
  let delay
  if (state?.screen==='queue') {
    const elapsed=Math.max(0,Date.now()-queueStart)
    const seconds=Math.floor(elapsed/1000)
    const text=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
    const digits=$('#digits')
    if (digits.textContent!==text) digits.textContent=text
    delay=1000-elapsed%1000
  }
  if (state?.game) delay=tick()
  if (delay) clock=setTimeout(updateClock,delay)
}
document.addEventListener('visibilitychange',updateClock)
setInterval(heartbeat,15000)
document.addEventListener('click',resumeMusic)
connect()
