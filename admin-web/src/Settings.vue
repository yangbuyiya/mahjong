<script setup lang="ts">
import { computed, reactive, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { changeText, labels, type Settings } from './runtime'
import { invalidText, length } from './site'
import { useRuntime } from './useRuntime'
import MaintenanceDialog from './MaintenanceDialog.vue'

const {data,error,load,loading,action,busy,issue,message,review,submit,close} = useRuntime<Settings>('settings')
const baseline = shallowRef<Settings>()
const form = reactive({
  rounds:'',turnSeconds:'',matchEnabled:'',practiceEnabled:'',maintenanceMessage:'',maintenanceMinutes:'',
})
const keys = Object.keys(form) as (keyof typeof form)[]
const gates = [
  {key:'matchEnabled',note:'关闭后取消排队，已成桌的玩家可以继续原桌对局。'},
  {key:'practiceEnabled',note:'关闭后暂停新建和再练，已开局的玩家可以打完本局。'},
] as const
const values = (s:Settings)=>({
  rounds:String(s.rounds),turnSeconds:String(s.turnSeconds),
  matchEnabled:s.matchEnabled?'1':'0',practiceEnabled:s.practiceEnabled?'1':'0',
  maintenanceMessage:s.maintenanceMessage,maintenanceMinutes:String(s.maintenanceMinutes ?? ''),
})
function apply(current:Settings) {
  baseline.value = current
  Object.assign(form,values(current))
}
const stale = computed(()=>baseline.value?.version!==data.value?.version)
const changes = computed(()=>{
  if (!baseline.value) return []
  const previous = values(baseline.value)
  return keys.filter(key=>form[key]!==previous[key])
})
watch(data,current=>{
  if (current?.available && (!baseline.value || !changes.value.length)) apply(current)
})
function reset() {
  if (data.value?.available) apply(data.value)
  issue.value = message.value = ''
}
function check() {
  if (!baseline.value || stale.value || !changes.value.length) return
  void review(baseline.value.version,current=>{
    const text = form.maintenanceMessage
    if ((text && !length(text)) || length(text)>120 || invalidText(text) || /[\p{Zl}\p{Zp}]/u.test(text))
      return '维护说明可留空，填写时限 1 至 120 字单行纯文本。'
    if (form.maintenanceMinutes && (!/^[1-9]\d{0,3}$/.test(form.maintenanceMinutes) || Number(form.maintenanceMinutes)>1440))
      return '预计时长可留空，填写时限 1 至 1440 的整数分钟。'
    const previous = values(current)
    const next = {...form,maintenanceMessage:text.trim()}
    const fields = changes.value.filter(key=>previous[key]!==next[key])
    if (!fields.length) return '设置没有变化。'
    const impact = []
    if (fields.includes('rounds') || fields.includes('turnSeconds')) impact.push('仅之后新建的好友房采用新默认值。')
    if (fields.includes('matchEnabled')) impact.push(form.matchEnabled==='0'?'立即取消排队，已成桌对局继续。':'重新开放匹配，不会自动排队。')
    if (fields.includes('practiceEnabled')) impact.push(form.practiceEnabled==='0'?'立即暂停新建练习和再练，当前局继续。':'重新开放练习，玩家需主动进入。')
    if (fields.includes('maintenanceMessage') || fields.includes('maintenanceMinutes')) impact.push('仅预填下次维护表单，不启动或修改维护。')
    return {
      path:'settings/save',label:'保存系统设置',params:{...next,version:String(current.version)},
      target:fields.map(key=>[labels[key],changeText(key,previous[key],next[key])]),
      warning:impact.join(''),danger:gates.some(g=>fields.includes(g.key) && next[g.key]==='0'),
    }
  })
}
function saved() { baseline.value = undefined }
</script>

<template>
  <form class="detail maintenance settings" @submit.prevent="check" @input="message = issue = ''">
    <p v-if="error" class="notice bad" role="alert">{{ error }} 请先读取当前设置。<button type="button" @click="load()">重试</button></p>
    <p v-if="issue" class="notice bad" role="alert">{{ issue }}</p>
    <p v-else-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="data && !data.available" class="notice bad" role="alert">无法核实当前设置，已暂停修改。请联系维护人员检查存储。</p>
    <template v-else-if="data && baseline">
      <div class="status">
        <p class="muted">生效修订 {{ data.version }} · {{ changes.length ? '待保存 '+changes.length+' 项' : '已同步' }}</p>
        <ElButton :icon="RefreshRight" :disabled="busy || loading" @click="load()">刷新</ElButton>
      </div>
      <p v-if="stale" class="notice bad" role="alert">其他管理员已保存新设置。当前草稿仍基于修订 {{ baseline.version }}，请记录需要保留的改动后
        <button type="button" :disabled="busy || !!error" @click="reset">载入最新设置</button>。
      </p>
      <section class="panel">
        <div class="panel-head"><div><h2>好友房默认约定</h2>
          <p class="muted">仅用于新建好友房。房主可自行调整，已有牌桌和原桌续局沿用原约定。</p>
        </div></div>
        <div class="controls">
          <label>默认局数
            <select aria-label="默认局数" v-model="form.rounds" :disabled="busy">
              <option v-for="n in data.roundOptions" :key="n" :value="String(n)">{{ n }} 局</option>
            </select>
          </label>
          <label>出牌秒数
            <select aria-label="出牌秒数" v-model="form.turnSeconds" :disabled="busy">
              <option v-for="n in data.turnOptions" :key="n" :value="String(n)">{{ n }} 秒</option>
            </select>
          </label>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>游戏入口</h2><p class="muted">保存后立即生效。玩家仍受维护和账号限制。</p></div></div>
        <label v-for="gate in gates" :key="gate.key" class="gate">
          <span><strong>{{ labels[gate.key] }}</strong><span class="muted">{{ gate.note }}</span></span>
          <span class="toggle">
            {{ form[gate.key]==='1'?'开启':'关闭' }}
            <input type="checkbox" role="switch" :aria-label="labels[gate.key]" v-model="form[gate.key]" true-value="1" false-value="0" :disabled="busy">
          </span>
        </label>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>维护预填</h2>
          <p class="muted">可分别留空。预计恢复时间从打开准备维护表单时算起，保存不会开始维护、执行备份或恢复开放。</p>
        </div></div>
        <div class="controls">
          <label class="text">默认维护说明（{{ length(form.maintenanceMessage) }} / 120）
            <input aria-label="默认维护说明" placeholder="留空则手动填写" v-model="form.maintenanceMessage" :disabled="busy">
          </label>
          <label>预计时长（分钟）
            <input aria-label="预计时长" inputmode="numeric" placeholder="1 至 1440，可留空" v-model="form.maintenanceMinutes" :disabled="busy">
          </label>
        </div>
      </section>
      <div class="buttons">
        <ElButton :disabled="busy || !!error || !changes.length" @click="reset">放弃修改</ElButton>
        <ElButton type="primary" native-type="submit" :disabled="busy || !!error || stale || !changes.length">复核设置</ElButton>
      </div>
    </template>
    <p v-else-if="loading" class="panel empty">正在读取系统设置…</p>
    <MaintenanceDialog v-if="action" :action @close="close" @confirm="submit(saved)"/>
  </form>
</template>

<style scoped>
.status,.buttons,.toggle,.gate {display:flex;align-items:center;justify-content:space-between;gap:10px}
.buttons {justify-content:flex-end}
.settings .controls .text {flex:2 1 320px;max-width:none}
.settings .controls label {max-width:none;flex-basis:200px}
.gate {margin:0 var(--pad);padding-bottom:var(--pad);cursor:pointer}
.gate+.gate {border-top:1px solid var(--line);padding-top:var(--pad)}
.gate .muted {display:block;margin-top:4px}
.toggle {flex:none;gap:6px;font-size:13px}
.toggle input {appearance:none;cursor:pointer;width:40px;height:24px;border-radius:15px;border:0;padding:3px;margin:0;background:#748883}
.toggle input::before {content:'';display:block;width:18px;height:18px;border-radius:50%;background:white}
.toggle input:checked {background:var(--green)}
.toggle input:checked::before {transform:translateX(16px)}
.toggle input:focus-visible {outline:3px solid #57ad92;outline-offset:3px}
@media(max-width:720px){.buttons .el-button {flex:1}.gate {gap:15px}}
</style>
