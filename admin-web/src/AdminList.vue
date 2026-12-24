<script setup lang="ts">
import { onMounted, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { Plus } from '@element-plus/icons-vue'
import { roles, type Member, type Members } from './contracts'
import { useRequest, errorText } from './api'
import GrantDialog from './GrantDialog.vue'
import Paging from './Paging.vue'

const props = defineProps<{ member: Member }>()
const emit = defineEmits<{ revoked: [] }>()
const request = useRequest()
const data = shallowRef<Members>()
const error = shallowRef('')
const message = shallowRef('')
const loading = shallowRef(false)
const selected = shallowRef<Member | null>()
async function get(page = 1) {
  loading.value = true
  error.value = ''
  try { data.value = await request<Members>('admins?page=' + page, {activity:true}) }
  catch (err) { error.value = errorText(err); data.value = undefined }
  finally { loading.value = false }
}
function changed(uid: number) {
  selected.value = undefined
  if (uid === props.member.uid) { emit('revoked'); return }
  message.value = '已更新玩家 ' + uid + ' 的后台权限。'
  void get()
}
onMounted(() => get())
</script>

<template>
  <p v-if="message" class="notice" role="status">{{ message }}</p>
  <section class="panel">
    <div class="panel-head">
      <div><h2>授权名单</h2><p class="muted">仅授权给已核实的内部人员</p></div>
      <ElButton type="primary" :icon="Plus" :disabled="loading" @click="selected = null">添加管理员</ElButton>
    </div>
    <div v-if="error" class="empty" role="alert">{{ error }}<ElButton @click="get()">重试</ElButton></div>
    <template v-else-if="data">
      <table aria-label="管理员列表">
        <thead><tr><th>玩家编号</th><th>昵称</th><th>邮箱</th><th>角色</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="user in data.items" :key="user.uid">
            <td data-label="玩家编号">{{ user.uid }}</td>
            <td data-label="昵称"><strong>{{ user.name }}{{ member.uid === user.uid ? '（本人）' : '' }}</strong></td>
            <td data-label="邮箱">{{ user.email }}</td>
            <td data-label="角色"><span :class="['pill', user.role]">{{ roles[user.role] }}</span></td>
            <td data-label="操作"><ElButton type="primary" link :disabled="loading" @click="selected = user">调整权限</ElButton></td>
          </tr>
        </tbody>
      </table>
      <Paging :data :loading @turn="get"/>
    </template>
    <p v-else class="empty">正在读取授权名单…</p>
  </section>
  <GrantDialog v-if="selected !== undefined" :selected :actor="member.uid"
    @changed="changed" @close="selected = undefined" @refresh="get()" />
</template>
