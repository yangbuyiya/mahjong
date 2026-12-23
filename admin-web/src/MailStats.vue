<script setup lang="ts">
import { ElButton } from 'element-plus'
import { count, time } from './contracts'
import { purposes, type Mail } from './mail'
import { elapsed } from './useMaintenance'
defineProps<{data:Mail}>()
const emit = defineEmits<{ period:[number] }>()
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div><h2>验证码发送统计</h2><p class="muted">按北京时间发起日统计，不含测试、巡检和备份提醒。</p></div>
      <div>
        <ElButton v-for="n in [1,7,30]" :key="n" :aria-pressed="data.days === n" :type="data.days === n ? 'primary' : 'default'"
          @click="emit('period',n)">{{ n === 1 ? '今日' : '近 ' + n + ' 天' }}</ElButton>
      </div>
    </div>
    <div class="info muted">
      <p>采集范围 {{ time(data.coverage.start) }} 至 {{ time(data.coverage.last) }}</p>
      <p v-if="!data.coverage.complete" class="negative">所选时段采集不完整，仅展示已记录数据。</p>
      <details v-if="data.coverage.gaps.length">
        <summary>查看采集缺口</summary>
        <p v-for="(gap,i) in data.coverage.gaps" :key="i">{{ time(gap.from) }} 至 {{ time(gap.to) }}</p>
      </details>
    </div>
    <table aria-label="验证码发送统计">
      <thead><tr><th>用途</th><th>发起数</th><th>SMTP 已接受</th><th>明确失败</th><th>结果未知</th><th>进行中</th><th>平均耗时</th></tr></thead>
      <tbody><tr v-for="(stat,key) in data.stats" :key>
        <td data-label="用途">{{ purposes[key] }}</td>
        <td data-label="发起数">{{ count(stat.total) }}</td>
        <td data-label="SMTP 已接受">{{ count(stat.accepted) }}</td>
        <td data-label="明确失败">{{ count(stat.failed) }}</td>
        <td data-label="结果未知">{{ count(stat.unknown) }}</td>
        <td data-label="进行中">{{ count(stat.pending) }}</td>
        <td data-label="平均耗时">{{ elapsed(stat.duration) }}</td>
      </tr></tbody>
    </table>
    <div class="panel-head"><div><h3>限流命中次数</h3><p class="muted">命中限流未发信，不计发送失败。验证码限流窗口随服务重启重置。</p></div></div>
    <dl class="facts">
      <div><dt>同用途同邮箱 · 1 次/分钟</dt><dd>{{ count(data.hits.cooldown) }}</dd></div>
      <div><dt>同邮箱 · 6 次/小时</dt><dd>{{ count(data.hits.mail) }}</dd></div>
      <div><dt>同来源 · 120 次/小时</dt><dd>{{ count(data.hits.outbox) }}</dd></div>
    </dl>
  </section>
</template>
