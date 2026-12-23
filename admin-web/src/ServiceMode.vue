<script setup lang="ts">
import { computed, watch } from 'vue'
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { servicePhases, time } from './contracts'
import { files, jobStates, reason } from './database'
import { blockers, length } from './site'
import { useServiceMode } from './useServiceMode'
import MaintenanceDialog from './MaintenanceDialog.vue'

defineProps<{superAdmin:boolean}>()
const {data,error,load,loading,action,busy,pending,issue,message,form,close,review,submit,reset} = useServiceMode()
const attempt = computed(()=>data.value?.attempt)
const blocked = computed(()=>busy.value || !data.value?.clear || data.value.blocker!==null)
const preparing = computed(()=>data.value?.phase==='preparing')
watch([issue,message],()=>{ if (issue.value || message.value) window.scrollTo(0,0) })
</script>

<template>
  <div class="detail maintenance">
    <p v-if="error" class="notice bad" role="alert">{{ error }} 状态可能已过期。<button @click="load()">重试</button></p>
    <p v-if="issue" class="notice bad" role="alert">{{ issue }}</p>
    <p v-else-if="message" class="notice" role="status">{{ message }}</p>
    <section class="panel">
      <div class="panel-head">
        <div><h2>服务状态
          <span v-if="data" class="pill" :class="data.phase==='open'?'success':'pending'">{{ servicePhases[data.phase] }}</span>
        </h2><p class="muted" v-if="data">北京时间 · {{ time(data.now) }} 更新</p></div>
        <ElButton :icon="RefreshRight" :disabled="pending || loading" @click="load()">刷新</ElButton>
      </div>
      <template v-if="data">
        <div class="counts">
          <div>匹配中<strong>{{ data.queued }} 人</strong></div>
          <div>等待房间<strong>{{ data.waiting }} 桌</strong></div>
          <div>进行中<strong>{{ data.playing }} 桌</strong></div>
        </div>
        <div v-if="data.phase!=='open'" class="summary">
          <div><h3>玩家可见提示</h3><strong>{{ data.message }}</strong></div>
          <div><h3>预计恢复 · 北京时间</h3><strong>{{ data.expectedAt ? time(data.expectedAt) : '待确认' }}</strong>
            <p class="muted">{{ data.expectedAt && data.now>=data.expectedAt?'已过预计时间，维护仍在进行。':'到点不会自动开放。' }}</p>
          </div>
        </div>
        <p v-if="data.phase==='open'" class="info muted">开局仍受各入口设置限制。准备维护会取消匹配，结束等待房间，保留已开局的当前单局。</p>
        <p v-else-if="preparing" class="info muted">已暂停新局。在局玩家可以打完当前单局。</p>
        <p v-else class="info muted">玩家只能查看维护提示，等待手动恢复开放。</p>
      </template>
      <p v-else-if="loading" class="empty">正在读取维护状态…</p>
    </section>
    <template v-if="data && superAdmin">
      <section v-if="data.phase!=='open'" class="panel">
        <div class="panel-head"><div>
          <h2>{{ preparing?'清桌与备份':'恢复前核对' }}</h2>
          <p class="muted">维护周期 {{ data.cycle }} · {{ data.clear?'已清桌':'清桌未完成' }}</p>
        </div></div>
        <p v-if="data.blocker" class="info" role="status">{{ blockers[data.blocker] }}</p>
        <p v-else-if="preparing" class="info">当前可以确认备份，校验通过后将自动进入正式维护。</p>
        <p v-else class="info">请核对游戏版本、服务状态及维护结果后，再恢复开放。</p>
        <template v-if="attempt">
          <dl class="facts">
            <div><dt>维护前备份</dt><dd>{{ attempt.jobId }}</dd></div>
            <div><dt>开始时间</dt><dd>{{ time(attempt.startedAt) }}</dd></div>
            <div><dt>任务状态</dt><dd>{{ jobStates[attempt.status] }}</dd></div>
            <div><dt>校验 / 文件</dt><dd>{{ attempt.verified===null?'待核对':attempt.verified?'校验通过':'校验未通过' }}
              {{ attempt.file ? ' · ' + files[attempt.file] : '' }}</dd></div>
          </dl>
          <p v-if="attempt.error" class="negative info" role="alert">{{ attempt.error }}</p>
          <p v-else-if="attempt.reason && attempt.reason!=='ok'" class="negative info">{{ reason(attempt.reason) }}</p>
        </template>
        <div class="commands">
          <template v-if="preparing">
            <ElButton type="primary" :disabled="blocked" @click="review('confirm')">{{ attempt && !data.blocker?'重新确认备份':'确认维护前备份' }}</ElButton>
            <ElButton :disabled="busy" @click="review('cancel')">取消准备</ElButton>
          </template>
          <ElButton v-else type="primary" :disabled="blocked" @click="review('reopen')">恢复开放</ElButton>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><div>
          <h2>{{ data.phase==='open'?'准备维护':'调整玩家提示' }}</h2>
          <p class="muted">维护说明与预计恢复时间将对所有玩家公开。</p>
        </div>
          <ElButton v-if="data.phase==='open' && data.defaults" :disabled="busy || loading" @click="reset">重填默认值</ElButton>
        </div>
        <form class="controls" @submit.prevent="review(data.phase==='open'?'prepare':'update')">
          <label class="text">维护说明（{{ length(form.text) }} / 120）
            <input v-model="form.text" aria-label="维护说明" :disabled="pending" placeholder="填写维护原因与安排">
          </label>
          <label>预计恢复时间（北京时间）<input type="datetime-local" aria-label="预计恢复时间" v-model="form.expected" :disabled="pending"></label>
          <ElButton type="primary" native-type="submit" :disabled="busy">{{ data.phase==='open'?'开始准备维护':'更新维护提示' }}</ElButton>
        </form>
      </section>
      <MaintenanceDialog v-if="action" :action @close="close" @confirm="submit"/>
    </template>
  </div>
</template>

<style scoped>
.counts {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));background:#f5f8f6;border-radius:10px;margin:0 var(--pad) var(--pad);padding:16px 0;color:var(--muted);font-size:13px}
.counts>div {padding:0 var(--pad)}
.counts>div+div {border-left:1px solid var(--line)}
.counts strong {display:block;color:var(--ink);font-size:22px;margin-top:3px}
.pill {vertical-align:middle;margin-left:5px}
.maintenance .controls .text {max-width:none;flex:2 1 280px}
.maintenance .controls label {flex-basis:230px}
@media(max-width:720px){
  .counts>div {padding:0 10px}
  .counts strong {font-size:18px}
  .commands {grid-template-columns:minmax(0,1fr)}
  .maintenance .facts dt {flex:none}
  .maintenance .facts dd {min-width:0}
  .maintenance .facts>div:first-child {display:grid;gap:4px}
  .maintenance .facts>div:first-child dd {font:13px monospace;text-align:left}
  .maintenance .panel-head {flex-wrap:nowrap;align-items:center}
  .panel-head p {font-size:12px}
}
</style>
