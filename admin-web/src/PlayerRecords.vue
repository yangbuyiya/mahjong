<script setup lang="ts">
import { shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { reasons, time, type Page } from './contracts'
import { penalties, stamp, terms, type BanRecord, type Note } from './operations'
import { useResource } from './useResource'
import Paging from './Paging.vue'

const props = defineProps<{uid:number}>()
const tab = shallowRef<'notes'|'bans'>('notes')
const labels = {...penalties,cancelled:'已取消',lifted:'已解除',expired:'已到期'}
const explain = (key:string) => reasons[key as keyof typeof reasons] || '未记录'
let page = 1
const {data,loading,error,load} = useResource<Page<Note|BanRecord>>(()=>'players/'+tab.value+'?uid='+props.uid+'&page='+page)
function turn(n:number) { page=n; void load(true,true) }
</script>

<template>
  <section class="panel">
    <div class="tabs">
      <button :aria-pressed="tab==='notes'" @click="tab='notes';turn(1)">内部备注</button>
      <button :aria-pressed="tab==='bans'" @click="tab='bans';turn(1)">封禁历史</button>
    </div>
    <div v-if="error" class="empty" role="alert">{{ error }} <ElButton @click="load()">重试</ElButton></div>
    <template v-else-if="data?.items.length">
      <article v-for="item in data.items" :key="item.id">
        <p class="muted">管理员 {{ item.actor }} · {{ time(item.at) }}</p>
        <p v-if="'text' in item" class="note">{{ item.text }}</p>
        <template v-else>
          <p><span :class="['pill',item.status]">{{ labels[item.status] }}</span> {{ terms[item.duration] }} · {{ explain(item.reason) }}</p>
          <p class="muted">生效 {{ stamp(item.startsAt,item.status==='pending'?'本局结束后':'未生效') }} · 到期 {{ item.duration==='permanent'?'永久':stamp(item.expiresAt,'未确定') }}</p>
          <p v-if="item.endedAt" class="muted">结束 {{ time(item.endedAt) }}{{ item.endedBy?' · 管理员 '+item.endedBy:'' }}{{ item.endReason?' · '+explain(item.endReason):'' }}</p>
        </template>
      </article>
      <Paging :data :loading @turn="turn"/>
    </template>
    <div v-else class="empty">{{ loading?'正在读取…':tab==='notes'?'尚无内部备注':'尚无封禁记录' }}</div>
  </section>
</template>

<style scoped>
.tabs {display:flex;gap:24px;padding-inline:var(--pad);border-bottom:1px solid var(--line)}
.tabs button {font-size:16px;font-weight:600;background:none;border:0;border-bottom:2px solid transparent;color:var(--muted);padding:17px 0}
button[aria-pressed=true] {color:var(--green);border-color:currentColor}
article {padding:17px var(--pad);display:grid;gap:7px;border-bottom:1px solid var(--line)}
.note {white-space:pre-wrap;overflow-wrap:anywhere}
</style>
