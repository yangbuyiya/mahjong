<script setup lang="ts">
import { onMounted, onUnmounted, provide, shallowRef } from 'vue'
import type { Member, Session, State } from './contracts'
import { createClient, apiKey, errorText, RequestError } from './api'
import Entry from './Entry.vue'
import Workspace from './Workspace.vue'

const mode = shallowRef<State | 'pending' | 'retry'>('pending')
const member = shallowRef<Member | null>(null)
const message = shallowRef('')
const signingOut = shallowRef(false)
const changes = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('mj-admin-auth') : null
const client = createClient(() => clear('会话已失效，请重新登录。'))
provide(apiKey, client.request)
let generation = 0
let checkTimer: number | undefined

function clear(note = '') {
  generation++
  client.reset()
  member.value = null
  mode.value = 'login'
  message.value = note
  window.clearInterval(checkTimer)
  signingOut.value = false
  history.replaceState(null, '', location.pathname)
}
function accept(session: Session, fresh = false) {
  generation++
  client.reset(session.csrf)
  member.value = session.user
  message.value = ''
  if (fresh) changes?.postMessage('changed')
  // Revocation must also reach idle lists, even while no data is refreshing.
  checkTimer = window.setInterval(checkSession, 15000)
}
async function checkSession() {
  if (!member.value || document.hidden || signingOut.value) return
  const start = generation
  try {
    const { user } = await client.request<Session>('me')
    if (generation === start && (user.uid !== member.value.uid || user.role !== member.value.role)) {
      clear('管理员身份已变化，请重新登录。')
    }
  } catch { /* The client invalidates on 401/403. A network error can be retried. */ }
}
async function restore(note = '') {
  const start = ++generation
  mode.value = 'pending'
  message.value = note
  try {
    const { state } = await client.request<{state: State}>('status')
    if (start !== generation) return
    if (state === 'login' && !note) {
      try {
        const session = await client.request<Session>('me')
        if (start === generation) accept(session)
        return
      } catch (error) {
        if (!(error instanceof RequestError && error.status === 401)) throw error
      }
    }
    if (start === generation) mode.value = state
  } catch (error) {
    if (start === generation) {
      message.value = errorText(error)
      mode.value = 'retry'
    }
  }
}
async function logout() {
  if (signingOut.value) return
  signingOut.value = true
  const start = generation
  try {
    await client.request('logout', { body: {} })
    if (start === generation) {
      clear('已退出后台。')
      changes?.postMessage('changed')
    }
  } catch {
    if (start === generation) {
      signingOut.value = false
      message.value = '未能退出，请检查网络后重试。'
    }
  }
}
function hide() {
  client.reset()
  generation++
  member.value = null
  mode.value = 'pending'
  message.value = ''
  signingOut.value = false
  window.clearInterval(checkTimer)
}
function returned(event: PageTransitionEvent) {
  if (event.persisted) void restore()
}
onMounted(() => {
  if (changes) changes.onmessage = () => { hide(); void restore() }
  document.addEventListener('visibilitychange', checkSession)
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', returned)
  void restore()
})
onUnmounted(() => {
  hide()
  changes?.close()
  document.removeEventListener('visibilitychange', checkSession)
  window.removeEventListener('pagehide', hide)
  window.removeEventListener('pageshow', returned)
})
</script>

<template>
  <Workspace v-if="member" :member :message :signing-out @logout="logout" @revoked="clear('角色已变更，请重新登录。')" />
  <Entry v-else :key="mode" :mode :message @login="accept($event, true)" @reload="restore" />
</template>
