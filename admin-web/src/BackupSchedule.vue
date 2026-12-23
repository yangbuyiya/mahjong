<script setup lang="ts">
import { reactive, watch } from 'vue'
import { ElButton } from 'element-plus'
import { time } from './contracts'
import { stamp, type Operation } from './operations'
import type { Policy } from './database'

const props = defineProps<{policy:Policy; now:number; disabled:boolean}>()
const emit = defineEmits<{ review:[Operation] }>()
const form = reactive({enabled:props.policy.enabled,time:props.policy.time,days:props.policy.retentionDays})
const day = 86400000
let sampled = Date.now()
watch(() => props.now, () => { sampled = Date.now() })
function review() {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time) || !Number.isInteger(form.days) || form.days < 1 || form.days > 90) return
  const {policy} = props
  const now = props.now + Date.now() - sampled
  let next = Date.parse(time(now).slice(0,10) + 'T' + form.time + ':00+08:00')
  if (policy.ranToday || next <= now) next += day
  if (policy.enabled && policy.time === form.time && policy.nextAt != null) next = policy.nextAt
  const first = time(next - (form.days-1)*day).slice(0,10)
  const candidates = policy.automaticDays.filter(date => date < first).length
  emit('review', {
    label:'保存计划', path:'database/schedule',
    params:{enabled:form.enabled ? '1':'0',time:form.time,retentionDays:String(form.days),version:String(policy.version)},
    target:[
      ['自动备份',form.enabled ? '启用':'关闭'],['北京时间','每日 ' + form.time],['保留天数',String(form.days)],
      ['下次执行',form.enabled ? time(next) + (next <= now ? '（等待空闲）' : '') : '停止执行'],
      ['预计清理',form.enabled ? first + ' 之前的自动副本，共 ' + candidates + ' 份' : '不删除文件'],
    ],
    warning:form.enabled ? '仅在自动备份成功后复核并清理超期自动副本。保留手动备份、外部文件和最近可用副本。'
      : '停止后续自动备份和清理，已开始的备份将继续执行。',
    danger:form.enabled && candidates > 0,
  })
}
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div><h2>自动备份计划</h2>
        <p class="muted">北京时间 · {{ policy.enabled ? '下次执行 ' + stamp(policy.nextAt) : '当前已关闭' }} · 仅在自动备份成功后清理到期的自动副本。</p>
        <p v-if="policy.missedDays" class="negative">计划漏备 {{ policy.missedDays }} 天。仅补做当天尚未开始的任务。</p>
      </div>
    </div>
    <form class="controls" @submit.prevent="review">
      <label class="choice"><input type="checkbox" v-model="form.enabled">启用自动备份</label>
      <label>执行时间<input v-model="form.time" type="time" aria-label="执行时间" required></label>
      <label>保留天数<input v-model.number="form.days" type="number" aria-label="保留天数" min="1" max="90" required></label>
      <ElButton type="primary" native-type="submit" :disabled>保存计划</ElButton>
    </form>
  </section>
</template>
