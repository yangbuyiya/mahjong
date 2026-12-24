<script setup lang="ts">
import { computed, onUnmounted, reactive, watch } from 'vue'
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { time } from './contracts'
import { useMaintenance, elapsed, inProgress } from './useMaintenance'
import { addresses, modes, outcome, purposes, states, tone, type Mail, type MailEvent } from './mail'
import TestRecipient from './TestRecipient.vue'
import MailStats from './MailStats.vue'
import Paging from './Paging.vue'
import MaintenanceDialog from './MaintenanceDialog.vue'

let days = 1
const {data,list,tracked,action,loading,pending,error,message,issue,refresh,search,turn,review,submit} =
  useMaintenance<Mail, MailEvent>(() => 'mail?days=' + days, 'mail/events',
    state => Object.values(state.latest).some(event => event && inProgress(event)) ||
      Object.values(state.stats).some(stat => stat.pending))
const filters = reactive({from:'',to:'',purpose:'',status:''})
const config = computed(() => data.value?.config)
const checks = ['normal','fresh'] as const
const wait = reactive({check:0,test:0})
let timer: number | undefined
watch(data, state => {
  window.clearInterval(timer)
  if (!state) return
  const {limits} = state
  const start = Date.now()
  function tick() {
    const seconds = Math.floor((Date.now() - start) / 1000)
    wait.check = Math.max(0,limits.check - seconds)
    wait.test = Math.max(0,limits.test - seconds)
    if (!wait.check && !wait.test) window.clearInterval(timer)
  }
  timer = window.setInterval(tick,1000)
  tick()
})
onUnmounted(() => window.clearInterval(timer))
function inspect(mode:'normal'|'fresh') {
  if (!config.value) return
  review({
    label:modes[mode], path:'mail/check', params:{mode},
    target:[['SMTP 主机',config.value.host],['加密方式',config.value.tls],['选址',mode === 'fresh' ? '仅实时解析' : addresses[config.value.mode]]],
    warning:'只检查加密连接和认证，不发送邮件或生成验证码。',
  })
}
function confirmReceipt(event:MailEvent) {
  review({
    label:'确认实收',path:'mail/confirm',params:{eventId:event.id},
    target:[['发起时间',time(event.at)],['收件人',event.target || '—'],['测试编号',event.id]],
    warning:'请先取得收件人已收到这封邮件的反馈。仅登记一次人工确认，不更改 SMTP 结果。',
  })
}
function period(n:number) { days = n; void refresh(true) }
function filter() {
  if (filters.to && filters.from > filters.to) { error.value = '结束日期不能早于开始日期。'; return }
  search(filters)
}
</script>

