<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { RefreshRight } from '@element-plus/icons-vue'
import { causes } from './contracts'
import {
  penalties, query, score, stamp, statuses, terms, useNavigation,
  type Filters, type Operation, type Player, type PlayerDetail,
} from './operations'
import { useResource } from './useResource'
import ActionDialog from './ActionDialog.vue'
import PlayerRecords from './PlayerRecords.vue'

const props = defineProps<{target:Filters}>()
const {member,open} = useNavigation()
const operator = member.role !== 'viewer'
const {data,error,loading,load} = useResource<PlayerDetail>(()=>'players/detail?'+query(props.target))
const player = computed(()=>data.value?.player)
const stats = computed(()=>data.value?.stats)
const operation = shallowRef<Operation>()
const message = shallowRef('')
const records = shallowRef(0)
const reason = (...keys:(keyof typeof causes)[]) => ({
  key:'reason', label:'操作原因', options:Object.fromEntries(keys.map(key=>[key,causes[key]])),
})
function available(p: Player): Operation[] {
  if (!operator) return []
  const params = {uid:String(p.uid),version:p.version}
  const target:Operation['target'] = [['玩家编号',String(p.uid)],['昵称',p.name],['邮箱',p.email]]
  const list:Operation[] = [{
    label:'添加备注',path:'players/note',params,target,
    fields:[{key:'text',label:'备注内容',max:300,hint:'请用单行文字，不填密码、验证码和联系方式。'}],
    warning:'仅内部处理人员可查看。记录会保留你的编号和提交时间，追加后不能修改。',
  }]
  if (p.protected) return list
  const state:Operation['target'] = [...target,['当前状态',statuses[p.status]+(p.room ? ' · 房间 '+p.room.code+' · 第 '+p.room.round+' 局' : '')]]
  list.push({
    label:'纠正昵称',path:'players/rename',params,target:state,
    fields:[{key:'name',label:'新昵称',max:12,hint:'按游戏昵称规则填写。'},reason('inappropriate')],
    warning:'立即更新账号与好友显示。当前开局名单、既往战绩和积分保持原样。',
  },{
    label:'强制下线',path:'players/disconnect',params,target:state,
    fields:[reason('security','disruption')],danger:true,
    warning:'立即撤销所有设备的游戏登录、排队和语音资格。账号不会因此被封禁，仍可按原规则重新登录和接回座位。',
  })
  if (!p.ban) {
    const durations:Filters = {...terms}
    if (member.role !== 'super') delete durations.permanent
    list.push({
      label:'封禁账号',path:'players/ban',params,danger:true,
      target:[...state,['生效方式',p.inGame?'本局结束后生效':'立即生效']],
      fields:[{key:'duration',label:'封禁期限',options:durations},reason('cheating','abuse','disruption','security')],
      warning:(p.inGame?'允许打完当前局，结算或作废后立即生效，不能参加下一局。':'立即退出游戏和语音。')+
        '仅限制该注册账号，期限从实际生效时算起，每天按 24 小时计算。',
    })
  } else if (p.ban.duration !== 'permanent' || member.role === 'super') {
    const pending = p.ban.status==='pending'
    list.push({
      label:pending?'取消封禁':'解除封禁',path:'players/unban',params:{...params,banId:String(p.ban.id)},
      target:[...state,['原处罚',terms[p.ban.duration]+' · '+penalties[p.ban.status]]],
      fields:[reason('appeal','correction')],
      warning:pending?'取消后，本局结束时不再触发该处罚。':'立即解除限制。玩家需重新登录，历史记录将保留。',
    })
  }
  return list
}
const actions = computed(()=>player.value ? available(player.value) : [])
async function recheck() {
  const fresh = await load()
  const old = operation.value
  if (!fresh || !old) return
  return available(fresh.player).find(a=>a.label===old.label && a.params.banId===old.params.banId)
}
async function done() {
  const action = operation.value
  message.value = action?.path==='players/ban' && player.value?.inGame
    ? '已登记封禁，本局结束后生效。' : action?.label+'成功。'
  operation.value = undefined
  records.value++
  await load()
}
</script>

