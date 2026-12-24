<script setup lang="ts">
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { count, time } from './contracts'
import { admission, deployments, sources, type Voice } from './runtime'
import { useRuntime } from './useRuntime'
import MaintenanceDialog from './MaintenanceDialog.vue'

defineProps<{superAdmin:boolean}>()
const {data,loading,error,load,action,issue,message,busy,review,submit,close} = useRuntime<Voice>('voice')
const policies = {auto:'自动连接',relay:'强制中转'}
const toggle = (enabled:boolean)=>enabled?'关闭全服语音':'开启全服语音'
const canSwitch = (v:Voice)=>v.available && v.reason!=='unavailable' && (v.enabled || v.deployment==='ok')
function check() {
  if (!data.value) return
  void review(data.value.version,current=>{
    if (!canSwitch(current)) return '语音服务当前受限，请核实部署状态。'
    return {
      label:toggle(current.enabled),path:'voice/toggle',danger:current.enabled,
      params:{version:String(current.version),enabled:current.enabled?'0':'1'},
      target:[
        ['全服开关',current.enabled?'开启 → 关闭':'关闭 → 开启'],
        ['实际状态',admission[current.reason]],['参与人数',count(current.participants)+' 人（含只听）'],
        ['通话房间',count(current.rooms)+' 桌'],['核对时间',time(current.now)+' 北京时间'],
      ],
      warning:current.enabled
        ? '立即结束所有通话并禁止新加入。牌局、报牌和倒计时继续。已经签发的中转凭据可能在到期前仍有效。'
        : '仅符合条件的玩家可手动重新加入，默认只听。正式维护期间仍暂停语音。',
    }
  })
}
</script>

<template>
  <div class="detail maintenance voice">
    <p v-if="error" class="notice bad" role="alert">{{ error }} 数据可能已过期。<button @click="load()">重试</button></p>
    <p v-if="issue" class="notice bad" role="alert">{{ issue }}</p>
    <p v-else-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="!data && loading" class="panel empty">正在读取语音状态…</p>
    <template v-if="data">
      <section class="panel">
        <div class="panel-head">
          <div><h2>好友房语音
            <span class="pill" :class="data.reason==='ok'?'success':'pending'">{{ admission[data.reason] }}</span>
          </h2><p class="muted">北京时间 · {{ time(data.now) }} 更新</p></div>
          <ElButton :icon="RefreshRight" :disabled="busy || loading" @click="load()">刷新</ElButton>
        </div>
        <dl class="facts">
          <div><dt>参与人数（含只听）</dt><dd>{{ count(data.participants) }} 人</dd></div>
          <div><dt>通话房间</dt><dd>{{ count(data.rooms) }} 桌</dd></div>
          <div><dt>语音信令连接</dt><dd>{{ count(data.voiceConnections) }}</dd></div>
        </dl>
        <p class="info muted">只统计已加入通话的玩家。信令连接还包括正在验证座位的连接。</p>
      </section>
      <section class="panel">
        <div class="panel-head">
          <h2>全服开关 <span class="pill" :class="data.enabled && data.available?'success':'pending'">{{ !data.available?'无法核实':data.enabled?'开启':'关闭' }}</span></h2>
          <ElButton v-if="superAdmin" :type="data.enabled?'danger':'primary'" :disabled="busy || !!error || !canSwitch(data)" @click="check">{{ toggle(data.enabled) }}</ElButton>
        </div>
        <p class="info negative" v-if="!data.available">无法核实语音设置，请联系维护人员检查存储。</p>
        <dl class="facts">
          <div><dt>语音部署</dt><dd>{{ deployments[data.deployment] }}</dd></div>
          <div><dt>连接策略</dt><dd>{{ data.policy ? policies[data.policy]+' · '+data.policy : '未确定' }}</dd></div>
          <div><dt>中转配置</dt><dd>{{ data.turnConfigured?'已配置':'未配置' }}</dd></div>
        </dl>
        <p class="info muted">实际加入还受维护状态、站点来源和座位资格限制。中转配置需通过实际通话验证。</p>
      </section>
      <section class="panel">
        <div class="panel-head"><div>
          <h2>Coturn 中转流量 <span class="pill" :class="data.turn.status==='ok'?'success':data.turn.status==='error'?'failure':'pending'">{{ sources[data.turn.status] }}</span></h2>
          <p v-if="data.turn.sampledAt!=null" class="muted">北京时间 · {{ time(data.turn.sampledAt) }} 采样</p>
        </div></div>
        <div class="summary" v-if="data.turn.status==='ok' || data.turn.status==='reset'">
          <div><h3>从客户端累计接收</h3><strong>{{ count(data.turn.receivedBytes) }} B</strong></div>
          <div><h3>向客户端累计发送</h3><strong>{{ count(data.turn.sentBytes) }} B</strong></div>
        </div>
        <p v-else class="info">{{ data.turn.status==='off'?'如需查看用量，请维护人员单独启用本机 Coturn 统计。':'请检查本机统计和采集服务。计量异常不影响通话。' }}</p>
        <p class="info muted">仅含该实例已结束会话的客户端侧累计字节，共享实例也会包含其他业务。直连不计入，通话结束后才更新。</p>
      </section>
    </template>
    <MaintenanceDialog v-if="action && superAdmin" :action @close="close" @confirm="submit()"/>
  </div>
</template>

<style scoped>
.voice .panel-head {align-items:center}
.pill {vertical-align:middle;margin-left:5px}
.voice .facts {grid-template-columns:repeat(3,minmax(0,1fr))}
.facts dd {font-size:18px;font-weight:600}
@media(max-width:720px){
  .voice .facts {grid-template-columns:minmax(0,1fr)}
  .facts dd {font-size:14px}
  .panel-head p {font-size:12px}
}
</style>
