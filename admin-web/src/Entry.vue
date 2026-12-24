<script setup lang="ts">
import { computed, onUnmounted, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowRight, Check, CopyDocument, Key, Lock, Message, RefreshRight } from '@element-plus/icons-vue'
import { errorText, RequestError, useRequest } from './api'
import type { Session, State, Verification } from './contracts'

const props = defineProps<{ mode: State | 'retry' | 'pending'; message: string }>()
const emit = defineEmits<{ login: [Session]; reload: [note?: string] }>()
const request = useRequest()
const proof = shallowRef<Verification | null>(null)
const seconds = shallowRef(0)
const verifying = shallowRef(false)
const feedback = shallowRef('')
const copied = shallowRef(false)
const command = 'docker exec -it mahjong node server/admin/setup-code.js'
const titles = {
  disabled: '账号服务未开启', retry: '暂时无法连接', pending: '正在检查服务',
  setup: '初始化管理后台', login: '管理员登录',
}
const setup = computed(() => props.mode === 'setup')
let timer: number | undefined
let disposed = false
onUnmounted(() => { disposed = true; window.clearInterval(timer) })

function setCountdown(expires: number) {
  function tick() {
    seconds.value = Math.max(0, Math.ceil((expires - Date.now()) / 1000))
    if (seconds.value === 0 && !verifying.value) {
      window.clearInterval(timer)
      proof.value = null
      feedback.value = '确认已过期，请重新取码。'
    }
  }
  timer = window.setInterval(tick, 1000)
  tick()
}

async function submit(event: Event) {
  if (verifying.value) return
  const form = event.currentTarget as HTMLFormElement
  const fields = new FormData(form)
  const login = {
    email: String(fields.get('email')).trim(),
    password: String(fields.get('password')),
  }
  verifying.value = true
  feedback.value = ''
  form.reset()
  try {
    if (setup.value) {
      const result = await request<Verification>('setup/verify', {
        body: { ...login, code: String(fields.get('code')).trim() },
      })
      if (!disposed) { proof.value = result; setCountdown(result.expires) }
    } else {
      const session = await request<Session>('login', { body: login })
      if (!disposed) emit('login', session)
    }
  } catch (error) {
    if (setup.value && error instanceof RequestError && error.status === 409) emit('reload')
    else feedback.value = errorText(error)
  } finally { verifying.value = false }
}
async function finish(action: 'confirm' | 'cancel') {
  if (!proof.value || verifying.value) return
  verifying.value = true
  feedback.value = ''
  try {
    await request('setup/' + action, { body: {}, csrf: proof.value.csrf })
    if (!disposed) emit('reload', action === 'confirm' ? '初始化成功，请登录后台。' : '已取消，请重新取码。')
  } catch (error) {
    if (!disposed) emit('reload', errorText(error))
  } finally { verifying.value = false }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(command)
    copied.value = true
  } catch { feedback.value = '请选中命令，手动复制。' }
}
</script>

