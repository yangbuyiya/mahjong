import { $, dialog, esc, icon, toast } from '../ui.js'
import { request } from './request.js'
import { mountHistory } from './history.js'

// Remember the resend delay across dialog changes, but never persist form data.
const cooldowns = new Map()
const actions = {login:'登录',register:'注册',reset:'重置密码'}
const messages = {login:'已登录',register:'注册成功，已登录',reset:'密码已重置，请用新密码登录',logout:'已退出登录'}
const viewButton = (key,text) => `<button type="button" data-account-view="${key}">${text}</button>`

function authFields(view) {
  const reset = view==='reset', login = view==='login'
  return `<div class="account-tabs">
    ${reset ? viewButton('login','返回登录') : viewButton('login','登录') + viewButton('register','注册')}
  </div>
  ${login ? '' : `<p class="account-note">${reset ? '请用注册时的邮箱验证身份。重置后，所有设备都需要重新登录。'
      : '忘记密码时只能通过注册邮箱找回，请使用常用邮箱。'}</p>`}
  <div class="account-fields">
    <label>邮箱<input type="email" name="email" autocomplete="username" autocapitalize="none"
      placeholder="请输入${reset?'注册时的':''}邮箱" required maxlength="254"></label>
    ${view==='register'?'<label>昵称<input name="name" autocomplete="nickname" placeholder="最多 12 个字" maxlength="12" required></label>':''}
    <label>${reset?'新密码':'密码'}<input type="password" name="password" autocomplete="${login?'current':'new'}-password"
      required minlength="10" maxlength="128" placeholder="10 至 128 个字符"></label>
    ${login ? '' : `<div class="account-verify"><label for="account-code">邮箱验证码</label>
      <div><input id="account-code" name="code" inputmode="numeric" autocomplete="one-time-code"
        pattern="[0-9]{6}" maxlength="6" placeholder="6 位数字" required>
        <button type="button" data-account-code>发送验证码</button>
      </div></div>`}
  </div>
  <div class="account-feedback" role="status" aria-live="polite">${login?'其他设备正在打牌时，登录后可选择是否接管。':''}</div>
  <div class="account-submit">
    <button class="jade" type="submit" data-account-submit>${actions[view]}</button>
    ${login ? viewButton('reset','忘记密码？') : ''}
  </div>`
}

function accountCard(user,held) {
  return `<div class="account-card">
    <strong>${esc(user.name)}</strong><span class="account-uid">玩家编号 ${user.uid}</span>
    <span class="account-email">${esc(user.email)}</span>
  </div>
  <div class="account-feedback" role="status"></div>
  <div class="account-submit">
    ${held?'<button type="button" class="jade" data-do="requestSeat">申请接管牌局</button>':''}
    <button type="button" class="jade" data-account-view="history">${icon('log')}查看历史战绩</button>
    <button type="button" data-account-logout>退出登录</button>
  </div>`
}

