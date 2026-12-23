<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, shallowRef, watchPostEffect } from 'vue'
import { ArrowLeft, Bell, Close, Coin, DataAnalysis, Document, Expand, Grid, Memo, Message, Microphone, Monitor, Setting, SwitchButton, Tools, User, UserFilled } from '@element-plus/icons-vue'
import { roles, type Member } from './contracts'
import { version } from '../package.json'
import Overview from './Overview.vue'
import AdminList from './AdminList.vue'
import Audit from './Audit.vue'
import { navigationKey, requestId, type Area, type Location, type Target } from './operations'
import OperationList from './OperationList.vue'
import PlayerDetail from './PlayerDetail.vue'
import RoomDetail from './RoomDetail.vue'
import GameDetail from './GameDetail.vue'
import Database from './Database.vue'
import Mail from './Mail.vue'
import Announcements from './Announcements.vue'
import ServiceMode from './ServiceMode.vue'
import Monitoring from './Monitoring.vue'
import Voice from './Voice.vue'
import Settings from './Settings.vue'

const props = defineProps<{ member: Member; message: string; signingOut: boolean }>()
const emit = defineEmits<{ logout: []; revoked: [] }>()
const section = shallowRef(location.hash.slice(1))
const expanded = shallowRef(false)
const sections = computed(() => [
  { key: 'overview', name: '数据概览', icon: DataAnalysis, allowed: true },
  { key: 'players', name: '玩家管理', icon: User, allowed: true },
  { key: 'rooms', name: '房间管理', icon: Grid, allowed: true },
  { key: 'games', name: '战绩管理', icon: Memo, allowed: true },
  { key: 'announcements', name: '全服公告', icon: Bell, allowed: true },
  { key: 'serviceMode', name: '全服维护', icon: Tools, allowed: true },
  { key: 'monitoring', name: '系统监控', icon: Monitor, allowed: true },
  { key: 'voice', name: '语音管理', icon: Microphone, allowed: true },
  { key: 'database', name: '数据库管理', icon: Coin, allowed: props.member.role === 'super' },
  { key: 'mail', name: '邮件管理', icon: Message, allowed: props.member.role === 'super' },
  { key: 'settings', name: '系统设置', icon: Setting, allowed: props.member.role === 'super' },
  { key: 'admins', name: '管理员授权', icon: UserFilled, allowed: props.member.role === 'super' },
  { key: 'audit', name: '操作日志', icon: Document, allowed: props.member.role !== 'viewer' },
].filter(item => item.allowed))
const active = computed(() => sections.value.find(item => item.key === section.value) || sections.value[0])
const menu = shallowRef<HTMLElement>()
const trigger = shallowRef<HTMLButtonElement>()
watchPostEffect(() => {
  const link = menu.value?.querySelector<HTMLAnchorElement>('a[href="#'+active.value.key+'"]')
  if (expanded.value) link?.focus({preventScroll:true})
  link?.scrollIntoView({block:'nearest'})
})
function collapse() {
  if (!expanded.value) return
  expanded.value = false
  trigger.value?.focus({preventScroll:true})
}
// Store only random keys in browser history. Filters, room identifiers and
// snapshots belong to the current authenticated workspace.
const pages = new Map<string,Location>()
const page = shallowRef<Location>()
const details = {players:PlayerDetail,rooms:RoomDetail,games:GameDetail}
function navigate() {
  section.value = location.hash.slice(1)
  if (active.value.key !== section.value) history.replaceState(null, '', '#' + active.value.key)
  const area = active.value.key
  page.value = undefined
  if (Object.hasOwn(details,area)) {
    const saved = pages.get(history.state?.key)
    if (saved?.area === area) page.value = saved
    else {
      const key = requestId()
      page.value = {key,area:area as Area}
      pages.set(key,page.value)
      history.replaceState({key},'',location.href)
    }
  }
  collapse()
  window.scrollTo(0, 0)
}
function open(target: Target) {
  const key = requestId()
  pages.set(key,{...target,key,back:true})
  history.pushState({key},'','#'+target.area)
  navigate()
}
function select(key: string) {
  history.pushState(null,'','#'+key)
  navigate()
}
function back() { history.back() }
provide(navigationKey,{member:props.member,open,back})
onMounted(() => { navigate(); window.addEventListener('popstate', navigate) })
onUnmounted(() => window.removeEventListener('popstate', navigate))
</script>

