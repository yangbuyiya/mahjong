import { $ } from '../ui.js'
import { picture, tileName } from '../tiles.js'
import { waitHints } from '../rules/waits.js'

export function showWaits(state, index) {
  const root = $('#waits')
  const waits = index === null ? [] : waitHints(state.game, state.seat, index)
  root.hidden = !waits.length
  if (!waits.length) return root.replaceChildren()
  const onlySelf = state.game.variant === 'hongzhong' ? '仅自摸 · ' : ''
  const total = waits.reduce((sum, t) => sum + t.remaining, 0)
  root.innerHTML = `<span class="listen">听</span><div class="wait-summary">
      <strong>打${tileName(state.game.hand[index])} · 听 ${waits.length} 种</strong>
      <span>${onlySelf}最多 ${total} 张</span>
    </div><div class="wait-tiles">${waits.map(({tile, remaining}) =>
      `<span class="${remaining ? '' : 'exhausted'}"><img src="${picture(tile)}" alt="${tileName(tile)}">×${remaining}</span>`
    ).join('')}</div>`
}
