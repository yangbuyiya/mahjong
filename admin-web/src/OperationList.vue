<script setup lang="ts">
import { computed, onUnmounted, reactive, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { Download, RefreshRight, Search } from '@element-plus/icons-vue'
import { time, type Page } from './contracts'
import {
  modes, penalties, query, roomStates, stamp, statuses, useNavigation, variants,
  type Field, type Filters, type GamesPage, type Location, type Operation, type Player, type Room,
} from './operations'
import { useResource } from './useResource'
import Paging from './Paging.vue'
import ActionDialog from './ActionDialog.vue'

const props = defineProps<{ location:Location }>()
const emit = defineEmits<{ remember:[options:Partial<Location>] }>()
const {member,open} = useNavigation()
const {area} = props.location
const canExport = area === 'games' && member.role === 'super'
const titles = {players:'注册玩家',rooms:'实时房间',games:'已结算牌局'}
const descriptions = {
  players:'按完整编号或昵称查找。相同昵称请核对编号和脱敏邮箱。',
  rooms:'含离线保座和恢复中的房间。仅有真人在线的房间计入概览。',
  games:'按北京时间结算日期查询，每局一条。仅收录开局时有注册玩家的牌局，纯游客局只计入概览。',
}
const uid = {key:'uid',label:'玩家编号',hint:'完整编号'}
const variant = {key:'variant',label:'玩法',options:variants}
const mode = {key:'mode',label:'模式',options:modes}
const fields: Field[] = {
  players:[uid,{key:'name',label:'昵称',hint:'昵称关键词'},
    {key:'status',label:'在线状态',options:statuses},{key:'ban',label:'封禁状态',options:penalties}],
  rooms:[{key:'code',label:'房号',hint:'六位房号'},variant,mode,{key:'status',label:'房间状态',options:roomStates},
    {key:'abnormal',label:'异常标记',options:{'1':'有异常','0':'无异常'}}],
  games:[uid,{key:'from',label:'开始日期'},{key:'to',label:'结束日期'},variant,mode],
}[area]
const blank = Object.fromEntries(fields.map(f=>[f.key,'']))
const submitted = shallowRef<Filters>({...blank,...props.location.filters})
const filters = reactive<Filters>({...submitted.value,...props.location.draft})
const invalid = shallowRef('')
const message = shallowRef('')
const operation = shallowRef<Operation>()
let page = props.location.page || 1
let snapshot = props.location.snapshot || ''
let objectUrl: string | undefined
const {data,error,loading,load} = useResource<GamesPage | Page<Player> | (Page<Room>&{generatedAt:number})>(
  () => area+'?'+query({...submitted.value,page:String(page),snapshot}),area==='rooms')
const rooms = computed(() => area==='rooms' ? data.value as Page<Room>&{generatedAt:number} : undefined)
const players = computed(() => area==='players' ? data.value as Page<Player> : undefined)
const games = computed(() => area==='games' ? data.value as GamesPage : undefined)
const changed = computed(() => fields.some(({key})=>filters[key]!==submitted.value[key]))
const exportIssue = computed(() => {
  const {from,to} = submitted.value
  if (changed.value) return '筛选有变动，请先查询。'
  if (!from || !to) return '导出前请选择结算起止日期并查询，最多 31 天、5,000 局。'
  if (Date.parse(to)-Date.parse(from)>30*86400000 || (games.value?.total ?? 0)>5000) return '请缩小范围至 31 天内且不超过 5,000 局。'
  if (!games.value?.total || games.value.progress || error.value) return '当前没有可导出的记录。'
  return ''
})
function remember() {
  emit('remember',{page,filters:submitted.value,draft:{...filters},snapshot:games.value?.snapshot?.toString() || snapshot})
}
function detail(values: Filters) {
  remember()
  open({area,detail:values})
}
function turn(next: number) {
  page = next
  snapshot = games.value?.snapshot?.toString() || snapshot
  remember()
  void load(true,true)
}
function search() {
  if (filters.to && filters.from > filters.to) {
    invalid.value = '结束日期不能早于开始日期。'
    return
  }
  invalid.value = ''
  message.value = ''
  page = 1
  snapshot = ''
  submitted.value = {...filters}
  emit('remember',{page,filters:submitted.value,draft:{...filters},snapshot})
  return load(true,true)
}
function reset() { Object.assign(filters,blank); void search() }
function prepare(): Operation|undefined {
  if (!games.value || exportIssue.value) return
  const {from,to,variant,mode,uid} = submitted.value
  return {
    path:'games/export',label:'导出 CSV',
    params:{...submitted.value,snapshot:String(games.value.snapshot),total:String(games.value.total)},
    target:[['结算日期',from+' 至 '+to],['玩家编号',uid||'全部'],['玩法',variants[variant as keyof typeof variants]||'全部'],
      ['模式',modes[mode as keyof typeof modes]||'全部'],['导出范围',games.value.total+' 局，含全部分页']],
    warning:'仅包含结算时间、分类、局次与四家结果。文件不包含昵称、账号编号、邮箱及房号。',
  }
}
async function recheck() { await search(); return prepare() }
function release() {
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = undefined
}
function download({file}:{file?:Blob}) {
  if (!file) return
  release()
  const anchor = document.createElement('a')
  objectUrl = URL.createObjectURL(file)
  anchor.href = objectUrl
  anchor.download = 'mahjong-'+submitted.value.from+'-'+submitted.value.to+'.csv'
  anchor.click()
  message.value = '已生成 CSV 并发起下载，请在浏览器下载列表核对。'
  operation.value = undefined
}
onUnmounted(release)
</script>

<template>
  <section class="panel records">
    <div class="panel-head">
      <div><h2>{{ titles[area] }}</h2><p class="muted">{{ descriptions[area] }}</p></div>
      <ElButton v-if="canExport" :icon="Download" :disabled="loading || !!exportIssue" @click="operation=prepare()">导出 CSV</ElButton>
      <ElButton v-if="area==='rooms'" :icon="RefreshRight" :loading @click="load()">刷新</ElButton>
    </div>
    <form class="filters" autocomplete="off" @submit.prevent="search">
      <label v-for="f in fields" :key="f.key" :class="{date:f.key==='from'||f.key==='to'}">{{ f.label }}
        <select v-if="f.options" v-model="filters[f.key]" :aria-label="f.label">
          <option value="">全部</option><option v-for="(title,code) in f.options" :key="code" :value="code">{{ title }}</option>
        </select>
        <input v-else-if="f.key==='from' || f.key==='to'" type="date" v-model="filters[f.key]" :aria-label="f.label">
        <input v-else v-model.trim="filters[f.key]" :aria-label="f.label" :placeholder="f.hint"
          :inputmode="f.key==='name' ? 'text' : 'numeric'" :pattern="f.key==='uid'?'[1-9][0-9]{0,15}':f.key==='code'?'[0-9]{6}':undefined">
      </label>
      <div><ElButton type="primary" native-type="submit" :icon="Search" :loading>查询</ElButton><ElButton :disabled="loading" @click="reset">重置</ElButton></div>
    </form>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="invalid" class="notice bad" role="alert">{{ invalid }}</p>
    <p class="caption" v-if="rooms">{{ time(rooms.generatedAt) }} 更新 · 前台每 5 秒刷新</p>
    <p class="caption" v-if="canExport && exportIssue">{{ exportIssue }}</p>
    <div v-if="error" class="notice bad" role="alert">{{ error }} {{ rooms ? '当前数据可能已过期。' : '' }}
      <ElButton link type="primary" @click="load()">重试</ElButton>
    </div>
    <div v-if="games?.progress" class="empty" role="status">正在补录旧战绩 · {{ games.progress.processed }} / {{ games.progress.total }}
      <ElButton :loading @click="load()">重新检查</ElButton>
    </div>
    <template v-else-if="data?.items.length">
      <table :aria-label="titles[area]">
        <template v-if="players">
          <thead><tr><th>玩家编号</th><th>昵称</th><th>邮箱</th><th>在线状态</th><th>所在房间</th><th>封禁状态</th><th>操作</th></tr></thead>
          <tbody><tr v-for="p in players.items" :key="p.uid">
            <td data-label="玩家编号">{{ p.uid }}</td><td data-label="昵称"><strong>{{ p.name }}</strong></td>
            <td data-label="邮箱">{{ p.email }}</td>
            <td data-label="在线状态"><span :class="['pill',{success:p.status!=='offline'}]">{{ statuses[p.status] }}</span></td>
            <td data-label="所在房间">{{ p.room?.code || '—' }}{{ p.reserved ? ' · 保座' : '' }}</td>
            <td data-label="封禁状态"><span :class="['pill',p.ban?.status]">{{ penalties[p.ban?.status || 'none'] }}</span></td>
            <td data-label="操作"><ElButton link type="primary" @click="detail({uid:String(p.uid)})">查看详情</ElButton></td>
          </tr></tbody>
        </template>
        <template v-if="rooms">
          <thead><tr><th>房号</th><th>玩法</th><th>模式</th><th>真人在线</th><th>局次</th><th>房间状态</th><th>异常标记</th><th>操作</th></tr></thead>
          <tbody><tr v-for="r in rooms.items" :key="r.instance">
            <td data-label="房号"><strong>{{ r.code }}</strong></td><td data-label="玩法">{{ variants[r.variant] }}</td>
            <td data-label="模式">{{ modes[r.mode] }}</td>
            <td data-label="真人在线">{{ r.online }} / {{ r.humans }}{{ r.active ? ' · 活跃' : '' }}</td>
            <td data-label="局次">{{ r.series ? r.series.index+' / '+r.series.length : r.round }}</td>
            <td data-label="房间状态">{{ roomStates[r.status] }}</td>
            <td data-label="异常标记"><span :class="r.abnormal.length?'negative':'muted'">{{ r.abnormal.join('、') || '—' }}</span></td>
            <td data-label="操作"><ElButton link type="primary" @click="detail({code:r.code,instance:r.instance})">查看详情</ElButton></td>
          </tr></tbody>
        </template>
        <template v-if="games">
          <thead><tr><th>对局编号</th><th>结算时间</th><th>玩法</th><th>模式</th><th>局次</th><th>结束原因</th><th>操作</th></tr></thead>
          <tbody><tr v-for="g in games.items" :key="g.id">
            <td data-label="对局编号"><strong>{{ g.id }}</strong></td><td data-label="结算时间">{{ stamp(g.endedAt,'未记录') }}</td>
            <td data-label="玩法">{{ g.variant ? variants[g.variant] : '未记录' }}</td>
            <td data-label="模式">{{ g.mode ? modes[g.mode] : '未记录' }}</td>
            <td data-label="局次">{{ g.round ?? '未记录' }}</td>
            <td data-label="结束原因">{{ g.reason || '未记录' }}<span class="pill pending" v-if="g.anomaly">记录异常</span></td>
            <td data-label="操作"><ElButton link type="primary" @click="detail({...submitted,id:String(g.id),snapshot:String(games.snapshot)})">查看详情</ElButton></td>
          </tr></tbody>
        </template>
      </table>
      <Paging :data :loading @turn="turn"/>
    </template>
    <div v-else-if="!error" class="empty" role="status">
      {{ loading ? '正在查询…' : '没有符合条件的记录' }}
      <ElButton v-if="!loading && page>1" @click="turn(1)">回到第一页</ElButton>
    </div>
  </section>
  <ActionDialog v-if="operation" :action="operation" :recheck @close="operation=undefined" @done="download"/>
</template>

<style scoped>
.filters {display:flex;align-items:flex-end;flex-wrap:wrap;gap:15px;padding:0 var(--pad) var(--pad)}
.filters :deep(.el-button) {height:40px}
label {flex:1 1 115px;max-width:230px;font-size:13px}
.date {flex-basis:155px}
input,select {width:100%;font-size:14px}
.notice,.caption {margin:0 var(--pad) 16px}
.caption {font-size:13px;color:var(--muted)}
@media(max-width:720px){
 .filters {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
 .filters>div {grid-column:1/-1;display:flex}
 .filters>div :deep(.el-button) {flex:1}
 label {max-width:none}
 label:first-child:nth-last-child(6) {grid-column:1/-1}
 input,select {padding-inline:6px}
 .panel-head {flex-wrap:wrap}
}
</style>
