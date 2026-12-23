<script setup lang="ts">
import { computed, reactive } from 'vue'
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { count } from './contracts'
import { stamp } from './operations'
import { useMaintenance, elapsed } from './useMaintenance'
import { bytes, delivery, files, jobSources, jobStates, jobTypes, latest, reason, result, type Database, type Job } from './database'
import BackupSchedule from './BackupSchedule.vue'
import BackupAlert from './BackupAlert.vue'
import MaintenanceDialog from './MaintenanceDialog.vue'
import Paging from './Paging.vue'

const {data,list,tracked,action,loading,pending,error,message,issue,refresh,search,turn,review,submit} =
  useMaintenance<Database, Job>(() => 'database', 'database/jobs',
    state => !!(state.active || state.recovering || state.alert?.delivery?.pending))
const filters = reactive({type:'', status:''})
const sample = computed(() => data.value?.sample)
const blocked = computed(() => pending.value || !!data.value?.active || data.value?.recovering)
function start(check: boolean) {
  review({
    path:check ? 'database/check' : 'database/backup', params:{},
    label:check ? '完整性检查' : '立即备份',
    target:[['操作对象','当前游戏数据库'],['可用空间',bytes(sample.value?.freeBytes ?? null)]],
    warning:check ? '只读检查表结构、数据完整性与外键，不会创建备份或修复原库。'
      : '创建并校验一份独立的在线副本。手动备份占用服务器空间，不会自动清理。',
  })
}
</script>

