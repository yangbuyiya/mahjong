<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { ElButton, ElDialog } from 'element-plus'
import { changes, roles, type Lookup, type Role, type Member } from './contracts'
import { RequestError, errorText, useRequest } from './api'

const props = defineProps<{ selected: Member | null; actor: number }>()
const emit = defineEmits<{ close: []; changed: [number]; refresh: [] }>()
const request = useRequest()
const uid = shallowRef(String(props.selected?.uid ?? ''))
const lookup = shallowRef<Lookup>()
const user = computed(() => lookup.value?.user)
const role = shallowRef<Role | 'remove'>('viewer')
const reason = shallowRef<keyof typeof changes>('appointment')
const confirming = shallowRef(false)
const loading = shallowRef(false)
const conflict = shallowRef(false)
const error = shallowRef('')
const title = computed(() => confirming.value ? '确认权限变更' : props.selected ? '调整权限' : '添加管理员')

async function find() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const result = await request<Lookup>('admins/lookup?uid=' + encodeURIComponent(uid.value), {activity:true})
    lookup.value = result
    conflict.value = false
    role.value = result.user.role === 'viewer' ? 'admin' : 'viewer'
    reason.value = result.user.role ? 'transfer' : 'appointment'
  } catch (err) { error.value = errorText(err) }
  finally { loading.value = false }
}
async function save() {
  if (!lookup.value || !confirming.value || loading.value) return
  loading.value = true
  error.value = ''
  const target = lookup.value.user.uid
  try {
    await request('admins/change', {body:{
      uid: String(target), role: role.value, version: String(lookup.value.version), reason: reason.value,
    }})
    emit('changed', target)
  } catch (err) {
    error.value = errorText(err)
    confirming.value = false
    if (err instanceof RequestError && err.status === 409) {
      conflict.value = true
      lookup.value = undefined
      emit('refresh')
    }
  } finally { loading.value = false }
}
onMounted(() => { if (props.selected) void find() })
</script>

<template>
  <ElDialog :model-value="true" :title width="438px" align-center :show-close="false"
    :close-on-click-modal="false" :close-on-press-escape="!loading" @close="emit('close')">
    <p v-if="error" class="notice bad" role="alert">{{ error }}</p>
    <form v-if="!user" @submit.prevent="find">
      <label>玩家编号<input v-model.trim="uid" aria-label="玩家编号" pattern="[1-9][0-9]{0,15}" inputmode="numeric" :disabled="loading || !!selected" placeholder="请输入完整编号" required></label>
      <p class="muted">请向同事确认游戏账号页的玩家编号。</p>
      <div class="foot">
        <ElButton :disabled="loading" @click="emit('close')">取消</ElButton>
        <ElButton type="primary" native-type="submit" :loading="loading">{{ conflict ? '重新核对' : '查找账号' }}</ElButton>
      </div>
    </form>
    <template v-else>
      <dl>
        <div><dt>玩家编号</dt><dd>{{ user.uid }}</dd></div>
        <div><dt>昵称</dt><dd>{{ user.name }}</dd></div>
        <div><dt>邮箱</dt><dd>{{ user.email }}</dd></div>
        <div><dt>当前角色</dt><dd>{{ user.role ? roles[user.role] : '未授权' }}</dd></div>
        <template v-if="confirming">
          <div><dt>目标角色</dt><dd>{{ role === 'remove' ? '撤销授权' : roles[role] }}</dd></div>
          <div><dt>变更原因</dt><dd>{{ changes[reason] }}</dd></div>
        </template>
      </dl>
      <template v-if="confirming">
        <p>{{ actor === user.uid ? '你正在修改自己的权限，确认后将退出后台。' : '确认后立即生效，该账号需重新登录后台。' }}</p>
        <div class="foot">
          <ElButton :disabled="loading" @click="confirming = false">返回修改</ElButton>
          <ElButton :type="role === 'remove' ? 'danger' : 'primary'" :loading="loading" @click="save">确认变更</ElButton>
        </div>
      </template>
      <template v-else>
        <label>目标角色
          <select v-model="role" aria-label="目标角色">
            <option v-for="(name, key) in roles" :key :value="key" :disabled="key === user.role">{{ name }}</option>
            <option v-if="user.role" value="remove">撤销授权</option>
          </select>
        </label>
        <label>变更原因
          <select v-model="reason" aria-label="变更原因">
            <option v-for="(name, key) in changes" :key :value="key">{{ name }}</option>
          </select>
        </label>
        <div class="foot">
          <ElButton @click="emit('close')">取消</ElButton>
          <ElButton type="primary" :disabled="role === user.role" @click="confirming = true; error = ''">下一步</ElButton>
        </div>
      </template>
    </template>
  </ElDialog>
</template>

<style scoped>
.foot {display:flex;justify-content:flex-end;margin-top:22px}
label,.muted {margin-top:12px}
dl {margin-top:6px}
</style>