<template>
  <div class="workspace" :class="{ expanded }" @keydown.esc="collapse">
    <aside id="rail">
      <div class="rail-panel">
        <div class="brand">
          <img src="/art/logo.webp" width="48" height="48" alt="">
          <div><strong>川湘麻将</strong><span>运营管理中心</span></div>
          <button class="mobile icon-button" aria-label="关闭导航" @click="collapse"><Close/></button>
        </div>
        <nav ref="menu" aria-label="后台管理">
          <a v-for="item in sections" :key="item.key" :href="'#'+item.key"
            :aria-current="item.key === active.key ? 'page' : undefined" @click.prevent="select(item.key)">
            <component :is="item.icon" aria-hidden="true"/>{{ item.name }}
          </a>
        </nav>
        <div class="rail-foot">
          <svg class="mountains" viewBox="0 0 256 278" fill="none" aria-hidden="true">
            <circle cx="173" cy="94" r="33" fill="#ebc783" opacity=".75"/>
            <path d="M-35 52 25 103 38 98 95 141 134 107 144 113 202 74 229 95 269 76V281H-35" fill="#3a7362"/>
            <path d="M-16 133 48 95 85 131 127 162 168 134 207 118 267 147V281H-16" fill="#296154"/>
            <path d="M-20 173 44 151 97 181 119 180 155 169 193 145 267 120V281H-20" fill="#1b5048"/>
            <path d="M-20 147 21 160 43 175 100 190 139 194 193 176 253 134 267 128V281H-20" fill="#113f37"/>
            <path d="M-4 159 37 180 87 195 110 207 145 200 189 219 258 198M-2 182 57 201 92 220 146 212 182 230 258 205M197 126h63M135 118h82M32 101h73M23 93h33" stroke="#e6bd77" opacity=".5"/>
            <path d="m64 44 8-1 6 4 3-7 6-3M83 55l6-1 4 3 3-5 6-1" stroke="#e6bd77" stroke-linecap="round"/>
          </svg>
          <span>内部管理 · v{{ version }}</span>
        </div>
      </div>
    </aside>
    <button v-if="expanded" class="scrim" aria-label="收起导航" @click="collapse"></button>
    <div class="main">
      <header>
        <button ref="trigger" class="mobile icon-button" :aria-expanded="expanded" aria-label="打开导航" aria-controls="rail" @click="expanded = true"><Expand/></button>
        <h1>{{ active.name }}</h1>
        <div class="who">
          <div class="avatar">{{ Array.from(member.name)[0] }}</div>
          <div class="who-name"><strong>{{ member.name }}</strong><small>{{ roles[member.role] }}</small></div>
          <button class="icon-button logout" :disabled="signingOut" aria-label="退出登录" title="退出登录" @click="emit('logout')">
            <SwitchButton aria-hidden="true"/><span>退出登录</span>
          </button>
        </div>
      </header>
      <main>
        <p v-if="message" class="notice bad" role="alert">{{ message }}</p>
        <button v-if="page?.back" class="back" @click="back"><ArrowLeft aria-hidden="true"/>返回</button>
        <Overview v-if="active.key === 'overview' && !signingOut" :super-admin="member.role === 'super'"/>
        <Announcements v-else-if="active.key === 'announcements' && !signingOut" :viewer="member.role === 'viewer'"/>
        <ServiceMode v-else-if="active.key === 'serviceMode' && !signingOut" :super-admin="member.role === 'super'"/>
        <Monitoring v-else-if="active.key === 'monitoring' && !signingOut"/>
        <Voice v-else-if="active.key === 'voice' && !signingOut" :super-admin="member.role === 'super'"/>
        <Settings v-else-if="active.key === 'settings' && !signingOut"/>
        <Database v-else-if="active.key === 'database' && !signingOut"/>
        <Mail v-else-if="active.key === 'mail' && !signingOut"/>
        <AdminList v-else-if="active.key === 'admins'" :member @revoked="emit('revoked')"/>
        <Audit v-else-if="active.key === 'audit'" :member/>
        <component v-else-if="page?.detail" :is="details[page.area]" :key="page.key" :target="page.detail"/>
        <OperationList v-else-if="page" :key="page.key" :location="page" @remember="Object.assign(page, $event)"/>
      </main>
    </div>
  </div>