<template>
  <div class="detail maintenance">
    <BackupAlert v-if="data?.alert" :alert="data.alert"/>
    <p v-if="error" role="alert" class="notice bad">{{ error }} 数据可能已过期。<button @click="refresh(true)">重试</button></p>
    <section class="panel">
      <div class="panel-head">
        <div><h2>存储与备份</h2><p class="muted">北京时间 · {{ stamp(sample?.at ?? null,'暂未采样') }}</p></div>
        <ElButton :icon="RefreshRight" :loading @click="refresh(true)">刷新</ElButton>
      </div>
      <template v-if="data && sample">
        <div class="summary">
          <div><h3>最近可用备份</h3><strong>{{ latest(data.lastBackup) }}</strong></div>
          <div><h3>最近完整性检查</h3>
            <strong>{{ data.lastCheck ? result(data.lastCheck) : '未检查' }}</strong>
            <p v-if="data.lastCheck" class="muted">{{ stamp(data.lastCheck.endedAt) }} · {{ elapsed(data.lastCheck.durationMs) }}</p>
          </div>
        </div>
        <dl class="facts">
          <div><dt>主文件</dt><dd>{{ bytes(sample.mainBytes) }}</dd></div>
          <div><dt>写前日志 WAL</dt><dd>{{ bytes(sample.walBytes) }}</dd></div>
          <div><dt>备份占用</dt><dd>{{ bytes(sample.backupBytes) }}</dd></div>
          <div><dt>可用空间</dt><dd>{{ bytes(sample.freeBytes) }}</dd></div>
        </dl>
        <div class="commands">
          <ElButton type="primary" :disabled="blocked || !!sample.backupError" @click="start(false)">立即备份</ElButton>
          <ElButton :disabled="blocked || !!sample.checkError" @click="start(true)">完整性检查</ElButton>
          <span v-if="data.recovering" class="muted">正在核对上次任务…</span>
          <span v-else-if="data.active" class="muted">{{ jobTypes[data.active.type] }} · {{ result(data.active) }} · {{ data.active.id }}</span>
          <span v-else class="muted">可以离开本页，稍后查询任务记录。</span>
        </div>
        <div class="info">
          <p v-if="sample.checkError" class="negative">检查不可用 · {{ reason(sample.checkError) }}</p>
          <p v-if="sample.backupError" class="negative">备份不可用 · {{ reason(sample.backupError) }}</p>
          <details>
            <summary>主要表记录数</summary>
            <dl v-if="sample.tables?.length" class="facts">
              <div v-for="row in sample.tables" :key="row.name"><dt>{{ row.name }}</dt><dd>{{ count(row.count) }}</dd></div>
            </dl>
            <p v-else class="muted">暂无采样结果</p>
          </details>
          <p class="muted">在线副本仅含单个数据库文件。停服目录包还包含同批日志等文件。请维护人员按《部署说明》的备份和恢复步骤，在服务器新目录或新卷隔离验证。</p>
        </div>
      </template>
    </section>
    <p v-if="issue" class="notice bad" role="alert">{{ issue }}</p>
    <p v-else-if="message" class="notice" :class="{bad:tracked && ['failed','interrupted','cancelled'].includes(tracked.status)}" role="status">
      <template v-if="tracked">{{ jobTypes[tracked.type] }} · {{ result(tracked) }} · {{ tracked.id }}</template>
      <template v-else>{{ message }}</template>
    </p>
    <BackupSchedule v-if="data" :key="data.policy.version" :policy="data.policy" :now="data.now"
      :disabled="pending || data.recovering" @review="review"/>
    <section class="panel">
      <div class="panel-head"><div><h2>维护记录</h2><p class="muted">历史结果与当前文件状态分开显示，时间为北京时间。</p></div></div>
      <form class="controls" @submit.prevent="search(filters)">
        <label>任务类型<select aria-label="任务类型" v-model="filters.type">
          <option value="">全部类型</option><option v-for="(name,key) in jobTypes" :key :value="key">{{ name }}</option>
        </select></label>
        <label>任务状态<select aria-label="任务状态" v-model="filters.status">
          <option value="">全部状态</option><option v-for="(name,key) in jobStates" :key :value="key">{{ name }}</option>
        </select></label>
        <ElButton type="primary" native-type="submit" :loading>查询</ElButton>
      </form>
      <template v-if="list?.items.length">
        <table aria-label="维护记录">
          <thead><tr><th>任务与编号</th><th>来源与发起人</th><th>开始 / 结束</th><th>耗时 / 大小</th><th>结果与提醒</th><th>校验 / 文件</th></tr></thead>
          <tbody><tr v-for="job in list.items" :key="job.id">
            <td data-label="任务与编号"><div>{{ jobTypes[job.type] }}<small>{{ job.id }}</small></div></td>
            <td data-label="来源与发起人"><div>{{ jobSources[job.source] }} · {{ job.actor ?? '系统' }}<small>{{ job.day }}</small></div></td>
            <td data-label="开始 / 结束"><div>{{ job.startedAt ? stamp(job.startedAt) : '受理 ' + stamp(job.createdAt) }}<small>{{ stamp(job.endedAt,'—') }}</small></div></td>
            <td data-label="耗时 / 大小"><div>{{ elapsed(job.durationMs) }}<small v-if="job.type === 'backup'">{{ bytes(job.bytes) }}</small></div></td>
            <td data-label="结果与提醒"><div>
              <b :class="{negative:['interrupted','failed'].includes(job.status)}">{{ result(job) }}</b>
              <small v-if="job.removed != null">清理 {{ job.removed }} 份</small>
              <small v-if="job.delivery || job.type === 'backup' && ['interrupted','failed'].includes(job.status)">{{ delivery(job.delivery) }}</small>
            </div></td>
            <td data-label="校验 / 文件"><div>{{ job.verified == null ? '—' : job.verified ? '校验通过' : '未通过' }}
              <small v-if="job.file" :class="{negative:['missing','unverified'].includes(job.file)}">{{ files[job.file] }}</small>
            </div></td>
          </tr></tbody>
        </table>
        <Paging :data="list" :loading @turn="turn"/>
      </template>
      <p v-else-if="!error" class="empty">{{ loading ? '正在读取…' : '暂无符合条件的维护记录' }}</p>
    </section>
    <MaintenanceDialog v-if="action" :action @close="action=undefined" @confirm="submit"/>
  </div>
</template>

<style scoped>
details {margin-bottom:12px}
summary {cursor:pointer;color:var(--green);font-weight:600}
details .facts {margin:12px 0}
</style>
