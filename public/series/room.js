import { dialog, esc, icon } from '../ui.js'

// Keep optional dialogs off the lobby request path. A failed module fetch needs a fresh URL.
function onDemand(name) {
  let pending, attempt = 0
  return () => {
    if (pending) return pending
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = '/series/'+name+'.css'
    const styles = new Promise((resolve, reject) => {
      link.onload = resolve
      link.onerror = reject
      document.head.append(link)
    })
    const retry = attempt ? '?retry='+attempt : ''
    pending = Promise.all([import('./'+name+'.js'+retry), styles]).then(([panel]) => panel)
      .catch(error => {
        link.remove()
        pending = null
        attempt++
        throw error
      })
    return pending
  }
}
export const loadQr = onDemand('qr')
export const loadReport = onDemand('report')

export function canConfigure(s) {
  return !!s?.series && s.mode === 'private' && s.hostSeat === s.seat &&
    (s.screen === 'room' && s.series.index === 1 ||
     s.game?.phase === 'over' && s.series.finished && !s.players.some(p => p.nextReady))
}

export function agreement(s) {
  if (!s.series) return ''
  const { finished, next } = s.series
  const { length, seconds } = finished ? next : s.series
  const text = `${finished ? '下组' : '本组'} ${length} 局 · 出牌 ${seconds} 秒`
  return canConfigure(s)
    ? `<button class="agreement" data-do="seriesOptions" aria-haspopup="dialog">${text}<b>${icon('edit')}设置</b></button>`
    : `<span class="agreement">${text}</span>`
}

function field(name, title, options, current, unit) {
  return `<fieldset><legend>${title}</legend><div>${options.map(n =>
    `<label><input type="radio" name="${name}" value="${n}" ${current===n ? 'checked' : ''}>
      <span>${n} ${unit}</span></label>`).join('')}</div></fieldset>`
}

export function configureSeries(s) {
  if (!canConfigure(s)) return
  const {length, seconds} = s.series.finished ? s.series.next : s.series
  dialog(s.series.finished ? '约下一组' : '约局设置', `
    ${field('length','每组局数',[1,4,8,16],length,'局')}
    ${field('seconds','每次出牌时间',[10,15,20,30],seconds,'秒')}
    <p>按原玩法计分，每组结束生成总战报。<br>换牌、定缺和吃碰胡的时间不变。</p>
    <button class="jade" type="submit">确认设置</button>`,'configureSeries')
}

export function totalFor(series, memberId) {
  const score = series.members.find(m => m.id === memberId)?.total ?? 0
  return score > 0 ? '+'+score : String(score)
}

export function seriesLog(s) {
  const series = s.series
  if (!series) return ''
  const scores = s.players.map((p,i) => `<div>
    <span>${'东南西北'[i]} · ${i===s.seat?'我':esc(p.name)}</span>
    <b>${totalFor(series,p.memberId)}</b></div>`).join('')
  return `<section class="series-log">
    <h3>第 ${series.number} 组 · ${series.index}/${series.length} 局 · 出牌 ${series.seconds} 秒</h3>
    <small>本组累计 · 只统计已结束的牌局</small>
    <div>${scores}</div></section>`
}

export function inviteHint(invite) {
  const host = new URL(invite).hostname
  if (/^(?:localhost$|127\.|\[::1\]$)/.test(host)) return '此链接仅本机可用，请改用局域网地址'
  if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return '请连接同一局域网后扫码'
  return '把二维码或链接发给朋友，打开后确认入座'
}

export function inviteBox(invite) {
  return `<div class="invite-box">
      <input class="invite" readonly value="${esc(invite)}" aria-label="邀请链接">
      <button class="ivory" data-do="qr" aria-haspopup="dialog">
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM14 13v4h4v4h4M21 13v3M13 20v2"/>
        </svg>扫码邀请
      </button>
    </div><small>${inviteHint(invite)}</small>`
}
