import { $, dialog, esc } from '../ui.js'
import { variants } from '../themes.js'

const titles = {hu:'胡牌王', zimo:'自摸王', gang:'杠牌高手'}
const points = n => n > 0 ? '+' + n : String(n)
const score = n => `<b class="report-score ${n>0?'gain':n<0?'loss':''}">${points(n)}</b>`
let attempt = 0

function loadPoster() {
  const suffix = attempt ? '?retry='+attempt : ''
  return import('./poster.js'+suffix).catch(error => {
    attempt++
    throw error
  })
}

// Rank by total, keeping equal scores tied. A seat and a nickname can both change owners.
function standings(members, self) {
  const best = Object.keys(titles).map(key => [key,Math.max(0,...members.map(p => p[key]))])
  const sorted = [...members].sort((a,b) => b.total-a.total)
  let rank = 0
  return sorted.map((p,i) => {
    if (!i || p.total !== sorted[i-1].total) rank = i+1
    const twins = members.filter(other => other.name === p.name)
    const suffix = twins.length > 1 ? ' · ' + (twins.indexOf(p)+1) : ''
    const status = [p.id===self?'我':'',p.bot?'电脑':'',p.active?'':'已离桌'].filter(Boolean).join(' · ')
    const awards = best.filter(([key,n]) => n>0 && p[key]===n).map(([key]) => titles[key])
    return {rank, id:p.id, name:p.name+suffix, status, awards,
      hu:p.hu, zimo:p.zimo, gang:p.gang, total:p.total}
  })
}

function ranking(rows) {
  return `<table class="report-ranks">
    <thead><tr><th>排名</th><th>牌友</th><th>胡牌</th><th>自摸</th><th>杠牌</th><th>总分</th></tr></thead>
    <tbody>${rows.map(p => `<tr data-member="${p.id}" data-place="${p.rank}">
      <td><i>${p.rank}</i></td>
      <th scope="row"><bdi>${esc(p.name)}</bdi>${p.status ? `<small>${p.status}</small>` : ''}
        ${p.awards.length ? `<div>${p.awards.map(a => `<span class="report-award">${a}</span>`).join('')}</div>` : ''}
      </th>
      <td>${p.hu}</td><td>${p.zimo}</td><td>${p.gang}</td><td>${score(p.total)}</td>
    </tr>`).join('')}</tbody>
  </table>`
}

function history(rounds, rows) {
  const names = new Map(rows.map(p => [p.id,p.name]))
  return rounds.map(({round,variant,scores}) => `<section class="report-round">
    <h3>第 ${round} 局<span>${variants[variant].label}</span></h3>
    <div>${scores.map(({id,score:n},seat) => `<div data-member="${id}">
      <i>${'东南西北'[seat]}</i><bdi>${esc(names.get(id))}</bdi>${score(n)}
    </div>`).join('')}</div>
  </section>`).join('')
}

function setupViews(model) {
  const modal = $('#modal')
  const report = modal.querySelector('.series-report')
  const tabs = report.querySelectorAll('[data-report-view]')
  const save = report.querySelector('[data-report-save]')
  const back = report.querySelector('[data-report-back]')
  const download = report.querySelector('[data-report-download]')
  const note = report.querySelector('[role=status]')
  let page = 'ranking', url
  function show(view) {
    const preview = view === 'picture'
    if (!preview) page = view
    for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.reportView===view))
    for (const panel of report.querySelectorAll('[data-report-panel]')) {
      panel.hidden = panel.dataset.reportPanel !== view
    }
    report.querySelector('.report-tabs').hidden = preview
    back.hidden = download.hidden = !preview
    save.hidden = preview
    note.textContent = preview ? '可长按图片保存' : view==='ranking' ? '胡牌次数含自摸' : '按房间局次排列'
  }
  for (const tab of tabs) tab.onclick = () => show(tab.dataset.reportView)
  back.onclick = () => show(page)
  save.onclick = async () => {
    if (url) return show('picture')
    save.disabled = true
    note.textContent = '正在生成图片…'
    try {
      const { makePoster } = await loadPoster()
      if (!modal.open || !report.isConnected) return
      const blob = await makePoster(model)
      if (!modal.open || !report.isConnected) return
      url = URL.createObjectURL(blob)
      report.querySelector('img').src = download.href = url
      show('picture')
    } catch {
      note.textContent = '图片生成失败，请重试'
    } finally {
      save.disabled = false
    }
  }
  function cleanup() {
    // A queued close event can belong to the previous dialog.
    if (modal.open && report.isConnected) return
    modal.removeEventListener('close',cleanup)
    if (url) URL.revokeObjectURL(url)
    report.remove()
  }
  modal.addEventListener('close',cleanup)
  show(page)
}

export function showReport(s) {
  const {series} = s
  if (!series?.history?.length || s.game?.phase!=='over' || $('#modal').open) return
  const rows = standings(series.members,s.players[s.seat].memberId)
  const title = series.finished ? '好友总战报' : '好友战报'
  const progress = `第 ${series.number} 组 · 已赛 ${series.history.length} / ${series.length} 局`
  dialog(`<span class="game-logo" aria-hidden="true"></span>
    <span>${title}<small>${progress}</small></span>`, `
    <div class="series-report">
      <div class="report-tabs" role="group" aria-label="战报内容">
        <button type="button" data-report-view="ranking">本组排名</button>
        <button type="button" data-report-view="history">逐局分差</button>
      </div>
      <div data-report-panel="ranking">${ranking(rows)}</div>
      <div data-report-panel="history" hidden>${history(series.history,rows)}</div>
      <div data-report-panel="picture" hidden><img alt="川湘麻将 · ${title}"></div>
      <div class="report-actions">
        <button type="button" data-report-back hidden>返回战报</button>
        <span role="status"></span>
        <button type="button" class="jade" data-report-save>生成战报图</button>
        <a data-report-download download="川湘麻将-第${series.number}组-${series.history.length}局.png" hidden>下载图片</a>
      </div>
    </div>`)
  setupViews({rows,title,progress,spring:document.body.dataset.skin==='spring'})
}
