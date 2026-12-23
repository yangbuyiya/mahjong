<script setup lang="ts">
import { computed, onMounted, onUnmounted, useTemplateRef, watch } from 'vue'
import { init, use, type ECharts } from 'echarts/core'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { LineChart, PieChart } from 'echarts/charts'
import { SVGRenderer } from 'echarts/renderers'
import { count, duration, type Trends } from './contracts'

use([LineChart, PieChart, GridComponent, TooltipComponent, SVGRenderer])
const props = defineProps<{ trends: Trends }>()
const lineEl = useTemplateRef('lineHost')
const pieEl = useTemplateRef('pieHost')
const names = {sichuan:'四川麻将', changsha:'长沙麻将', hongzhong:'红中麻将'}
const ink = '#158064', amber = '#c78b36'
const variants = computed(() => (Object.keys(names) as (keyof typeof names)[]).map((key, i) => {
  const value = props.trends.variants[key]
  const total = props.trends.classifiedGames
  return {name:names[key], value, percent:total ? (value * 100/total).toFixed(1)+'%' : '—', color:[ink, amber, '#75a9af'][i]}
}))
let line: ECharts
let pie: ECharts
let observer: ResizeObserver
function update() {
  const {series, classifiedGames} = props.trends
  line.setOption({
    animation:false, grid:{left:8,right:14,top:14,bottom:8,containLabel:true},
    tooltip:{trigger:'axis', confine:true, renderMode:'richText'},
    xAxis:{
      type:'category', boundaryGap:false, axisTick:{show:false}, axisLine:{show:false},
      data:series.map(d => d.date.slice(5).replace('-', '/')),
      axisLabel:{color:'#607571',margin:14,hideOverlap:true},
    },
    yAxis:{type:'value', minInterval:1, axisLabel:{color:'#607571'},splitLine:{lineStyle:{type:'dashed',color:'#e3eae5'}}},
    series:([
      {key:'active', name:'活跃账号', color:ink},
      {key:'games', name:'结算局数', color:amber},
    ] as const).map(({key,name,color}) => ({
      name, type:'line', connectNulls:false, symbol:'circle', symbolSize:7, itemStyle:{color},
      lineStyle:{width:2.5}, areaStyle:{color,opacity:0.05}, data:series.map(row => row[key]),
    })),
  }, true)
  pie.setOption({
    animation:false, series:[{
      type:'pie',radius:['74%','94%'],label:{show:false},silent:true,
      data:classifiedGames ? variants.value.map(v => ({
        name:v.name,value:v.value,itemStyle:{color:v.color,borderWidth:2,borderColor:'white',borderRadius:4},
      })) : [{value:1,itemStyle:{color:'#edf1ee'}}],
    }],
  }, true)
}
onMounted(() => {
  line = init(lineEl.value!, undefined, {renderer:'svg'})
  pie = init(pieEl.value!, undefined, {renderer:'svg'})
  update()
  observer = new ResizeObserver(() => { line.resize(); pie.resize() })
  observer.observe(lineEl.value!)
  observer.observe(pieEl.value!)
})
watch(() => props.trends, update)
onUnmounted(() => { observer.disconnect(); line.dispose(); pie.dispose() })
</script>

<template>
  <div class="charts">
    <section class="panel">
      <div class="line-title">
        <h3>活跃与结算</h3>
        <span><i></i>活跃账号</span><span><i class="gold"></i>结算局数</span>
      </div>
      <div ref="lineHost" class="line" aria-hidden="true"></div>
      <details>
        <summary>每日明细</summary>
        <div class="daily">
          <div v-for="day in trends.series" :key="day.date">
            <b>{{ day.date.slice(5) }}</b>
            <span v-if="day.coverage === 'missing'">暂无数据</span>
            <span v-else>
              活跃 {{ count(day.active) }} · 结算 {{ count(day.games) }} · 峰值 {{ count(day.peak) }}
              <br>新增 {{ count(day.registered) }} · 登录 {{ count(day.logins) }} · 平均时长 {{ duration(day.avgDurationMs) }}
              <em v-if="day.coverage === 'partial'">部分覆盖</em>
            </span>
          </div>
        </div>
      </details>
      <p v-if="trends.series.some(d => d.coverage !== 'complete')" class="muted">空缺日期暂无数据，部分日期仅覆盖已采集时段。</p>
    </section>
    <section class="panel">
      <h3>玩法占比</h3>
      <div class="ring">
        <div ref="pieHost" class="pie" aria-hidden="true"></div>
        <div v-if="trends.classifiedGames" class="center"><strong>{{ count(trends.classifiedGames) }}</strong>已分类局数</div>
        <div v-else class="center">暂无分类</div>
      </div>
      <div class="variant" v-for="v in variants" :key="v.name">
        <i :style="{background:v.color}"></i>{{ v.name }} <span>{{ count(v.value) }} 局</span><b>{{ v.percent }}</b>
      </div>
    </section>
  </div>
</template>

<style scoped>
.charts {display:grid;grid-template-columns:minmax(0,1.75fr) minmax(295px,1fr);gap:16px;align-items:start}
.panel {padding:var(--pad);min-height:345px}
.line-title,.line-title span,.variant {display:flex;gap:8px;align-items:center}
.line-title {gap:10px;flex-wrap:wrap}
.line-title h3 {margin-right:auto}
.line-title span {font-size:12px;color:var(--muted)}
i {height:9px;width:9px;border-radius:50%;background:#158064}
.gold {background:#c78b36}
.line {height:208px;margin:16px 0 4px}
.line :deep(svg),.pie :deep(svg){width:100%;height:100%}
details,.muted {font-size:12px;color:var(--muted);margin-top:10px}
summary {cursor:pointer;color:var(--green)}
.daily {max-height:242px;overflow:auto}
.daily>div {display:flex;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}
.daily b {flex:none}
em {color:var(--amber);font-style:normal;margin-left:6px}
.ring {position:relative;margin:12px auto}
.pie {height:156px}
.center {position:absolute;inset:0;display:grid;place-content:center;text-align:center;font-size:12px;color:var(--muted)}
.center strong {font-size:24px;line-height:1.3;color:var(--ink)}
.variant {font-size:13px;line-height:2.25}
.variant span {margin-left:auto;color:var(--muted)}
.variant b {width:62px;text-align:right;font-weight:600}
@media(max-width:780px){
 .charts{grid-template-columns:1fr;gap:12px}
 .panel{min-height:0}
 .line{height:190px}
 .pie {height:145px}
}
</style>
