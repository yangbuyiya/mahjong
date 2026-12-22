import { esc, icon } from '../ui.js'
import { variants } from '../themes.js'
import { tileName } from '../tiles.js'
import { request } from './request.js'

const modes = {all:'全部',private:'好友房',practice:'人机练习',match:'全球匹配'}
const wins = {zimo:'自摸',hu:'胡牌',qiangganghu:'抢杠胡'}
const localTime = new Intl.DateTimeFormat('zh-CN',{
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
})
const score = n => `<b class="history-score ${n>0?'gain':n<0?'loss':''}">${n>0?'+':''}${n}</b>`

function stats({count,wins,score:net,zimo}) {
  const rate = count ? Math.round(1000*wins/count)/10+'%' : '—'
  return `<div><b>${count}</b>总局数</div>
    <div><b>${rate}</b>胜率</div><div>${score(net)}累计净分</div><div><b>${zimo}</b>自摸次数</div>`
}

function player(p,i,seat) {
  const detail = [
    wins[p.hu] || (p.won?'已胡':'未胡'),
    p.tile!=null ? tileName(p.tile) : '',
    p.label, p.gang ? '杠 '+p.gang+' 次' : '',
  ].filter(Boolean).join(' · ')
  const who = i===seat?'我':p.bot?'电脑':''
  return `<div class="history-player ${i===seat?'mine':''}">
    <i>${'东南西北'[i]}</i>
    <strong><bdi>${esc(p.name)}</bdi>${who?`<small>${who}</small>`:''}</strong>
    <span>${esc(detail)}</span>${score(p.score)}
  </div>`
}

function entry(g) {
  const me = g.players[g.seat]
  const series = g.series ? `第 ${g.series.number} 组 · ${g.series.index}/${g.series.length} 局 · ` : ''
  return `<details class="history-item">
    <summary>
      <span><strong>${variants[g.variant].label}</strong><em>${modes[g.mode]}</em>
        <time datetime="${new Date(g.endedAt).toISOString()}">${localTime.format(g.endedAt)} · 第 ${g.round} 局</time>
      </span>
      <small>${wins[me.hu] || (me.won?'已胡':'未胡')}</small>${score(me.score)}${icon('next')}
    </summary>
    <div class="history-detail">
      <p>${series}${esc(g.reason)}</p>
      ${g.players.map((p,i)=>player(p,i,g.seat)).join('')}
    </div>
  </details>`
}

export function mountHistory(root,expired) {
  root.classList.add('account-history')
  root.innerHTML = `<div class="history-filters" role="group" aria-label="筛选模式">
      ${Object.entries(modes).map(([key,value])=>`<button type="button" data-mode="${key}">${value}</button>`).join('')}
    </div>
    <div class="history-stats"></div>
    <div class="history-list" aria-live="polite"></div>
    <div class="history-foot">
      <small>正分局计为胜局</small>
      <nav aria-label="战绩翻页">
        <button type="button" data-page="prev" disabled>上一页</button>
        <span></span>
        <button type="button" data-page="next" disabled>下一页</button>
      </nav>
    </div>`
  const list = root.querySelector('.history-list')
  const metrics = root.querySelector('.history-stats')
  const prev = root.querySelector('[data-page=prev]')
  const next = root.querySelector('[data-page=next]')
  const pageNo = root.querySelector('nav span')
  const filters = root.querySelectorAll('[data-mode]')
  let pending
  async function load(mode,page) {
    pending?.abort()
    pending = new AbortController()
    const {signal} = pending
    const current = () => !signal.aborted && root.closest('dialog[open]')
    for (const button of filters) button.setAttribute('aria-pressed',String(button.dataset.mode===mode))
    prev.disabled = next.disabled = true
    pageNo.textContent = ''
    metrics.replaceChildren()
    list.innerHTML = '<p>正在读取战绩…</p>'
    try {
      const result = await request('history?mode='+mode+'&page='+page,{signal})
      if (!current()) return
      metrics.innerHTML = stats(result.stats)
      list.innerHTML = result.items.length ? result.items.map(entry).join('') :
        `<p>${mode==='all'?'还没有战绩，登录后完成一局就能在这里查看。':'该模式下还没有已完成的对局。'}</p>`
      list.scrollTop = 0
      const pages = Math.max(1,Math.ceil(result.stats.count/result.pageSize))
      pageNo.textContent = result.page+' / '+pages
      prev.disabled = result.page<=1
      next.disabled = result.page>=pages
      prev.onclick = () => load(mode,result.page-1)
      next.onclick = () => load(mode,result.page+1)
    } catch (error) {
      if (!current()) return
      if (error.status===401) return expired()
      list.innerHTML = `<p>${esc(error.message)} <button type="button">重试</button></p>`
      list.querySelector('button').onclick = () => load(mode,page)
    }
  }
  for (const button of filters) button.onclick = () => load(button.dataset.mode,1)
  load('all',1)
  return () => pending?.abort()
}
