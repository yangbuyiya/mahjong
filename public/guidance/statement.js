import { dialog, esc } from '../ui.js'
import { picture, tileName } from '../tiles.js'

const winds = '东南西北'
const actions = { zimo:'自摸', hu:'点炮胡', qiangganghu:'抢杠胡', gang:'明杠', anGang:'暗杠', buGang:'补杠' }
const tileImg = (tile, cls = '') => `<img class="${cls}" alt="${tileName(tile)}" src="${picture(tile)}">`

function winnerRow(w, name) {
  const tiles = w.melds.map(({type,tile}) => {
    const group = type === 'chi' ? [tile,tile+1,tile+2] : Array(type === 'peng' ? 3 : 4).fill(tile)
    return group.map((t,i) => tileImg(t,i ? 'open' : 'open start')).join('')
  }).join('') + w.hand.map((t,i) => tileImg(t, i === w.hand.length-1 && w.tile != null ? 'winning' : '')).join('')
  return `<section class="winner"><div class="winner-title"><b>${name(w.seat)}</b>
      <strong>${actions[w.type]} · ${w.tile == null ? '起手' : tileName(w.tile)}</strong></div>
    <div class="winning-hand">${tiles}</div>
    <small>${esc(w.label)} · 基础 ${w.base} 分${w.multiplier>1 ? ' × '+w.multiplier : ''}</small>
  </section>`
}

function formula(t, variant) {
  if (t.type !== 'zimo' && t.type !== 'hu' && t.type !== 'qiangganghu') return ''
  const base = `基础 ${t.base}`
  if (variant === 'changsha') return `${base} × ${t.multiplier}（中 ${t.hits} 鸟）`
  if (variant === 'hongzhong') return `${base} + 鸟分 ${t.bonus}`
  return base + (t.multiplier > 1 ? ' × '+t.multiplier : '') + (t.bonus ? ' + 自摸 '+t.bonus : '')
}

export function showStatement({game, players, seat}) {
  const { winners, transfers } = game.statement
  const name = i => winds[i]+'家 · '+(i === seat ? '我' : esc(players[i].name))
  const score = game.players[seat].score
  dialog('结算明细', `<div class="statement">
    <div class="net">我的本局得分 <b>${score>0?'+':''}${score}</b></div>
    ${winners.map(w => winnerRow(w,name)).join('') || '<p>本局无人胡牌</p>'}
    <h3>逐笔收付 <small>共 ${transfers.length} 笔</small></h3>
    ${transfers.map(t => `<div class="transfer">
      <span>${name(t.from)} → ${name(t.to)}</span><b>${t.amount} 分</b>
      <small>${actions[t.type]}${t.tile == null?'':' · '+tileName(t.tile)}　${formula(t,game.variant)}</small>
    </div>`).join('') || '<p>本局没有分数变化</p>'}
  </div>`)
}
