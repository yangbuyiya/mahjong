<script setup lang="ts">
import { ElButton, ElDialog } from 'element-plus'
import type { Operation } from './operations'
defineProps<{ action:Operation }>()
const emit = defineEmits<{ close:[]; confirm:[] }>()
</script>

<template>
  <ElDialog :model-value="true" :title="'请核对 · '+action.label" width="464px" align-center
    :show-close="false" :close-on-click-modal="false" @close="emit('close')">
    <dl>
      <div v-for="[label,value] in action.target" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
    </dl>
    <p :class="action.danger ? 'negative' : 'muted'">{{ action.warning }}</p>
    <template #footer>
      <ElButton @click="emit('close')">取消</ElButton>
      <ElButton type="primary" @click="emit('confirm')">确认</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
dd {white-space:pre-wrap;min-width:0}
dl {max-height:50dvh;overflow:auto}
</style>