<template>
  <div class="detail maintenance">
    <p v-if="error" role="alert" class="notice bad">{{ error }} 数据可能已过期。<button @click="refresh(true)">重试</button></p>
    <section class="panel">
      <div class="panel-head">
        <div><h2>邮件服务与巡检</h2><p class="muted">北京时间 · 巡检只验证加密连接和认证。每人每分钟 3 次，全站同时限 1 次。</p></div>
        <ElButton :icon="RefreshRight" :loading @click="refresh(true)">刷新</ElButton>
      </div>
      <dl class="facts" v-if="config">
        <div><dt>SMTP 主机</dt><dd>{{ config.host }}</dd></div>
        <div><dt>端口与加密</dt><dd>{{ config.port }} · {{ config.tls }}</dd></div>
        <div><dt>发件邮箱</dt><dd>{{ config.from }}</dd></div>
        <div><dt>选址方式</dt><dd>{{ addresses[config.mode] }}</dd></div>
      </dl>
      <p v-else-if="data" class="info negative">发信配置不可用，请联系维护人员检查服务器配置。</p>
      <template v-if="data">
        <div class="summary">
          <div v-for="mode in checks" :key="mode">
            <h3>最近{{ modes[mode] }}</h3>
            <template v-if="data.latest[mode]">
              <strong :class="tone(data.latest[mode])">{{ outcome(data.latest[mode]) }}</strong>
              <p class="muted">{{ time(data.latest[mode].at) }} · {{ elapsed(data.latest[mode].duration) }}
                · {{ data.latest[mode].source ? addresses[data.latest[mode].source] : '选址未确认' }}</p>
            </template>
            <strong v-else>未测试</strong>
          </div>
        </div>
        <div class="commands">
          <ElButton v-for="mode in checks" :key="mode" :type="mode === 'normal' ? 'primary' : 'default'"
            :disabled="pending || !config || !!wait.check || mode === 'fresh' && config.mode !== 'auto'" @click="inspect(mode)">{{ modes[mode] }}</ElButton>
          <span v-if="config?.mode !== 'auto'" class="muted">仅自动选址支持无缓存巡检。</span>
          <span v-if="wait.check" class="muted">还需等待 {{ wait.check }} 秒后可重试。</span>
        </div>
      </template>
    </section>
    <TestRecipient v-if="data" :self="data.self" :disabled="!config || pending || !!wait.test" :retry="wait.test" @review="review"/>
    <p v-if="issue" class="notice bad" role="alert">{{ issue }}</p>
    <p v-else-if="message" class="notice" :class="{bad:tracked && tone(tracked) === 'negative'}" role="status">
      <template v-if="tracked">{{ purposes[tracked.purpose] }} · <b :class="tone(tracked)">{{ outcome(tracked) }}</b> · {{ tracked.id }}</template>
      <template v-else>{{ message }}</template>
    </p>
    <p v-else-if="data?.latest.test" class="muted">最近测试 · {{ time(data.latest.test.at) }} · {{ data.latest.test.target }}
      · <strong :class="tone(data.latest.test)">{{ outcome(data.latest.test) }}</strong></p>
    <MailStats v-if="data" :data @period="period"/>
    <section class="panel">
      <div class="panel-head"><div><h2>邮件记录</h2><p class="muted">按北京时间筛选。仅测试发起人可在收到反馈后登记实收，系统不会读取收件箱。</p></div></div>
      <form class="controls" @submit.prevent="filter">
        <label>开始日期<input type="date" aria-label="开始日期" v-model="filters.from"></label>
        <label>结束日期<input type="date" aria-label="结束日期" v-model="filters.to"></label>
        <label>邮件用途<select aria-label="邮件用途" v-model="filters.purpose">
          <option value="">全部用途</option><option v-for="(name,key) in purposes" :key :value="key">{{ name }}</option>
        </select></label>
        <label>邮件状态<select aria-label="邮件状态" v-model="filters.status">
          <option value="">全部状态</option><option v-for="(name,key) in states" :key :value="key">{{ name }}</option>
        </select></label>
        <ElButton type="primary" native-type="submit" :loading>查询</ElButton>
      </form>
      <p v-if="list?.coverage && !list.coverage.complete" class="info negative">查询时段的验证码采集不完整，记录可能缺失。</p>
      <template v-if="list?.items.length">
        <table aria-label="邮件记录">
          <thead><tr><th>时间与编号</th><th>用途与发起人</th><th>目标与选址</th><th>耗时</th><th>结果与反馈</th></tr></thead>
          <tbody><tr v-for="event in list.items" :key="event.id">
            <td data-label="时间与编号"><div>{{ time(event.at) }}<small>{{ event.id }}</small><small v-if="event.jobId">备份 {{ event.jobId }}</small></div></td>
            <td data-label="用途与发起人"><div>
              {{ purposes[event.purpose] }}<small v-if="event.mode">{{ modes[event.mode] }}</small><small>{{ event.actor ?? '系统' }}</small>
            </div></td>
            <td data-label="目标与选址"><div>{{ event.target || '—' }}<small v-if="event.source">{{ addresses[event.source] }}</small></div></td>
            <td data-label="耗时">{{ elapsed(event.duration) }}</td>
            <td data-label="结果与反馈"><div>
              <b :class="tone(event)">{{ outcome(event) }}</b>
              <small v-if="event.confirmedAt">确认人 {{ event.confirmedBy }} · {{ time(event.confirmedAt) }}</small>
              <small v-else-if="event.canConfirm"><ElButton :disabled="pending" @click="confirmReceipt(event)">确认实收</ElButton></small>
            </div></td>
          </tr></tbody>
        </table>
        <Paging :data="list" :loading @turn="turn"/>
      </template>
      <p v-else-if="!error" class="empty">{{ loading ? '正在读取…' : '暂无符合条件的邮件记录' }}</p>
    </section>
    <MaintenanceDialog v-if="action" :action @close="action=undefined" @confirm="submit"/>
  </div>
</template>