<template>
  <main class="entry">
    <article class="portal">
      <aside class="scene" style="--scene:url(/art/mountain.webp)">
        <div class="brand">
          <img src="/art/logo.webp" width="56" height="56" alt="">
          <div><strong>川湘麻将</strong><span>运营管理中心</span></div>
        </div>
      </aside>
      <section class="credentials">
        <div class="eyebrow"><i></i>内部工作台</div>
        <h1>{{ proof ? '核对管理员身份' : titles[mode] }}</h1>
        <p v-if="mode === 'disabled'" class="lead">请联系维护人员启用游戏账号服务，再使用后台。游客仍可正常游戏。</p>
        <p v-else-if="proof" class="lead">确认后，此账号将成为首位超级管理员，初始化入口随即关闭。</p>
        <p v-else-if="setup" class="lead">在服务器执行下方命令，领取一次性初始化码。使用本人的游戏账号验证身份。</p>
        <p v-else-if="mode === 'login'" class="lead">请使用已获授权的游戏账号登录。</p>

        <p v-if="feedback || message" class="notice" :class="{ bad: feedback || mode === 'retry' }" role="status">{{ feedback || message }}</p>
        <template v-if="proof">
          <dl>
            <div><dt>玩家编号</dt><dd>{{ proof.user.uid }}</dd></div>
            <div><dt>昵称</dt><dd>{{ proof.user.name }}</dd></div>
            <div><dt>邮箱</dt><dd>{{ proof.user.email }}</dd></div>
            <div><dt>授予角色</dt><dd>超级管理员</dd></div>
          </dl>
          <p class="muted">确认剩余时间 {{ seconds }} 秒</p>
          <div class="actions">
            <ElButton :disabled="verifying" @click="finish('cancel')">取消</ElButton>
            <ElButton type="primary" :loading="verifying" @click="finish('confirm')">确认初始化</ElButton>
          </div>
        </template>
        <form v-else-if="setup || mode === 'login'" autocomplete="off" @submit.prevent="submit">
          <template v-if="setup">
            <div class="command">
              <code>{{ command }}</code>
              <button type="button" class="icon-button" :aria-label="copied ? '已复制' : '复制命令'" @click="copy">
                <Check v-if="copied"/><CopyDocument v-else/>
              </button>
            </div>
            <label>初始化码<span class="field"><Key/><input name="code" required autocomplete="off" spellcheck="false" aria-label="初始化码" placeholder="输入一次性临时码"></span></label>
          </template>
          <label>游戏邮箱<span class="field"><Message/><input type="email" name="email" required autocomplete="off" autocapitalize="off" aria-label="游戏邮箱" placeholder="输入游戏账号邮箱"></span></label>
          <label>密码<span class="field"><Lock/><input type="password" name="password" required autocomplete="off" aria-label="密码" placeholder="输入账号密码"></span></label>
          <ElButton type="primary" native-type="submit" :loading="verifying">
            {{ setup ? '验证身份' : '登录后台' }}<ArrowRight aria-hidden="true" />
          </ElButton>
        </form>
        <ElButton v-else-if="mode !== 'pending'" :icon="RefreshRight" @click="emit('reload')">重新检查</ElButton>
        <p v-if="mode === 'login'" class="fine">后台会话独立，登录不会接管正在进行的牌局。</p>
      </section>
    </article>
  </main>
</template>

<style scoped>
.entry {
  min-height:100vh; min-height:100dvh; padding:clamp(24px,5vw,80px);
  display:grid; place-items:center;
  background: radial-gradient(ellipse at 18% 5%,#e6eee5,transparent 55%),#f4f3eb;
}
.portal {
  display:grid; grid-template-columns:1.1fr 1fr; width:min(100%,1030px);
  min-height:580px; overflow:hidden; border-radius:24px; background:white;
  box-shadow:0 26px 80px #12373121,0 0 0 1px #254e3810;
}
.scene {
  position:relative; padding:34px; background-color:#f7e8ce;
  background-image:linear-gradient(140deg,#fff5d9 9%,transparent 40%),var(--scene);
  background-size:cover; background-position:78% center;
}
.brand {color:#10493b}
.credentials {padding:clamp(32px,4vw,68px);align-self:center;min-width:0}
h1 {font-size:clamp(25px,2.35vw,32px);margin:12px 0 8px}
.lead {color:var(--muted);margin:0 0 26px;line-height:1.8}
form {display:grid; gap:19px}
.field {position:relative; display:block}
.field svg {position:absolute; left:14px; top:50%; transform:translateY(-50%); color:#77928c}
.field input {width:100%; height:48px; padding-left:42px; font-size:15px}
form :deep(.el-button) {width:100%; height:48px; margin-top:7px; font-size:16px}
form :deep(.el-button svg) {margin-left:8px; width:16px}
.command {display:flex; align-items:center; gap:10px; padding:10px 12px; background:#f3f6f3; color:var(--ink); border-radius:9px; font-size:13px}
.command code {min-width:0;overflow-wrap:anywhere;user-select:all}
.fine {color:var(--muted); margin:20px 0 0; font-size:13px}
.actions {display:flex;margin-top:20px}
.actions :deep(.el-button) {flex:1}
@media(max-width:760px){
  .entry {padding:0; background:white; display:block}
  .portal {display:block; width:100%; min-height:100vh; border-radius:0; box-shadow:none}
  .scene {height:clamp(125px,23vh,205px); padding:22px; display:flex; align-items:center; background-position:80% 36%; background-image:linear-gradient(90deg,#fff3d9 12%,#fff3d9d9 48%,transparent 68%),var(--scene)}
  .credentials {max-width:500px; margin:auto; padding:32px 24px}
  .lead {margin-bottom:20px}
  .field input {font-size:16px}
}
</style>