function panel({user,enabled,onChange,held}, initial) {
  const modal = $('#modal')
  if (modal.open) return
  dialog('<span class="game-logo" aria-hidden="true"></span><span class="account-title"></span>',
    '<div class="account-panel"></div>')
  const root = modal.querySelector('.account-panel')
  const form = root.closest('form')
  const title = modal.querySelector('.account-title')
  const dismiss = modal.querySelector('.close')
  const open = () => modal.open && root.isConnected
  const find = selector => root.querySelector(selector)
  let view, timer, busy = false, disposeHistory
  const controller = new AbortController()

  // An identity change must finish before the player can enter a table.
  function guard(event) {
    if (!open() || !dismiss.disabled) return
    if (event.type==='cancel') event.preventDefault()
    else if (event.target===modal) event.stopImmediatePropagation()
  }
  modal.addEventListener('cancel',guard)
  modal.addEventListener('click',guard,true)
  function close() {
    if (open()) return // A queued close event may be for an older dialog.
    modal.removeEventListener('close',close)
    modal.removeEventListener('cancel',guard)
    modal.removeEventListener('click',guard,true)
    clearTimeout(timer)
    if (document.body.dataset.screen==='maintenance') controller.abort()
    disposeHistory?.()
    form.remove()
    title.remove()
  }
  modal.addEventListener('close',close)

  function feedback(message,error = false) {
    const status = find('.account-feedback')
    status.textContent = message
    status.classList.toggle('error',error)
  }
  function key() {
    return view+'/'+form.elements.email.value.trim().toLowerCase()
  }
  function refreshCode() {
    clearTimeout(timer)
    const send = find('[data-account-code]')
    if (!send || !open()) return
    const remaining = (cooldowns.get(key()) || 0)-Date.now()
    send.disabled = busy || remaining>0
    send.textContent = remaining>0 ? Math.ceil(remaining/1000)+' 秒后重发' : '发送验证码'
    if (remaining>0) timer = setTimeout(refreshCode,Math.min(remaining,1000))
  }
  function render(next) {
    const email = form.elements.email?.value || ''
    clearTimeout(timer)
    view = next
    root.dataset.view = next
    title.textContent = next==='history'?'历史战绩':next==='profile'?'个人中心':next==='reset'?'重置密码':'牌友账号'
    if (!enabled) {
      root.innerHTML = `<p class="account-message">当前服务器未开启账号和历史战绩服务。<br>你仍可作为游客玩牌，查看本桌战报。</p>
        <button type="button" class="jade" data-do="close">返回大厅</button>`
    } else if (next==='history' && !user) {
      root.innerHTML = `<p class="account-message">登录后可在不同设备上查看自己的战绩。<br>游客对局不会计入账号。</p>
        <div class="account-submit"><button type="button" class="jade" data-account-view="login">登录账号</button>
        ${viewButton('register','注册账号')}</div>`
    } else if (next==='history') {
      disposeHistory = mountHistory(root,() => {
        modal.close()
        toast('登录已过期，请重新登录')
        onChange()
      })
    } else if (next==='profile') {
      root.innerHTML = accountCard(user,held)
    } else {
      root.innerHTML = authFields(next)
      form.elements.email.value = email
      for (const button of root.querySelectorAll('.account-tabs button')) {
        button.setAttribute('aria-pressed',String(button.dataset.accountView===view))
      }
      if (find('[data-account-code]')) {
        form.elements.email.oninput = () => {
          form.elements.code.value = ''
          feedback('')
          refreshCode()
        }
        refreshCode()
      }
    }
    root.scrollTop = 0
  }

  async function submit(action) {
    if (busy) return
    const data = Object.fromEntries(new FormData(form))
    if (data.email) data.email = data.email.trim()
    if (data.name) {
      data.name = data.name.trim()
      if (!data.name && action!=='code') return feedback('请输入昵称',true)
    }
    const sending = action==='code'
    if (sending && !form.elements.email.reportValidity()) return
    const sent = sending && key()
    busy = true
    dismiss.disabled = !sending
    for (const control of form.elements) control.disabled = true
    feedback(sending?'正在发送验证码…':'正在处理…')
    try {
      await request(action,{body:sending ? {email:data.email,purpose:view} : data,signal:controller.signal})
      if (sending) {
        cooldowns.set(sent,Date.now()+60000)
        setTimeout(() => cooldowns.delete(sent),60000)
        if (open()) feedback('验证码已发送，10 分钟内有效')
      } else if (open()) {
        modal.close()
        toast(messages[action])
        onChange()
      }
    } catch (error) {
      if (open()) feedback(error.message,true)
    } finally {
      busy = false
      if (open()) {
        dismiss.disabled = false
        for (const control of form.elements) control.disabled = false
        refreshCode()
      }
    }
  }
  form.onsubmit = event => {
    event.preventDefault()
    event.stopPropagation()
    if (Object.hasOwn(actions,view)) submit(view)
  }
  root.addEventListener('click',event => {
    const button = event.target.closest('button')
    if (!button || button.disabled || busy) return
    const next = button.dataset.accountView
    if (next && next!==view) render(next)
    else if (button.hasAttribute('data-account-code')) submit('code')
    else if (button.hasAttribute('data-account-logout')) submit('logout')
  })
  render(initial)
}

export function showAccount(options) {
  panel(options,options.user?'profile':'login')
}
export function showHistory(options) {
  panel(options,'history')
}
