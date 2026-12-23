import { esc, icon } from '../ui.js'
import { variants } from '../themes.js'

// An invitation never takes focus or dismisses an existing dialog. Each button
// is bound to one invitation, even when another card is withdrawn mid-tap.
export function createInbox(container,act) {
  const cards=new Map()
  let timer
  function drop(id) {
    cards.get(id).el.remove()
    cards.delete(id)
  }
  function tick() {
    clearTimeout(timer)
    let delay=Infinity
    for (const [id,card] of cards) {
      const left=card.until-Date.now()
      if (left<=0) { drop(id); continue }
      const seconds=Math.ceil(left/1000)
      card.clock.textContent=seconds+' 秒'
      delay=Math.min(delay,left-1000*(seconds-1))
    }
    container.hidden=!cards.size
    if (cards.size && !document.hidden) timer=setTimeout(tick,delay)
  }
  function create(item) {
    const el=document.createElement('section')
    const {region,label}=variants[item.variant]
    el.className='invitation'
    el.innerHTML=`<div class="invite-from">${icon('friends')}<strong>${esc(item.name)}</strong> 邀你打牌 <span></span></div>
      <p>${region} · ${label} · ${item.length} 局 · ${item.seconds} 秒 · <b></b></p>
      <div><button data-social="decline">婉拒</button><button data-social="accept">立即加入</button></div>`
    const card={el,count:el.querySelector('b'),clock:el.querySelector('span')}
    el.onclick=e=>{
      const b=e.target.closest('button')
      if (!b || cards.get(item.id)!==card) return
      if (Date.now()>=card.until) return tick()
      act(b.dataset.social,{id:item.id})
    }
    container.append(el)
    cards.set(item.id,card)
    return card
  }
  document.addEventListener('visibilitychange',tick)
  return {
    update({now,items},received) {
      const current=new Set(items.map(i=>i.id))
      for (const id of cards.keys()) if (!current.has(id)) drop(id)
      for (const item of items) {
        const card=cards.get(item.id) ?? create(item)
        card.until=received+item.expiresAt-now
        card.count.textContent=item.count+'/4 人'
      }
      tick()
    },
    dispose() {
      document.removeEventListener('visibilitychange',tick)
      clearTimeout(timer)
      cards.clear()
      container.replaceChildren()
      container.hidden=true
    },
  }
}
