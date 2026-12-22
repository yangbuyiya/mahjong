import { esc } from '../ui.js'
import { picture, tileName } from '../tiles.js'

const winds = '东南西北'
const label = { hu:'胡牌', zimo:'自摸', qiangganghu:'抢杠胡' }

export function showPanel(panel, win, names, animate) {
  const { winners, deltas, type, tile, from } = win
  const multi = winners.length > 1
  const title = multi ? '一炮多响' : tile === null ? '起手自摸' : label[type]
  const name = i => `<span class="win-player"><b>${winds[i]}</b><span>${esc(names[i])}</span></span>`
  const source = from === null ? '' : `<div class="win-source">
    ${name(from)}<span>${type === 'qiangganghu' ? '被抢杠' : '点炮'}</span></div>`
  const scores = deltas.map((n,i) => `<span class="${n>0?'won':n<0?'paid':''}">
    ${winds[i]}<b>${n>0?'+':''}${n}</b></span>`).join('')
  panel.innerHTML = `<div class="win-stage" aria-hidden="true"></div>
    <section class="win-banner">
      <div class="win-heading">
        ${tile === null ? '' : `<div class="win-tile"><img src="${picture(tile)}" alt="">${tileName(tile)}</div>`}
        <div class="win-main">
          <strong class="win-title">${title}</strong>
          ${multi && type==='qiangganghu' ? '<span class="win-rob">抢杠胡</span>' : ''}
          <div class="win-players">${winners.map(name).join('')}</div>
          ${source}
        </div>
      </div>
      <div class="win-scores" aria-label="本次得分变化">${scores}</div>
    </section>`
  panel.classList.toggle('animated',animate)
  panel.hidden = false
}

export function repaintTile(panel, tile) {
  const img = panel.querySelector('.win-tile img')
  if (img && tile != null) img.src = picture(tile)
}
