<script setup lang="ts">
import { watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'
import { channelNames, channels, kinds, length, states, windowLabel } from './site'
import { useAnnouncement } from './useAnnouncement'
import NoticePreview from './NoticePreview.vue'
import MaintenanceDialog from './MaintenanceDialog.vue'

const {id,viewer} = defineProps<{id:string;viewer:boolean}>()
const emit = defineEmits<{back:[]}>()
const {item,live,data,loading,error,pending,message,issue,stale,action,form,schedule,canEdit,dirty,reload,save,review,submit}
  = useAnnouncement(id,viewer)
watch(issue,value=>{ if (value) window.scrollTo(0,0) })
</script>

<template>
  <div class="detail maintenance">
    <div class="toolbar">
      <ElButton :icon="ArrowLeft" :disabled="pending" @click="emit('back')">返回列表</ElButton>
      <span v-if="item && !viewer" class="muted">公告编号 {{ item.id }}</span>
    </div>
    <p v-if="error" class="notice bad" role="alert">{{ error }} <button @click="reload">重新核对</button></p>
    <p v-if="issue" class="notice bad" role="alert">{{ issue }}
      <button v-if="stale && item" @click="reload">重新核对并载入最新内容</button>
      <button v-else-if="stale" @click="emit('back')">返回核对</button>
    </p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="loading && !item" class="empty">正在读取公告…</p>
    <template v-if="item || (!id && !loading && !error)">
      <section v-if="item && item.status!=='draft'" class="panel">
        <div class="panel-head">
          <div><h2>{{ item.title }}</h2><p class="muted">{{ kinds[item.kind] }} · 第 {{ item.edition }} 版 · {{ channelNames(item) }}</p></div>
          <span class="pill" :class="{success:live,pending:item.status==='scheduled'}">{{ states[item.status] }}</span>
        </div>
        <div class="info"><p class="body">{{ item.body }}</p><p class="muted">计划窗口 · 北京时间 · {{ windowLabel(item) }}</p></div>
        <div v-if="!viewer && (live || item.status==='scheduled')" class="commands">
          <ElButton v-if="live" :disabled="pending || stale" @click="review('withdraw')">撤回公告</ElButton>
          <template v-else>
            <ElButton :disabled="pending || stale" @click="review('unschedule')">取消排期</ElButton>
            <span class="muted">取消排期后可编辑草稿。</span>
          </template>
        </div>
      </section>
      <div v-if="canEdit" class="editing">
        <section class="panel">
          <div class="panel-head"><div>
            <h2>{{ live ? '更正草稿' : item ? '编辑草稿' : '新建公告' }}</h2>
            <p class="muted">{{ live ? '发布更正版前，原版继续展示。' : '保存草稿后可核对并发布。' }}</p>
          </div></div>
          <fieldset :disabled="pending || stale" @input="issue = message = ''">
            <label>公告类型<select v-model="form.kind" aria-label="公告类型">
              <option v-for="(name,key) in kinds" :key :value="key">{{ name }}</option>
            </select></label>
            <label><span>标题 <small>{{ length(form.title) }} / 40</small></span>
              <input v-model="form.title" aria-label="标题" placeholder="填写简短标题">
            </label>
            <label><span>正文 <small>{{ length(form.body) }} / 300</small></span>
              <textarea v-model="form.body" aria-label="正文" rows="5" placeholder="仅支持纯文本，可换行"></textarea>
            </label>
            <div class="choices">
              <label v-for="(name,key) in channels" :key class="choice"><input v-model="form[key]" type="checkbox">{{ name }}</label>
            </div>
            <div><ElButton :type="dirty?'primary':'default'" :disabled="pending || stale || !dirty" @click="save">保存草稿</ElButton></div>
            <template v-if="data?.draft && !dirty">
              <h3>生效时间 · 北京时间</h3>
              <div v-if="!live" class="choices">
                <label class="choice"><input type="radio" v-model="schedule.timed" :value="false">立即发布</label>
                <label class="choice"><input type="radio" v-model="schedule.timed" :value="true">定时发布</label>
              </div>
              <label v-if="schedule.timed">发布时间<input type="datetime-local" aria-label="发布时间" v-model="schedule.start"></label>
              <label>下架时间（可选）<input type="datetime-local" aria-label="下架时间" v-model="schedule.end"></label>
              <ElButton type="primary" :disabled="pending || stale" @click="review('publish')">{{ live?'复核更正版':'复核发布' }}</ElButton>
            </template>
          </fieldset>
        </section>
        <NoticePreview :content="form"/>
      </div>
      <section v-if="!viewer && data?.history.length" class="panel">
        <div class="panel-head"><h2>历史版本</h2></div>
        <details v-for="entry in data.history" :key="entry.edition" class="info">
          <summary>第 {{ entry.edition }} 版 · {{ states[entry.status] }} · {{ entry.title }}</summary>
          <p class="body">{{ entry.body }}</p>
          <p class="muted">{{ kinds[entry.kind] }} · {{ channelNames(entry) }} · 计划窗口 · 北京时间 · {{ windowLabel(entry) }}</p>
        </details>
      </section>
    </template>
    <MaintenanceDialog v-if="action" :action @close="action=undefined" @confirm="submit(action)"/>
  </div>
</template>

<style scoped>
.toolbar,.choices,.choice {display:flex;align-items:center;flex-wrap:wrap;gap:10px 16px}
.choice,summary {cursor:pointer}
.choice {gap:7px;min-height:36px}
.editing {display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);align-items:start;gap:18px}
fieldset {margin:0;padding:0 var(--pad) var(--pad);border:0;display:grid;gap:14px;min-width:0;grid-template-columns:minmax(0,1fr)}
input:not([type=radio],[type=checkbox]),textarea,select {width:100%}
textarea {min-width:0;resize:vertical;border-radius:8px;border:1px solid #d4dfd9;padding:9px 11px;font:inherit;color:inherit}
small {float:right;color:var(--muted)}
h3 {border-top:1px solid var(--line);padding-top:16px}
.body {margin:4px 0 12px;white-space:pre-wrap}
@media(max-width:800px){.editing{grid-template-columns:minmax(0,1fr);gap:12px}textarea{font-size:16px}}
</style>
