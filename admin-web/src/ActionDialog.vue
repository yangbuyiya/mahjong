<script setup lang="ts">
import { onUnmounted, reactive, shallowRef } from 'vue'
import { ElButton, ElDialog } from 'element-plus'
import { errorText, RequestError, useRequest } from './api'
import { requestId, type Filters, type Operation } from './operations'

const props = defineProps<{ action:Operation; recheck:()=>Promise<Operation|undefined> }>()
const emit = defineEmits<{ close:[]; done:[result:{sent?:number;file?:Blob}] }>()
const request = useRequest()
const action = shallowRef(props.action)
const fields = reactive<Filters>({})
const confirming = shallowRef(!props.action.fields?.length)
const conflict = shallowRef(false)
const pending = shallowRef(false)
const message = shallowRef('')
const error = shallowRef('')
const stop = new AbortController()
let previous = '', id = ''
for (const field of props.action.fields ?? []) {
  fields[field.key] = field.options ? Object.keys(field.options)[0] : ''
}
onUnmounted(() => stop.abort())
function review() {
  error.value = ''
  for (const field of action.value.fields ?? []) {
    const text = fields[field.key].trim()
    if (!text || field.max && Array.from(text).length > field.max) {
      error.value = field.label + '需填写 1 至 ' + field.max + ' 个字。'
      return
    }
    if (/[\p{Cc}\p{Cf}]/u.test(text)) {
      error.value = field.label+'需用单行纯文本，请移除换行及控制字符。'
      return
    }
    if ((field.key==='name' && /[<>&"']/.test(text)) || (action.value.path==='players/note' && /[<>]/.test(text))) {
      error.value = field.label+'中含有不允许的特殊字符。'
      return
    }
    fields[field.key] = text
  }
  confirming.value = true
}
async function reload() {
  if (pending.value) return
  pending.value = true
  try {
    const fresh = await props.recheck()
    if (!fresh) {
      error.value = '无法核对原操作，请取消并返回列表重新查询。'
      return
    }
    action.value = fresh
    confirming.value = !fresh.fields?.length
    message.value = '已获取最新状态，请重新核对后再确认。'
    error.value = ''
    conflict.value = false
  } catch (err) { error.value = errorText(err) }
  finally { pending.value = false }
}
async function submit() {
  if (!confirming.value || pending.value || conflict.value) return
  const { path, params } = action.value
  const draft = { ...params, ...fields }
  // A lost response can be retried with the same key, even after reopening
  // the editing step. A changed target version is a new operation.
  const signature = JSON.stringify(draft)
  if (signature !== previous) { id = requestId(); previous = signature }
  pending.value = true
  error.value = ''
  try {
    const download = path === 'games/export'
    const result = await request<Blob|{sent?:number}>(path,{
      body:{...draft,requestId:id}, signal:stop.signal, download,
    })
    if (!stop.signal.aborted) emit('done',result instanceof Blob ? {file:result} : result)
  } catch (err) {
    error.value = errorText(err)
    conflict.value = err instanceof RequestError && err.status === 409
  } finally { pending.value = false }
}
</script>

<template>
  <ElDialog :model-value="true" :title="confirming ? '请核对 · '+action.label : action.label"
    width="464px" align-center :show-close="false" :close-on-click-modal="false"
    :close-on-press-escape="!pending" @close="emit('close')">
    <p v-if="error" role="alert" class="notice bad">{{ error }}</p>
    <p v-else-if="message" role="status" class="notice">{{ message }}</p>
    <dl>
      <div v-for="[key,value] in action.target" :key><dt>{{ key }}</dt><dd>{{ value }}</dd></div>
      <template v-if="confirming">
        <div v-for="field in action.fields" :key="field.key">
          <dt>{{ field.label }}</dt><dd>{{ field.options?.[fields[field.key]] || fields[field.key] }}</dd>
        </div>
      </template>
    </dl>
    <form v-if="!confirming" @submit.prevent="review">
      <label v-for="field in action.fields" :key="field.key">
        {{ field.label }}
        <select v-if="field.options" v-model="fields[field.key]" :aria-label="field.label" required>
          <option v-for="(title,code) in field.options" :key="code" :value="code">{{ title }}</option>
        </select>
        <input v-else-if="field.key === 'name'" :aria-label="field.label" v-model="fields[field.key]" required autocomplete="off">
        <textarea v-else v-model="fields[field.key]" :aria-label="field.label" required rows="4" autocomplete="off"></textarea>
        <small v-if="field.max" class="muted">{{ field.hint }} {{ Array.from(fields[field.key]).length }} / {{ field.max }}</small>
      </label>
      <div class="actions"><ElButton @click="emit('close')">取消</ElButton><ElButton type="primary" native-type="submit">下一步</ElButton></div>
    </form>
    <template v-else>
      <p :class="action.danger ? 'risk' : 'muted'">{{ action.warning }}</p>
      <div class="actions">
        <ElButton :disabled="pending" @click="emit('close')">取消</ElButton>
        <ElButton v-if="conflict" type="primary" :loading="pending" @click="reload">重新核对</ElButton>
        <template v-else>
          <ElButton v-if="action.fields?.length" :disabled="pending" @click="confirming=false; error=''">返回修改</ElButton>
          <ElButton :type="action.danger ? 'danger' : 'primary'" :loading="pending" @click="submit">
            {{ action.path === 'games/export' ? '确认导出' : '确认'+action.label }}
          </ElButton>
        </template>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.actions {display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:20px}
.actions :deep(.el-button) {margin-left:0}
label+label {margin-top:12px}
textarea {box-sizing:border-box;width:100%;padding:12px;font:inherit;color:inherit;resize:vertical;border:1px solid #d4dfd9;border-radius:8px}
dd {white-space:pre-wrap}
.risk {color:var(--red)}
@media(max-width:500px){
  .actions :deep(.el-button) {padding-inline:8px}
  textarea {font-size:16px}
}
</style>
