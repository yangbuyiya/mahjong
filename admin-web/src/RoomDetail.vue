<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { causes, duration, time } from './contracts'
import { modes, phases, query, roomStates, stamp, useNavigation, variants, winds,
  type Filters, type Operation, type Room, type RoomDetail } from './operations'
import { useResource } from './useResource'
import ActionDialog from './ActionDialog.vue'

const props = defineProps<{target:Filters}>()
const {member,open} = useNavigation()
const {data,loading,error,load,freeze} = useResource<RoomDetail>(()=>'rooms/detail?'+query(props.target),true)
const room = computed(()=>data.value?.room)
const message = shallowRef('')
const ended = shallowRef(false)
const operation = shallowRef<Operation>()
const seatType = (p:RoomDetail['seats'][number]) => {
  if (!p.bot) return p.uid ? '注册玩家' : '游客'
  return p.filler ? '补位电脑' : room.value?.mode==='practice' ? '电脑' : '离席代打'
}
function action(r:Room, notify:boolean):Operation {
  const params = {code:r.code,instance:r.instance,version:r.version}
  const target:Operation['target'] = [
    ['房号',r.code],['玩法',variants[r.variant]+' · '+modes[r.mode]],
    ['当前局次','第 '+r.round+' 局 · '+roomStates[r.status]],
    ['席位',r.humans+' 位真人 · '+r.online+' 位在线 · '+r.bots+' 位电脑'],
  ]
  if (notify) return {
    label:'发送通知',path:'rooms/notify',params,target,
    fields:[{key:'text',label:'通知内容',max:120,hint:'仅限单行纯文本，同房每 10 秒最多一条。'}],
    warning:'仅发送给这间房当前在线的真人，离线和后续入座的玩家不会补收。',
  }
  const impact = r.status==='waiting' ? '候场解散不产生成绩。'
    : r.status==='over' ? '当前局已结算，成绩保留。'
    : '未结算的当前局将作废，临时分差不入账，本局待生效的封禁同时生效。'
  return {
    label:'解散房间',path:'rooms/dissolve',params,target,danger:true,
    fields:[{key:'reason',label:'操作原因',options:{
      stuck:causes.stuck,violation:causes.violation,requested:causes.requested,other:causes.other,
    }}],
    warning:impact+'所有人离桌，保座、邀请和语音立即结束。既往已结算成绩保留，解散后无法恢复。',
  }
}
function start(notify:boolean) {
  if (!room.value) return
  freeze(true)
  message.value = ''
  operation.value = action(room.value,notify)
}
async function recheck() {
  const fresh = await load()
  const notify = operation.value?.path==='rooms/notify'
  if (!fresh || (notify && !fresh.room.online)) return
  return action(fresh.room,notify)
}
function close() { operation.value=undefined; freeze(false) }
function done({sent}:{sent?:number}) {
  if (operation.value?.path==='rooms/dissolve') {
    operation.value=undefined
    ended.value=true
    data.value=undefined
    message.value='房间已解散，已结算的成绩保留。'
  } else {
    message.value = sent ? '已向 '+sent+' 个在线连接提交通知，无法确认是否已读。' : '本次未发送到任何在线连接。'
    close()
  }
}
</script>

