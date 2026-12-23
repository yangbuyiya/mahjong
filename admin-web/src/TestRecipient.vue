<script setup lang="ts">
import { shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import type { Operation } from './operations'
import { modes } from './mail'

const props = defineProps<{ self:string; disabled:boolean; retry:number }>()
const emit = defineEmits<{ review:[Operation] }>()
const target = shallowRef<'self'|'custom'>('self')
const email = shallowRef('')
const error = shallowRef('')
function clear() {
  error.value = ''
  email.value = ''
}
// Single-line browser inputs silently remove line breaks when pasting.
function paste(event:ClipboardEvent) {
  if (/[\r\n]/.test(event.clipboardData?.getData('text') || '')) {
    event.preventDefault()
    email.value = ''
    error.value = '邮箱不能含换行。'
  }
}
function review() {
  if (props.disabled) return
  const raw = email.value
  if (target.value === 'custom' && (raw.length > 254 || !/^[^\s,;<>:@"]{1,64}@[^\s,;<>:@"]+\.[^\s,;<>:@"]+$/.test(raw))) {
    error.value = '请填写一个完整邮箱，不含空格、显示名或其他收件人。'
    return
  }
  emit('review',{
    label:'发送测试邮件', path:'mail/test', params:{target:target.value,email:target.value === 'self' ? '' : raw},
    target:[['收件方式',modes[target.value]],['仅发送至',target.value === 'self' ? props.self : raw]],
    warning:'仅向以上邮箱发送一封固定内容的测试邮件，不含验证码。本次选择不会影响其他邮件。',
  })
  clear()
  target.value = 'self'
}
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div><h2>测试发信</h2><p class="muted">仅本次使用指定邮箱。每人每分钟 1 封、每小时 5 封，全站每小时 10 封。</p></div>
    </div>
    <form class="controls" autocomplete="off" @submit.prevent="review">
      <label class="choice"><input type="radio" v-model="target" value="self" aria-label="本人注册邮箱" @change="clear">本人注册邮箱 {{ self }}</label>
      <label class="choice"><input type="radio" v-model="target" value="custom" aria-label="自定义邮箱" @change="clear">自定义邮箱</label>
      <label v-if="target === 'custom'">测试收件邮箱
        <input v-model="email" type="text" inputmode="email" autocapitalize="off" :spellcheck="false" autocomplete="off"
          aria-label="测试收件邮箱" placeholder="仅一个邮箱" @paste="paste" @input="error=''">
      </label>
      <ElButton type="primary" native-type="submit" :disabled>发送测试邮件</ElButton>
    </form>
    <p v-if="error" class="info negative" role="alert">{{ error }}</p>
    <p v-if="retry" class="info muted">还需等待 {{ retry }} 秒后可重试。</p>
  </section>
</template>
