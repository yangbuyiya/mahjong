<script setup lang="ts">
import { computed } from 'vue'
import { ElButton } from 'element-plus'
const props = defineProps<{ data: { page: number; pageSize: number; total: number }; loading: boolean }>()
const emit = defineEmits<{ turn: [number] }>()
const pages = computed(() => Math.ceil(props.data.total / props.data.pageSize))
</script>

<template>
  <div class="pager">
    <span>共 {{ data.total }} 条</span>
    <template v-if="pages > 1">
      <ElButton :disabled="loading || data.page <= 1" @click="emit('turn', data.page - 1)">上一页</ElButton>
      <span>{{ data.page }} / {{ pages }}</span>
      <ElButton :disabled="loading || data.page >= pages" @click="emit('turn', data.page + 1)">下一页</ElButton>
    </template>
  </div>
</template>

<style scoped>
.pager {display:flex; align-items:center; gap:10px; color:var(--muted); font-size:13px; padding:14px var(--pad)}
.pager span:first-child {margin-right:auto}
</style>