<template>
  <div class="detail">
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="error" role="alert" class="notice bad">{{ error }} <ElButton link type="primary" @click="load()">重试</ElButton></p>
    <p v-else-if="!data" class="panel empty">正在读取玩家资料…</p>
    <template v-if="player && stats">
      <section class="panel">
        <div class="panel-head">
          <div class="person">
            <span class="avatar">{{ Array.from(player.name)[0] }}</span>
            <div><h2>{{ player.name }}</h2><p class="muted">玩家编号 {{ player.uid }}</p></div>
          </div>
          <ElButton :icon="RefreshRight" :loading @click="load();records++">刷新</ElButton>
        </div>
        <dl class="facts">
          <div><dt>脱敏邮箱</dt><dd>{{ player.email }}</dd></div>
          <div><dt>在线状态</dt><dd>{{ statuses[player.status] }}{{ player.reserved?' · 离线保座':'' }}</dd></div>
          <div><dt>注册时间</dt><dd>{{ stamp(player.registeredAt) }}</dd></div>
          <div><dt>最近游戏登录</dt><dd>{{ stamp(player.lastLoginAt) }}</dd></div>
          <div><dt>所在房间</dt><dd>
            <template v-if="player.room">{{ player.room.code }}
              <ElButton type="primary" link @click="open({area:'rooms',detail:{code:player.room.code,instance:player.room.instance}})">查看房间</ElButton>
            </template><template v-else>未入座</template>
          </dd></div>
          <div><dt>封禁状态</dt><dd><span :class="['pill',player.ban?.status]">{{ penalties[player.ban?.status || 'none'] }}</span>
            {{ player.ban ? terms[player.ban.duration] : '' }}
          </dd></div>
          <div v-if="player.ban"><dt>生效时间</dt><dd>{{ stamp(player.ban.startsAt,'本局结束后生效') }}</dd></div>
          <div v-if="player.ban"><dt>到期时间</dt><dd>{{ player.ban.duration==='permanent'?'永久':stamp(player.ban.expiresAt,'生效后计算') }}</dd></div>
        </dl>
        <div v-if="operator" class="commands">
          <ElButton v-for="item in actions" :key="item.path" :disabled="loading || !!error"
            :type="item.danger?'danger':'primary'" plain @click="message='';operation=item">{{ item.label }}</ElButton>
          <small v-if="player.protected" class="muted">本人及现任管理员仅可追加备注。</small>
          <small v-else-if="player.ban?.duration==='permanent' && member.role!=='super'" class="muted">永久封禁仅超级管理员可解除。</small>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><h2>战绩统计</h2>
          <ElButton type="primary" link @click="open({area:'games',filters:{uid:String(player.uid)}})">查看战绩</ElButton>
        </div>
        <dl class="facts stats">
          <div><dt>参赛局数</dt><dd>{{ stats.count }}</dd></div>
          <div><dt>正分胜率</dt><dd>{{ stats.count?(100*stats.wins/stats.count).toFixed(1)+'%':'暂无记录' }}</dd></div>
          <div><dt>净分</dt><dd>{{ score(stats.score) }}</dd></div>
          <div><dt>自摸次数</dt><dd>{{ stats.zimo }}</dd></div>
        </dl>
      </section>
      <PlayerRecords v-if="operator" :key="records" :uid="player.uid"/>
      <p class="muted">若忘记密码，请玩家在游戏登录页选择「忘记密码？」，由本人通过原邮箱验证。</p>
    </template>
    <ActionDialog v-if="operation" :action="operation" :recheck @close="operation=undefined" @done="done"/>
  </div>
</template>

<style scoped>
.person {display:flex;gap:14px;align-items:center;min-width:0;overflow-wrap:anywhere}
.avatar {display:grid;place-items:center;width:50px;height:50px;flex:none;border-radius:50%;background:#e1efe7;color:var(--green);font-size:21px;font-weight:600}
.stats dd {font-size:21px;color:var(--green)}
</style>
