import { $, icon, lazyPanel, toast } from './ui.js'

// Private messages are separate from table projections and exported reports.
// Keep only this connection's data, even if an optional module is still loading.
export function createSocial(send) {
  const loadPanel = lazyPanel('/friends/panel')
  const loadInbox = lazyPanel('/friends/inbox')
  const entry = $('[data-do=friends]')
  const badge = entry.querySelector('span')
  let uid, screen, round, directory, panel, inbox, deliveries, generation=0
  let names=[], seats=[]
  const act = (action,fields) => send('friend',{action,...fields})

  function pending() {
    const label = $('.pending-invites')
    if (!label) return
    label.textContent = names.length ? '已邀请'+names.join('、')+'，等待回应' : ''
    label.title = label.textContent
  }

  function decorate() {
    // Results are sorted by score. Never use the row's ordinal as a seat.
    for (const row of document.querySelectorAll('#results [data-rank-seat]')) {
      const action = seats.find(item=>item.seat===Number(row.dataset.rankSeat))
      const existing = row.querySelector('.add-seat')
      if (!action) {
        if (existing) existing.parentNode.replaceWith(row.querySelector('strong'))
        continue
      }
      const name = row.querySelector('strong')
      const button = existing ?? document.createElement('button')
      button.type='button'
      button.className='add-seat'
      button.title='添加'+name.textContent+'为好友'
      button.setAttribute('aria-label',button.title)
      button.innerHTML=icon('addFriend')
      button.onclick=()=>act('addSeat',{id:action.id})
      if (!existing) {
        const wrapper=document.createElement('span')
        wrapper.className='rank-friend'
        name.replaceWith(wrapper)
        wrapper.append(name,button)
      }
    }
  }

  function clearInbox() {
    deliveries=undefined
    inbox?.dispose()
    inbox=undefined
  }
  async function deliver(message,received=Date.now()) {
    if (!message.items.length) return clearInbox()
    deliveries={message,received}
    try {
      const mod=await loadInbox()
      if (deliveries?.message!==message) return
      inbox ??= mod.createInbox($('#invitations'),act)
      inbox.update(message,received)
    } catch {
      if (deliveries?.message===message) toast('邀约加载失败，点「好友」重试')
    }
  }
  function reset() {
    generation++
    clearInbox()
    panel?.dispose()
    panel=directory=uid=screen=round=undefined
    names=[]
    seats=[]
    pending()
    decorate()
    badge.textContent=''
    badge.hidden=entry.hidden=true
    entry.removeAttribute('aria-label')
  }
  return {
    reset,
    clearInbox,
    identify(id) {
      reset()
      uid=id
      entry.hidden=!uid
    },
    screen(s) {
      if (screen!==s.screen || round!==s.round) {
        generation++
        names=[]
        seats=[]
        clearInbox()
        panel?.dispose()
        panel=undefined
      }
      screen=s.screen
      round=s.round
      if (screen==='room') pending()
      if (s.game?.phase==='over' && seats.length) decorate()
    },
    async open() {
      if (!uid || !directory) return toast('正在连接，请稍候')
      if (deliveries && !inbox) deliver(deliveries.message,deliveries.received)
      const current=generation
      try {
        const { showFriends }=await loadPanel()
        if (current!==generation || $('#modal').open) return
        panel?.dispose()
        panel=showFriends({uid,act,room:screen==='room',onClose:()=>{panel=undefined}},directory)
      } catch {
        if (current===generation) toast('好友面板加载失败，请重试')
      }
    },
    receive(message) {
      if (message.type==='roomInvites' && screen==='room') {
        names=message.names
        pending()
      }
      if (!uid) return
      switch (message.type) {
        case 'friends': {
          directory=message
          const n=message.incoming.length
          badge.textContent=n>99?'99+':String(n)
          badge.hidden=!n
          entry.setAttribute('aria-label',n?'好友，'+n+' 条待处理申请':'好友')
          panel?.update(message)
          break
        }
        case 'friendSeats':
          seats=message.items
          decorate()
          break
        case 'invitations':
          if (screen==='lobby') return deliver(message)
          break
        case 'friendResult':
          if (!panel?.result(message) && message.action!=='find' && message.message) toast(message.message)
          break
        case 'friendNotice':
          toast(message.message)
          break
      }
    },
  }
}
