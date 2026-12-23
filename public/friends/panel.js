import { $, dialog, esc, icon } from '../ui.js'

const button=(action,label,attrs='',kind='')=>
  `<button type="button" data-social="${action}" class="${kind}" ${attrs}>${label}</button>`
const target=p=>'data-target="'+p.uid+'"'
const mark=(p,detail,actions)=>`<div class="pal" data-pal="${p.uid}">
  <span class="pal-avatar" aria-hidden="true">${esc([...p.name][0])}</span>
  <span class="pal-info"><strong>${esc(p.name)}</strong><span>${detail} · ${p.uid}</span></span>
  <div class="pal-actions">${actions}</div></div>`
const empty=message=>`<div class="pal-empty">${icon('friends')}<p>${message}</p></div>`
const relation={self:'这是我',friend:'已是好友',incoming:'待确认',outgoing:'已申请',blocked:'已拉黑'}
const labels={remove:'删除好友',block:'拉黑',unblock:'解除拉黑'}
const confirmation={
  remove:'删除后双方将不再是好友，再次添加需要对方同意。',
  block:'拉黑后将解除好友关系，双方都无法发送申请和邀请。',
  unblock:'解除后可以再次申请，原好友关系不会自动恢复。',
}

// This module and its stylesheet are loaded only after opening the directory.
export function showFriends({uid,room,act,onClose},initial) {
  dialog(icon('friends')+(room?'邀请好友':'我的好友'),`<section class="pals">
    <div class="pal-top"><span>我的编号 <b>${uid}</b></span>
    ${room?'<span>邀请 30 秒有效 · 不占座</span>':button('settings','接收邀请','role="switch"')}</div>
    ${room?'':`<nav aria-label="好友功能" class="pal-tabs">${['好友','添加','申请','黑名单'].map((text,index)=>
      button('tab',text+'<span></span>','data-page="'+index+'"')).join('')}</nav>`}
    <div class="pal-search" hidden>
      <input type="text" aria-label="玩家编号" inputmode="numeric" placeholder="输入完整玩家编号" maxlength="16" autocomplete="off">
      <button type="submit" class="pal-primary">查找</button>
    </div>
    <div class="pal-list"></div>
    <div class="pal-message" role="status"></div>
    </section>`)
  const modal=$('#modal'),root=$('.pals'),form=root.closest('form')
  const list=root.querySelector('.pal-list'),search=root.querySelector('.pal-search')
  const input=search.querySelector('input'),hint=root.querySelector('.pal-message')
  const prefs=root.querySelector('[data-social=settings]')
  let data=initial, tab=0, found, confirming, managing, lookup, disposed=false
  const open=()=>!disposed && modal.open && root.isConnected

  function feedback(text,error=false) {
    hint.textContent=text
    hint.classList.toggle('error',error)
  }
  function contact(p) {
    if (managing===p.uid) return mark(p,'好友',
      button('remove','删除',target(p),'pal-danger')+button('block','拉黑',target(p),'pal-danger')+button('back','取消'))
    const active=p.status==='在线'
    const detail='<span class="pal-status" data-active="'+active+'">'+esc(p.status)+'</span>'
    const actions=room
      ?button('invite',p.available?'邀请':'暂不可邀',target(p)+(p.available?'':' disabled'),'pal-primary')
      :button('manage','管理',target(p))
    return mark(p,detail,actions)
  }
  function searchResult() {
    if (!found) return empty('向朋友获取「我的编号」即可查找')
    const p=found
    let actions='',detail=relation[p.relation] || '玩家'
    if (p.relation==='none') actions=button('request','加好友',target(p),'pal-primary')
    if (p.relation==='incoming') actions=button('tab','查看申请','data-page="2"')
    if (p.relation==='blocked') actions=button('unblock','解除拉黑',target(p))
    return mark(p,detail,actions)
  }
  function requests() {
    if (!data.incoming.length && !data.outgoing.length) return empty('暂无好友申请')
    return data.incoming.map(p=>{
      const id='data-id="'+esc(p.id)+'"'
      return mark(p,'想加你为好友',button('block','拉黑',target(p),'pal-danger')+
        button('reject','拒绝',id)+button('approve','同意',id,'pal-primary'))
    }).join('')+data.outgoing.map(p=>mark(p,'等待对方确认','')).join('')
  }
  function render() {
    if (!open()) return
    if (prefs) prefs.setAttribute('aria-checked',data.enabled)
    root.querySelectorAll('.pal-tabs button').forEach((b,i)=>{
      b.setAttribute('aria-pressed',tab===i)
      const n=i===0?data.friends.length:i===2?data.incoming.length:0
      b.querySelector('span').textContent=n?' '+n:''
    })
    search.hidden=tab!==1 || !!confirming
    if (confirming) {
      const {action,person}=confirming
      list.innerHTML=`<div class="pal-confirm"><strong>${labels[action]} · ${esc(person.name)}</strong>
        <p>${confirmation[action]}</p>${button('back','取消')}${button('confirm','确认'+labels[action],'','pal-danger')}</div>`
    } else if (tab===0) {
      const sorted=[...data.friends].sort((a,b)=>Number(b.available)-Number(a.available)||
        Number(a.status==='离线')-Number(b.status==='离线'))
      list.innerHTML=sorted.map(contact).join('') || (room?empty('暂无好友，可先用二维码或链接邀请朋友'):
        empty('还没有好友')+button('tab','按编号添加好友','data-page="1"','pal-primary'))
    } else if (tab===1) list.innerHTML=searchResult()
    else if (tab===2) list.innerHTML=requests()
    else list.innerHTML=data.blocked.map(p=>mark(p,'已拉黑',button('unblock','解除',target(p)))).join('') || empty('黑名单为空')
  }

  function submit(e) {
    e.preventDefault()
    if (!open() || search.hidden) return
    const value=input.value.trim()
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return feedback('请输入完整的数字编号',true)
    lookup=Number(value)
    feedback('正在查找…')
    act('find',{target:lookup})
  }
  input.oninput=()=>{lookup=found=undefined;feedback('');render()}
  root.onclick=e=>{
    const b=e.target.closest('button[data-social]')
    if (!open() || !b || b.disabled) return
    const {social:action,target,id,page}=b.dataset
    const other=Number(target)
    feedback('')
    if (action==='tab') {
      tab=Number(page)
      confirming=managing=found=lookup=undefined
      input.value=''
      render()
      list.scrollTop=0
      if (tab===1) input.focus()
      return
    }
    if (action==='back') confirming=managing=undefined
    else if (action==='manage') managing=other
    else if (Object.hasOwn(labels,action)) {
      const person=[...data.friends,...data.incoming,...data.blocked,found].find(p=>p?.uid===other)
      if (person) confirming={action,person}
    } else if (action==='confirm') {
      act(confirming.action,{target:confirming.person.uid})
      confirming=managing=undefined
    } else if (action==='settings') act(action,{enabled:!data.enabled})
    else if (action==='approve' || action==='reject') act(action,{id})
    else if (action==='request' || action==='invite') act(action,{target:other})
    else return
    render()
  }
  function dispose() {
    if (disposed) return
    disposed=true
    modal.removeEventListener('close',close)
    form.remove()
    if (modal.open && modal.querySelector('form')===null) modal.close()
    onClose()
  }
  function close() { if (!modal.open || !root.isConnected) dispose() }
  modal.addEventListener('close',close)
  form.onsubmit=submit
  render()
  return {
    dispose,
    update(next) {
      if (!open()) return
      data=next
      if (found) {
        const key=['friends','incoming','outgoing','blocked'].find(key=>data[key].some(p=>p.uid===found.uid))
        if (key) found={...data[key].find(p=>p.uid===found.uid),relation:key==='friends'?'friend':key}
        else if (!['self','none'].includes(found.relation)) found=undefined
      }
      render()
    },
    result(response) {
      if (!open()) return false
      const {ok,action,message,player}=response
      if (action==='find') {
        if (!lookup || tab!==1 || (ok && player.uid!==lookup)) return true
        found=player
        lookup=undefined
        render()
      }
      if (action==='invite' && ok) {
        modal.close()
        return false
      }
      feedback(message || '',!ok)
      return true
    },
  }
}
