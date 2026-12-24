<script setup lang="ts">
import { reactive, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { Plus, Search } from '@element-plus/icons-vue'
import { time, type Page } from './contracts'
import { query } from './operations'
import { channelNames, kinds, states, type Notice } from './site'
import { useResource } from './useResource'
import Paging from './Paging.vue'
import AnnouncementEditor from './AnnouncementEditor.vue'

defineProps<{viewer:boolean}>()
const filters = reactive({status:'',kind:''})
const selected = shallowRef<string>()
let applied = {...filters}, page = 1
const {data,loading,error,load,freeze} = useResource<Page<Notice> & {now:number}>(
  () => 'announcements?' + query({...applied,page:String(page)}),true)
function search(next=1) {
  page = next
  void load(true,true)
}
function applyFilters() {
  applied = {...filters}
  search()
}
function open(id?:string) {
  selected.value = id
  freeze(id !== undefined)
  window.scrollTo(0,0)
}
</script>

<template>
  <AnnouncementEditor v-if="selected !== undefined" :id="selected" :viewer @back="open()"/>
  <section v-else class="panel maintenance">
    <div class="panel-head">
      <div><h2>{{ viewer ? '当前公开公告' : '公告列表' }}</h2>
        <p class="muted">北京时间{{ data ? ' · ' + time(data.now) + ' 更新' : '' }}。正式维护期间，玩家只看维护提示。</p>
      </div>
      <ElButton v-if="!viewer" type="primary" :icon="Plus" @click="open('')">新建公告</ElButton>
    </div>
    <form class="controls" @submit.prevent="applyFilters">
      <label v-if="!viewer">公告状态<select v-model="filters.status" aria-label="公告状态">
        <option value="">全部状态</option><option v-for="(name,key) in states" :key :value="key">{{ name }}</option>
      </select></label>
      <label>公告类型<select v-model="filters.kind" aria-label="公告类型">
        <option value="">全部类型</option><option v-for="(name,key) in kinds" :key :value="key">{{ name }}</option>
      </select></label>
      <ElButton native-type="submit" :icon="Search" :disabled="loading">查询</ElButton>
    </form>
    <p v-if="error" class="notice bad" role="alert">{{ error }} 数据可能已过期。<button @click="load()">重试</button></p>
    <table v-if="data?.items.length" aria-label="全服公告">
      <thead><tr><th>公告标题</th><th>类型与版本</th><th>状态</th><th>展示渠道</th><th>开始 / 下架</th><th>操作</th></tr></thead>
      <tbody><tr v-for="item in data.items" :key="item.id">
        <td data-label="公告标题"><strong>{{ item.title }}</strong></td>
        <td data-label="类型与版本"><div>{{ kinds[item.kind] }}<small>第 {{ item.edition }} 版</small></div></td>
        <td data-label="状态"><div>
          <span class="pill" :class="{success:item.status==='live',pending:item.status==='scheduled'}">{{ states[item.status] }}</span>
          <small v-if="!viewer && item.hasDraft && item.status!=='draft'">另有更正草稿</small>
        </div></td>
        <td data-label="展示渠道">{{ channelNames(item) }}</td>
        <td data-label="开始 / 下架"><div>{{ item.startAt ? time(item.startAt) : '未排期' }}
          <small v-if="item.startAt">{{ item.endAt ? time(item.endAt) : '未设下架时间' }}</small>
        </div></td>
        <td data-label="操作"><ElButton @click="open(item.id)">查看详情</ElButton></td>
      </tr></tbody>
    </table>
    <p v-else-if="!error" class="empty">{{ loading ? '正在读取公告…' : '暂无符合条件的公告' }}</p>
    <Paging v-if="data" :data :loading @turn="search"/>
  </section>
</template>

<style scoped>
th:first-child {width:24%}
th:nth-child(5) {width:19%}
th:last-child {width:132px}
.notice {margin:0 var(--pad) var(--pad)}
@media(max-width:720px) {
  .maintenance .controls {grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .controls .el-button {align-self:end}
  .panel-head>div {flex:1 1 155px}
  td strong {min-width:0}
}
</style>
