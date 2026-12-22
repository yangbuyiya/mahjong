import { $, dialog, esc, icon, play, toast } from './ui.js'
import { chatEnabled, preparePhrase, sayPhrase, toggleChatVoice } from './voice.js'
import { propIcon, throwProp, clearProps } from './props.js'
import { sayings, recorded, classic, fun } from './sayings.js'

const funEntries = Object.entries(fun)
const pageSize = 6
const pageCount = Math.ceil(funEntries.length / pageSize)

const props = { egg: '扔鸡蛋', tomato: '扔西红柿', flower: '送鲜花' }
const winds = '东南西北'
const seat = i => $('#seats .seat[data-seat="' + i + '"]')
let effects = localStorage.getItem('effects') !== 'off'
let target, cooldown = 0

function switches() {
  const toggle = (id, label, on) =>
    `<button type="button" data-do="${id}" aria-pressed="${on}"><i></i>${label}</button>`
  return toggle('chatVoice','语录声音',chatEnabled()) + toggle('effects','道具动画',effects)
}

function showPanel(s, tab, page = 0) {
  const panel = $('#modal')
  const throwing = tab === 'props'
  const opponents = [1, 2, 3].map(d => (s.seat + d) % 4)
  if (!opponents.includes(target) || !s.players[target].online) {
    target = opponents.find(i => s.players[i].online)
  }
  const isFun = tab === 'fun'
  const entries = isFun ? funEntries.slice(page*pageSize, (page+1)*pageSize)
    : Object.entries(tab === 'classic' ? classic : recorded)
  const phrases = entries.map(([key, text]) =>
    `<button type="button" data-do="phrase" data-key="${key}">${icon('voice')}${text}</button>`).join('')
  const pager = isFun ? `<div class="phrase-pages">
    <button type="button" data-do="funTab" data-page="${(page + pageCount - 1) % pageCount}">上一页</button>
    <span role="status">原音 · ${page + 1} / ${pageCount}</span>
    <button type="button" data-do="funTab" data-page="${(page + 1) % pageCount}">下一页</button>
  </div>` : ''
  const people = opponents.map(i => {
    const p = s.players[i]
    return `<button type="button" data-do="target" data-seat="${i}" aria-pressed="${target === i}" ${p.online?'':'disabled'}>
      <b>${winds[i]}</b><span>${esc(p.name)}</span></button>`
  }).join('')
  const items = Object.entries(props).map(([key, text]) =>
    `<button type="button" data-do="prop" data-key="${key}" ${target === undefined?'disabled':''}>
      <span>${propIcon(key)}</span>${text}</button>`).join('')
  const panelBody = `<div class="interaction">
    <div class="talk-tabs">
      <button type="button" data-do="sayTab" aria-pressed="${tab === 'sayings'}">原声语录</button>
      <button type="button" data-do="funTab" aria-pressed="${isFun}">趣味语录</button>
      <button type="button" data-do="classicTab" aria-pressed="${tab === 'classic'}">经典语录</button>
      <button type="button" data-do="propTab" aria-pressed="${throwing}">送道具</button>
    </div>
    ${throwing ? '<div class="targets">'+people+'</div><div class="gifts">'+items+'</div>' :
      '<div class="sayings">'+phrases+'</div>'+pager}
    <div class="talk-prefs">${switches()}</div>
    <div class="talk-tip" role="status">${localStorage.getItem('voice') === 'off' ? '语音总开关已关闭，仅显示文字' : '每 3 秒可互动一次'}</div>
  </div>`
  if (panel.open && panel.querySelector('.interaction')) {
    panel.querySelector('form').innerHTML = panelBody
  } else {
    dialog('牌桌互动', panelBody)
  }
}

export function interact(button, s, send) {
  if (!s?.game || s.game.phase === 'over') return
  const {do:action, seat:pos, key} = button.dataset
  if (action === 'interact') {
    target = Number(pos)
    if (!s.players[target]?.online) return toast('这位牌友已离线')
    return showPanel(s, target === s.seat ? 'sayings' : 'props')
  }
  if (action === 'target') target = Number(pos)
  if (action === 'sayTab') return showPanel(s, 'sayings')
  if (action === 'funTab') return showPanel(s, 'fun', Number(button.dataset.page || 0))
  if (action === 'classicTab') return showPanel(s, 'classic')
  if (action === 'propTab' || action === 'target') return showPanel(s, 'props')
  if (action === 'chatVoice' || action === 'effects') {
    if (action === 'chatVoice') toggleChatVoice()
    else {
      effects = !effects
      localStorage.setItem('effects', effects ? 'on' : 'off')
      if (!effects) clearProps()
    }
    button.setAttribute('aria-pressed', String(action === 'chatVoice' ? chatEnabled() : effects))
    return
  }
  if (Date.now() < cooldown) {
    $('.talk-tip').textContent = '休息一下，' + Math.ceil((cooldown-Date.now())/1000) + ' 秒后再发'
    return
  }
  const request = { code: s.code, round: s.round, kind: action, key }
  if (action === 'prop') {
    if (!s.players[target]?.online) {
      $('.talk-tip').textContent = '这位牌友已离线，请选择其他牌友'
      return
    }
    request.target = target
  }
  $('#modal').close()
  if (action === 'phrase') preparePhrase(key)
  send('interact', request)
}

function bubble(from, text) {
  const owner = seat(from)
  if (!owner) return
  const box = owner.getBoundingClientRect()
  const layer = $('#table')
  layer.querySelector('.talk-bubble[data-seat="' + from + '"]')?.remove()
  const el = document.createElement('div')
  el.className = 'talk-bubble'
  el.dataset.seat = from
  el.setAttribute('role','status')
  el.textContent = text
  layer.insertBefore(el, $('#controls'))
  const below = box.top < el.offsetHeight + 14
  const x = box.left + box.width/2
  const left = Math.max(8, Math.min(x - el.offsetWidth/2, layer.clientWidth-el.offsetWidth-8))
  el.style.left = left + 'px'
  el.style.top = (below ? box.bottom+10 : box.top-el.offsetHeight-10) + 'px'
  el.style.setProperty('--tip', Math.max(14, Math.min(x-left,el.offsetWidth-14))+'px')
  el.classList.toggle('below', below)
  setTimeout(() => el.remove(), 2450)
}

export function hearInteraction(msg, s) {
  if (!s?.game || ['win','over'].includes(s.game.phase) || msg.code !== s.code || document.hidden) return
  if (msg.from === s.seat) cooldown = Date.now() + 3000
  if (msg.kind === 'phrase' && Object.hasOwn(sayings,msg.key)) {
    bubble(msg.from, sayings[msg.key])
    sayPhrase(msg.key)
  } else if (msg.kind === 'prop' && effects && Object.hasOwn(props,msg.key)) {
    const wind = i => seat(i)?.querySelector('.wind')
    throwProp(msg.key, wind(msg.from), wind(msg.target), () => {
      if (msg.key === 'flower') play([784,988,1175],.17)
      else play(msg.key === 'egg' ? [232,140] : [155,95],.11)
    })
  } else if (msg.kind === 'prop' && !effects && msg.from === s.seat) toast('已送出，本机动画已关闭')
}
export function clearInteractions() {
  document.querySelectorAll('.talk-bubble').forEach(el => el.remove())
  clearProps()
  if ($('#modal').open && $('#modal .interaction')) $('#modal').close()
}
window.addEventListener('resize', () => {
  document.querySelectorAll('.talk-bubble').forEach(el => el.remove())
})
document.addEventListener('visibilitychange', () => { if (document.hidden) clearInteractions() })
