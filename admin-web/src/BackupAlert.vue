<script setup lang="ts">
import { time } from './contracts'
import { delivery, latest, reason, type BackupAlert } from './database'
defineProps<{ alert:BackupAlert; link?:boolean }>()
</script>

<template>
  <section class="notice bad" role="alert">
    <h2>备份失败 · {{ reason(alert.reason) }}</h2>
    <p>{{ time(alert.at) }} · 任务 {{ alert.jobId }}</p>
    <p>最近可用备份　{{ latest(alert.lastBackup) }}</p>
    <p>{{ delivery(alert.delivery) }}</p>
    <p>请维护人员核对可用空间、目录权限与数据库完整性，排除异常后重新备份。
      <a v-if="link" href="#database">查看备份记录</a></p>
  </section>
</template>

<style scoped>
.notice {border:1px solid #ecc0ac;border-left:4px solid var(--red);display:grid;gap:5px}
a {color:inherit;font-weight:600}
</style>