</template>

<style scoped>
.workspace {--rail:226px; --bar-height:76px; position:relative; min-height:100vh}
/* The rail spans the document. Only its controls follow the viewport. */
aside {width:var(--rail); position:absolute; z-index:4; inset:0 auto 0 0; background:#113f37; color:#f8f3df}
.rail-panel {position:sticky; top:0; height:100vh; height:100dvh; display:flex; flex-direction:column; overflow:auto; background:linear-gradient(165deg,#104c40,#0d3b33 65%)}
.brand {flex:none; margin:28px auto 20px; padding-inline:10px}
.brand span {color:#d7c59d}
nav {margin:8px 16px; padding-top:24px; border-top:1px solid #ffffff21; display:grid; gap:6px; min-height:100px; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin}
nav a {display:flex; align-items:center; gap:14px; padding:11px 18px; color:#d1e3db; font-size:15px; border-radius:9px; text-decoration:none; font-weight:500; letter-spacing:.5px}
nav svg {width:19px;height:19px}
nav a:hover {background:#ffffff0f}
nav a:focus-visible {outline-offset:-3px}
nav a[aria-current] {background:#fbefc719; color:#ffe2a8; font-weight:600; box-shadow:inset 3px 0 #dcb16a}
.rail-foot {position:relative; overflow:hidden; flex:1 0 64px}
.mountains {position:absolute; bottom:0; width:100%; height:auto}
.rail-foot::before {content:'';position:absolute;z-index:1;inset:0 0 auto;height:18px;background:linear-gradient(#0d3b33,transparent)}
.rail-foot span {position:absolute; bottom:20px; left:0; right:0; text-align:center; font-size:12px; color:#c9dcd5; letter-spacing:1px}
.main {margin-left:var(--rail)}
.main > header {position:sticky; top:0; z-index:2; height:var(--bar-height); padding-inline:var(--inset); display:flex; align-items:center; gap:8px; border-bottom:1px solid var(--line); background:#fff}
h1 {font-size:21px; letter-spacing:.5px}
.who {min-width:0; margin-left:auto; display:flex; align-items:center; gap:11px}
.avatar {display:grid; place-items:center; width:36px; height:36px; background:#e1efe7; color:#12604e; border-radius:50%; flex:none; font-weight:650; font-size:16px}
.who-name {display:grid; gap:2px; min-width:0}
.who-name strong {text-overflow:ellipsis; overflow:hidden; white-space:nowrap}
.who-name small {font-size:12px; color:var(--muted)}
.logout {margin-left:10px; width:auto; gap:7px; padding:0 8px; font-size:13px; color:var(--muted)}
.logout svg {width:17px}
main {padding:24px var(--inset) 42px; max-width:1560px; margin:auto}
main :deep(:is(a,button,input,select,textarea,[tabindex])) {scroll-margin-top:calc(var(--bar-height) + 8px)}
.back {display:flex;gap:5px;align-items:center;border:none;background:none;color:var(--green);padding:4px 0;margin-bottom:12px;font-weight:600}
.back svg {width:15px}
.mobile,.scrim {display:none}
@media(max-height:870px){
  .brand {margin-block:16px 10px}
  nav {padding-top:12px; gap:3px}
  nav a {padding-block:9px}
}
@media(max-width:1180px){.workspace{--rail:196px}}
@media(max-width:960px){
  .workspace {--rail:248px; --bar-height:68px}
  aside {display:none; position:fixed}
  .mobile {display:flex}
  .brand .mobile {margin-left:12px; color:inherit}
  .expanded aside {display:block}
  .scrim {display:block;position:fixed;inset:0;z-index:3;width:100%;height:100%;border:0;background:#081e1d55}
  .main {margin-left:0}
  header .mobile {margin-left:-8px}
  main {padding-top:18px}
}
@media(max-width:610px){
  .workspace {--bar-height:64px}
  h1 {font-size:17px; flex:none}
  .who {gap:8px}
  .who-name {max-width:25vw;font-size:13px}
  .avatar,.logout span{display:none}
  .logout {margin:0 -7px 0 0; padding:0 9px}
}
</style>
