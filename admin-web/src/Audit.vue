<script setup lang="ts">
import { onMounted, reactive, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import { actions, outcomes, reasons, roles, servicePhases, time, type Member, type AuditPage, type AuditRecord } from './contracts'
import { errorText, useRequest } from './api'
import { changeText, labels } from './runtime'
import Paging from './Paging.vue'

defineProps<{ member: Member }>()
const request = useRequest()
const blank = {uid:'', from:'', to:'', action:'', result:''}
const filters = reactive({...blank})
const loading = shallowRef(false)
const error = shallowRef('')
const data = shallowRef<AuditPage>()
function result(item:AuditRecord) {
  if (item.result !== 'success') return outcomes[item.result]
  if (item.phase === 'accepted') return '已受理'
  if (item.phase === 'completed') {
    if (item.action === 'mail_test' || item.action === 'backup_alert') return 'SMTP 已接受'
    if (item.action === 'mail_check') return '认证通过'
  }
  return outcomes[item.result]
}
function reason(item:AuditRecord) {
  if (item.phase === 'accepted' && item.reason === 'ok') return '待查执行结果'
  if (item.action === 'change' && item.reason === 'correction') return '权限纠正'
  if (item.action.startsWith('db_') && item.reason === 'missing') return '文件缺失'
  return reasons[item.reason] || '—'
}
function description(item: AuditRecord) {
  const notes = []
  if (item.phase) notes.push(item.phase === 'accepted' ? '受理' : '执行结果')
  if (item.jobId) notes.push('任务 ' + item.jobId)
  if (item.noticeId) notes.push('公告 ' + item.noticeId)
  if (item.edition != null) notes.push('第 ' + item.edition + ' 版')
  if (item.cycle != null) notes.push('维护周期 ' + item.cycle)
  if (item.fromPhase && item.toPhase) notes.push(servicePhases[item.fromPhase] + ' → ' + servicePhases[item.toPhase])
  if (item.runtime) {
    notes.push('修订 '+item.runtime.version)
    for (const field of item.runtime.fields) {
      const pair = item.runtime.differences[field]
      notes.push(labels[field]+(field==='maintenanceMessage' || !pair ? '已更改' : ' '+changeText(field,...pair)))
    }
  }
  if (item.roomCode) notes.push('房间 ' + item.roomCode)
  if (item.round != null) notes.push('第 ' + item.round + ' 局')
  if (item.duration != null) notes.push(item.duration ? item.duration + ' 天' : '永久')
  if (item.from && item.to) notes.push(item.from + ' 至 ' + item.to)
  if (item.rows != null) notes.push(item.rows + ' 局')
  if (item.delivered != null) notes.push(item.action === 'export'
    ? (item.delivered > 0 ? '已发送文件' : '发送中断') : '已提交 ' + item.delivered + ' 人')
  else if (['notify','export'].includes(item.action) && item.result === 'success') notes.push('发送结果未确认')
  return notes.join(' · ')
}
let submitted = new URLSearchParams()
async function get(page = 1, fresh = false) {
  if (loading.value) return
  if (fresh && filters.to && filters.from > filters.to) {
    error.value = '结束日期不能早于开始日期。'
    return
  }
  if (fresh) {
    submitted = new URLSearchParams(Object.entries(filters).filter(([,value]) => value))
  }
  const params = new URLSearchParams(submitted)
  params.set('page',String(page))
  if (!fresh && data.value?.snapshot) params.set('snapshot', String(data.value.snapshot))
  loading.value = true
  error.value = ''
  try { data.value = await request<AuditPage>('audit?' + params, {activity:true}) }
  catch (err) { data.value = undefined; error.value = errorText(err) }
  finally { loading.value = false }
}
function reset() { Object.assign(filters, blank); void get(1, true) }
onMounted(() => get())
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div><h2>{{ member.role === 'super' ? '全部操作记录' : '我的操作记录' }}</h2><p class="muted">按北京时间筛选，最近的记录排在最前。</p></div>
    </div>
    <form @submit.prevent="get(1,true)">
      <label v-if="member.role === 'super'">人员编号
        <input v-model.trim="filters.uid" aria-label="人员编号" inputmode="numeric" pattern="[1-9][0-9]{0,15}" placeholder="操作人或对象">
      </label>
      <label>操作类型<select v-model="filters.action" aria-label="操作类型">
        <option value="">全部操作</option><option v-for="(name,key) in actions" :key :value="key">{{ name }}</option>
      </select></label>
      <label>操作结果<select v-model="filters.result" aria-label="操作结果">
        <option value="">全部结果</option><option v-for="(name,key) in outcomes" :key :value="key">{{ name }}</option>
      </select></label>
      <label>开始日期<input v-model="filters.from" aria-label="开始日期" type="date"></label>
      <label>结束日期<input v-model="filters.to" aria-label="结束日期" type="date"></label>
      <div><ElButton type="primary" native-type="submit" :icon="Search" :loading>查询</ElButton><ElButton :disabled="loading" @click="reset">重置</ElButton></div>
    </form>
    <p v-if="error" class="notice bad" role="alert">{{ error }}</p>
    <template v-if="data?.items.length">
      <table aria-label="操作记录">
        <thead><tr><th>时间</th><th>操作人</th><th>操作对象</th><th>操作类型</th><th>结果</th><th>原因</th></tr></thead>
        <tbody>
          <tr v-for="item in data.items" :key="item.id">
            <td data-label="时间">{{ time(item.at) }}</td>
            <td data-label="操作人">{{ item.actor ?? (item.actorType === 'system' ? '系统' : '匿名') }}</td>
            <td data-label="操作对象">{{ item.target ?? '—' }}</td>
            <td data-label="操作类型"><div>
              {{ actions[item.action] }}<span v-if="item.count > 1"> × {{ item.count }}</span>
              <small class="muted" v-if="description(item)">{{ description(item) }}</small>
              <small v-if="item.action === 'change' && item.result === 'success'" class="muted">{{ item.before ? roles[item.before] : '未授权' }} → {{ item.after ? roles[item.after] : '已撤销' }}</small>
            </div></td>
            <td data-label="结果"><span :class="['pill',item.phase === 'accepted' ? 'pending' : item.result]">{{ result(item) }}</span></td>
            <td data-label="原因">{{ reason(item) }}</td>
          </tr>
        </tbody>
      </table>
      <Paging :data :loading @turn="get"/>
    </template>
    <div v-else-if="!error" class="empty">{{ loading ? '正在读取记录…' : '没有符合条件的操作记录' }}</div>
  </section>
</template>

<style scoped>
form {display:flex; flex-wrap:wrap; align-items:flex-end; gap:14px; padding:0 var(--pad) var(--pad)}
label {flex:1 1 130px;max-width:210px;font-size:13px}
input, select {width:100%;font-size:14px}
label:has(input[type=date]) {flex-basis:152px}
small {display:block; margin-top:4px;max-width:32ch}
td>div {min-width:0}
.notice {margin:0 var(--pad) var(--pad)}
@media(max-width:720px){
 form {display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
 label {max-width:none}
 input,select {font-size:14px;padding:0 6px}
 form>div {display:flex;grid-column:1/-1}
 form>div :deep(.el-button) {flex:1}
 label:has(input[inputmode]) {grid-column:1/-1}
}
</style>
