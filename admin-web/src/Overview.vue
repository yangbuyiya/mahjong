<script setup lang="ts">
import { computed, defineAsyncComponent, h } from 'vue'
import { ElButton } from 'element-plus'
import { Calendar, Connection, DataBoard, House, Monitor, RefreshRight, User } from '@element-plus/icons-vue'
import { count, time, duration, servicePhases } from './contracts'
import { progress } from './site'
import { useOverview } from './useOverview'
import BackupAlert from './BackupAlert.vue'

defineProps<{superAdmin:boolean}>()

const Charts = defineAsyncComponent({
  loader: () => import('./Charts.vue'),
  loadingComponent: () => h('p', {class:'panel empty'}, '正在加载图表…'),
  errorComponent: () => h('a', {class:'panel empty', href:'/admin/'}, '图表加载失败，点击重新打开'),
  delay: 150, timeout: 15000,
})
const { overview, trends, service, days, error, loading, refresh } = useOverview()
const today = computed(() => trends.value?.series.at(-1))
const periods = [7, 30] as const
const tiles = computed(() => {
  const o = overview.value
  if (!o) return []
  return [
    {label:'注册账号', number:o.registered, icon:User, notes:['今日新增 ' + count(today.value?.registered)]},
    {label:'当前在线', number:o.onlineAccounts + o.onlineGuests, icon:Monitor, notes:['账号 ' + count(o.onlineAccounts), '游客 ' + count(o.onlineGuests)]},
    {label:'活跃房间', number:o.activeRooms, icon:House, notes:['匹配中 ' + count(o.queued) + ' 人']},
    {label:'今日结算', number:o.todayGames, icon:DataBoard, notes:['累计 ' + count(o.totalGames) + ' 局']},
  ]
})
</script>

<template>
  <div class="bar">
    <h2><i></i>实时概况</h2>
    <span class="muted" v-if="overview">{{ time(overview.generatedAt) }} 更新</span>
    <ElButton :icon="RefreshRight" :loading @click="refresh(true)">刷新</ElButton>
  </div>
  <p v-if="error" class="notice bad" role="alert">{{ error }} 当前显示的数据可能已过期。<button @click="refresh(true)">重试</button></p>
  <BackupAlert v-if="superAdmin && overview?.backupAlert" :alert="overview.backupAlert" link/>
  <a v-if="service || !loading" class="mode notice" :class="{limited:service?.phase!=='open'}" href="#serviceMode">
    <strong>{{ service ? servicePhases[service.phase] : '全服状态未确认' }}</strong>
    <span v-if="service">{{ progress(service) }}</span>
    <span v-if="service?.expectedAt">{{ service.expectedAt > service.now ? '预计恢复 ' + time(service.expectedAt) : '维护仍在进行' }}</span>
    <b>查看维护进度 ›</b>
  </a>
  <div v-if="overview" class="tiles">
    <section v-for="tile in tiles" :key="tile.label" class="panel tile">
      <h3>{{ tile.label }}<span class="badge"><component :is="tile.icon" aria-hidden="true"/></span></h3>
      <strong>{{ count(tile.number) }}</strong>
      <div class="notes"><span v-for="note in tile.notes" :key="note">{{ note }}</span></div>
    </section>
  </div>
  <p v-else-if="loading" class="empty">正在读取实时概况…</p>
  <div class="bar period">
    <h2>运营趋势</h2>
    <p class="muted" v-if="trends"><Calendar aria-hidden="true"/>{{ trends.from }} 至 {{ trends.to }}</p>
    <div class="switch">
      <button v-for="n in periods" :key="n" :aria-pressed="days === n" @click="refresh(true,n)">近 {{ n }} 天</button>
    </div>
  </div>
  <template v-if="trends">
    <Charts :trends/>
    <section class="panel service">
      <div><span>今日游戏登录</span><b>{{ count(today?.logins) }}</b></div>
      <div><span>今日在线峰值</span><b>{{ count(today?.peak) }}</b></div>
      <div><span>平均每局时长 · 近 {{ days }} 天</span><b>{{ duration(trends.avgDurationMs) }}</b></div>
      <div><span>有效时长样本</span><b>{{ count(trends.durationSamples) }} 局</b></div>
    </section>
  </template>
  <p v-else-if="loading" class="empty">正在读取趋势…</p>
  <section v-if="overview" class="service-row">
    <b><Connection aria-hidden="true"/>服务状态</b>
    <span :class="{off:overview.service !== 'ok'}"><i></i>游戏{{ overview.service === 'ok' ? '正常' : '异常' }}</span>
    <span :class="{off:overview.database !== 'ok'}"><i></i>数据库{{ overview.database === 'ok' ? '正常' : '异常' }}</span>
    <span>游戏连接 {{ count(overview.gameConnections) }}</span>
    <span>语音信令连接 {{ count(overview.voiceConnections) }}</span>
    <span>v{{ overview.version }}</span>
  </section>
  <p v-if="overview" class="muted foot">
    北京时间 · 累计自 {{ time(overview.startedAt) }} 起统计。{{ overview.hasGaps ? '部分时段采集有中断。' : '' }}
    <span v-if="overview.todayBaseline">今日包含升级前已核实的 {{ overview.todayBaseline }} 局，未计入累计与分类。</span>
  </p>