<template>
  <div class="detail">
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="error" class="notice bad" role="alert">{{ error }} {{ data?'当前数据可能已过期。':'' }}
      <ElButton link type="primary" @click="load()">重试</ElButton>
    </p>
    <p v-else-if="!data && !ended" class="panel empty">正在读取房间…</p>
    <template v-if="data && room">
      <section class="panel">
        <div class="panel-head">
          <div><h2>房间 {{ room.code }} <span class="pill" :class="{success:room.active}">{{ room.active?'活跃房间':'无人在线' }}</span></h2>
            <p class="muted">{{ variants[room.variant] }} · {{ modes[room.mode] }} · {{ roomStates[room.status] }}</p>
          </div>
          <ElButton :loading :icon="RefreshRight" @click="load()">刷新</ElButton>
        </div>
        <p v-if="room.abnormal.length" class="warning" role="status">{{ room.abnormal.join(' · ') }}。请核对进度，系统不会自动解散。</p>
        <dl class="facts">
          <div><dt>房主</dt><dd>{{ room.hostSeat==null?'无房主':data.seats.find(p=>p.seat===room?.hostSeat)?.name || '未知' }}</dd></div>
          <div><dt>局次</dt><dd>第 {{ room.round }} 局</dd></div>
          <div><dt>约局进度</dt><dd>{{ room.series ? '第 '+room.series.number+' 组 · '+room.series.index+' / '+room.series.length : '无约局' }}</dd></div>
          <div><dt>真人在线</dt><dd>{{ room.online }} / {{ room.humans }} · 电脑 {{ room.bots }}</dd></div>
          <div><dt>当前阶段</dt><dd>{{ data.phase ? phases[data.phase] : '候场' }}{{ data.turn==null?'':' · '+winds[data.turn] }}</dd></div>
          <div><dt>剩余牌数</dt><dd>{{ data.remaining ?? '未开局' }}</dd></div>
          <div><dt>建房时间</dt><dd>{{ stamp(room.createdAt) }}</dd></div>
          <div><dt>建房时长</dt><dd>{{ room.createdAt==null?'暂无记录':duration(Math.max(0,data.generatedAt-room.createdAt)) }}</dd></div>
          <div><dt>最近推进</dt><dd>{{ stamp(room.lastProgressAt) }}</dd></div>
          <div><dt>最近采样</dt><dd>{{ time(data.generatedAt) }}</dd></div>
          <div><dt>当前截止时间</dt><dd>{{ stamp(data.deadline,'暂无时钟') }}</dd></div>
          <div><dt>异常标记</dt><dd>{{ room.abnormal.join('、') || '未标记' }}</dd></div>
        </dl>
        <div v-if="member.role!=='viewer'" class="commands">
          <ElButton type="primary" :disabled="!room.online || !!error" @click="start(true)">发送通知</ElButton>
          <ElButton type="danger" plain :disabled="!!error" @click="start(false)">解散房间</ElButton>
          <span v-if="!room.online" class="muted">暂无在线真人，不能发送通知。</span>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><h2>座位与连接</h2><span class="muted">游戏往返延迟</span></div>
        <table aria-label="座位与连接">
          <thead><tr><th>座位</th><th>昵称</th><th>身份</th><th>玩家编号</th><th>状态</th><th>延迟</th></tr></thead>
          <tbody><tr v-for="s in data.seats" :key="s.seat">
            <td data-label="座位">{{ winds[s.seat] }} {{ room.hostSeat===s.seat?' · 房主':'' }}</td>
            <td data-label="昵称"><strong>{{ s.name }}</strong></td><td data-label="身份">{{ seatType(s) }}</td>
            <td data-label="玩家编号">
              <ElButton v-if="s.uid" link type="primary" @click="open({area:'players',detail:{uid:String(s.uid)}})">{{ s.uid }} · 查看玩家</ElButton>
              <span v-else>—</span>
            </td>
            <td data-label="状态">{{ s.bot?'电脑操作':s.online?'在线':'离线保座' }}{{ s.recovering?' · 临时代打':s.trustee?' · 托管':'' }}</td>
            <td data-label="延迟">{{ s.bot?'不适用':s.latency==null?'暂无样本':s.latency+' ms' }}</td>
          </tr></tbody>
        </table>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>最近公开操作</h2><p class="muted">仅本局最近 20 条 · 记录始于 {{ stamp(data.coverageSince) }}</p></div></div>
        <ol v-if="data.events.length">
          <li v-for="(item,index) in data.events" :key="index"><span class="muted">{{ time(item.at).slice(-8) }}</span>{{ item.text }}</li>
        </ol>
        <div v-else class="empty">本局尚无公开操作记录</div>
      </section>
    </template>
    <ActionDialog v-if="operation" :action="operation" :recheck @close="close" @done="done"/>
  </div>
</template>

<style scoped>
.warning {margin:0 var(--pad) 18px;border-radius:8px;color:#835013;background:#fff2de;padding:12px}
ol {list-style:none;margin:0;padding:0 var(--pad) 14px}
li {padding:11px 0;border-top:1px solid var(--line);display:flex;gap:18px}
</style>
