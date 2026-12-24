<script setup lang="ts">
import { computed } from 'vue'
import { ElButton } from 'element-plus'
import { Cpu, Management, RefreshRight } from '@element-plus/icons-vue'
import { count, time } from './contracts'
import { stamp } from './operations'
import { capacity, categories, percent, sources, speed, uptime, type Monitoring } from './runtime'
import { useResource } from './useResource'

const {data,error,loading,load} = useResource<Monitoring>(()=>'monitoring',true)
const host = computed(()=>data.value?.host)
const loadAverage = computed(()=>{
  const h = host.value
  return h && [h.load1,h.load5,h.load15].map(value=>value==null?'不可用':value.toFixed(2)).join(' / ')
})
</script>

<template>
  <div class="detail monitoring">
    <div class="status">
      <div><h2>实时运行状态</h2><p class="muted" v-if="data">北京时间 · {{ time(data.now) }} 更新</p></div>
      <ElButton :icon="RefreshRight" :disabled="loading" @click="load()">刷新</ElButton>
    </div>
    <p v-if="error" class="notice bad" role="alert">{{ error }} 请核对上次更新时间。</p>
    <p v-if="!data && loading" class="panel empty">正在读取系统监控…</p>
    <template v-if="data && host">
      <div class="sources">
        <section class="panel">
          <div class="panel-head">
            <h2><Cpu aria-hidden="true"/>麻将服务 <small>v{{ data.version }}</small></h2>
            <span class="pill" :class="data.service==='ok'?'success':'failure'">{{ data.service==='ok'?'正常':'服务异常' }}</span>
          </div>
          <p class="muted">进程采样 · {{ stamp(data.process.sampledAt,'等待采样') }}</p>
          <dl class="headline">
            <div><dt>CPU · 单核基准</dt><dd>{{ percent(data.process.cpuPercent) }}</dd></div>
            <div><dt>常驻内存 RSS</dt><dd>{{ capacity(data.process.rssBytes) }}</dd></div>
          </dl>
          <dl>
            <div><dt>进程运行时长</dt><dd>{{ uptime(data.process.uptimeSeconds) }}</dd></div>
            <div><dt>游戏连接</dt><dd>{{ count(data.gameConnections) }}</dd></div>
            <div><dt>语音信令连接</dt><dd>{{ count(data.voiceConnections) }}</dd></div>
            <div><dt>在线账号 / 游客</dt><dd>{{ count(data.onlineAccounts) }} / {{ count(data.onlineGuests) }}</dd></div>
          </dl>
          <p class="muted">单核满载为 100%，多核可超过 100%。连接数按已打开的 WebSocket 统计，通话人数见「语音管理」。</p>
        </section>
        <section class="panel">
          <div class="panel-head">
            <h2><Management aria-hidden="true"/>Linux 主机</h2>
            <span class="pill" :class="host.status==='ok'?'success':host.status==='error'?'failure':'pending'">{{ sources[host.status] }}</span>
          </div>
          <p v-if="host.sampledAt!=null" class="muted">整机采样 · {{ time(host.sampledAt) }}</p>
          <template v-if="host.status==='ok'">
            <dl class="headline">
              <div><dt>CPU · {{ host.cores==null?'核数不可用':count(host.cores)+' 个逻辑核' }}</dt><dd>{{ percent(host.cpuPercent) }}</dd></div>
              <div><dt>主机运行时长</dt><dd>{{ uptime(host.uptimeSeconds) }}</dd></div>
            </dl>
            <dl>
              <div><dt>内存可用 / 总量</dt><dd>{{ capacity(host.memoryAvailable) }} / {{ capacity(host.memoryTotal) }}</dd></div>
              <div><dt>根分区可用 / 总量</dt><dd>{{ capacity(host.diskAvailable) }} / {{ capacity(host.diskTotal) }}</dd></div>
              <div><dt>负载 · 1 / 5 / 15 分钟</dt><dd>{{ loadAverage }}</dd></div>
              <div><dt>业务网卡接收 / 发送</dt><dd>{{ speed(host,host.rxBps) }} / {{ speed(host,host.txBps) }}</dd></div>
            </dl>
            <p class="muted">CPU 按全部逻辑核计算。网速仅统计采集器指定的业务网卡。</p>
          </template>
          <div v-else class="help">
            <h3>{{ host.status==='off'?'整机监控未接入':host.status==='stale'?'超过 30 秒没有新样本':'无法读取主机样本' }}</h3>
            <p class="muted" v-if="host.status==='off'">请维护人员安装离线包中的 mahjong-monitor，指定业务网卡，再重新创建游戏容器以挂载采集目录。</p>
            <p class="muted" v-else>请维护人员检查主机采集服务、只读挂载和系统时间。恢复后读数会自动更新。</p>
          </div>
        </section>
      </div>
      <section class="panel">
        <div class="panel-head">
          <div>
            <h2>近 60 分钟异常</h2>
            <p class="muted">实际覆盖 {{ time(data.since) }} 至 {{ time(data.now) }}，进程重启后重新统计。</p>
          </div>
        </div>
        <table aria-label="近期异常">
          <thead><tr><th>分类</th><th>数量</th><th>最近发生时间</th></tr></thead>
          <tbody><tr v-for="(name,key) in categories" :key="key">
            <td data-label="分类">{{ name }}</td>
            <td data-label="数量" :class="{negative:data.faults[key].count>0}">{{ count(data.faults[key].count) }}</td>
            <td data-label="最近发生">{{ stamp(data.faults[key].lastAt,'—') }}</td>
          </tr></tbody>
        </table>
      </section>
    </template>
  </div>
</template>

<style scoped>
.status,.panel-head h2 {display:flex;align-items:center;gap:8px}
.status {justify-content:space-between}
.status p {margin-top:4px}
.sources {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
.sources h2 svg {color:var(--green);width:20px;height:20px}
.sources small {font-size:13px;color:var(--muted);font-weight:500}
.sources .panel-head {align-items:center;padding-bottom:6px}
.sources .panel>p {margin:0 var(--pad) var(--pad)}
.sources dl {margin:0 var(--pad) var(--pad);background:none;padding:0}
.sources .headline {grid-template-columns:minmax(0,1fr) minmax(0,1fr);background:#f2f7f4;padding:15px 16px}
.headline>div {display:grid;gap:3px;align-content:start;justify-content:start}
.headline>div+div {padding-left:16px;border-left:1px solid var(--line)}
.headline dt {font-size:13px}
.headline dd {font-size:clamp(16px,1.4vw,22px);font-weight:600;text-align:left;line-height:1.4}
.help {margin:var(--pad);background:#f5f8f6;padding:20px;border-radius:10px}
.help p {margin-top:6px}
@media(max-width:1100px) and (min-width:961px),(max-width:840px){.sources {grid-template-columns:minmax(0,1fr);gap:12px}}
@media(max-width:500px){
  .sources .headline {padding:12px;gap:10px}
  .headline>div+div {padding-left:10px}
  dl {font-size:13px}
  .status p {font-size:12px}
}
</style>