</template>

<style scoped>
.bar,.bar h2,.bar p,.service-row,.service-row>* {display:flex;align-items:center}
.bar {gap:16px;margin-bottom:16px}
.mode {display:flex;align-items:center;gap:4px 16px;flex-wrap:wrap;text-decoration:none}
.mode.limited {color:var(--amber);background:#fcf1dc}
.mode b {margin-left:auto;font-size:13px}
.mode span {font-size:13px}
@media(max-width:610px){.mode span{order:1;width:100%}}
.bar h2 {gap:10px;margin-right:auto}
.bar p {gap:6px}
.bar p svg {width:15px}
.bar .el-button {height:34px}
.period {margin-top:26px}
i {display:block;width:7px;height:7px;background:#279d76;border-radius:50%}
.bar i {box-shadow:0 0 0 4px #d9ede3;margin-left:4px}
.switch {display:flex; background:#e6ebe7; padding:3px; border-radius:9px}
.switch button {background:none; border:0; border-radius:6px; color:var(--muted); font-size:13px; padding:5px 13px}
.switch [aria-pressed=true] {background:white; color:var(--green); font-weight:600; box-shadow:0 1px 4px #14261914}
.tiles,.service {display:grid;grid-template-columns:repeat(4,minmax(0,1fr)); gap:16px}
.tile {padding:16px var(--pad) 18px;position:relative}
.tile h3 {display:flex;align-items:center;justify-content:space-between;font-weight:500;color:#4a645e}
.badge {display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;color:#2e8066;background:#e4f3ea}
.tile:nth-child(2) .badge {color:#2a8293;background:#e2f3f5}
.tile:nth-child(3) .badge {color:#a36c20;background:#fbf0d9}
.tile:nth-child(4) .badge {color:#ac6049;background:#f9eae2}
.tile strong {display:block;font-size:clamp(27px,2.7vw,38px);line-height:1.3;letter-spacing:-1px;margin:4px 0 10px;overflow-wrap:anywhere}
.notes {display:flex;flex-wrap:wrap;gap:4px 12px;font-size:13px;color:var(--muted)}
.service {margin-top:16px;padding:18px var(--pad);gap:0}
.service>div {display:grid;gap:4px;align-content:start}
.service>div+div {padding-left:var(--pad);border-left:1px solid var(--line)}
.service span {color:var(--muted);font-size:13px}
.service b {font-size:18px;font-weight:600}
.service-row {gap:10px 22px;flex-wrap:wrap;margin:22px 0 12px;color:var(--muted);font-size:13px}
.service-row>* {gap:7px}
.service-row b {font-weight:600;color:var(--ink)}
.off i {background:#bf493b}
.notice button {background:none;border:0;text-decoration:underline}
.foot {font-size:12px}
@media(max-width:780px){
 .tiles,.service{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
 .tile {padding:12px 14px}
 .tile h3 {font-size:14px}
 .badge {width:28px;height:28px}
 .badge svg {width:16px;height:16px}
 .notes {font-size:12px;gap:2px 7px}
 .service>div:nth-child(3) {border:none;padding-left:0}
 .bar {flex-wrap:wrap;gap:8px}
 .bar .muted {order:3; width:100%;font-size:12px}
 .service-row {gap:8px 14px}
 .service b {font-size:16px}
}
</style>
