<script setup lang="ts">
import { computed } from 'vue'
import { ElButton } from 'element-plus'
import { modes, query, score, stamp, useNavigation, variants, winds, type Filters, type GameDetail } from './operations'
import { useResource } from './useResource'

const props = defineProps<{target:Filters}>()
const {open} = useNavigation()
const {data,error,load} = useResource<{game:GameDetail}>(()=>'games/detail?'+query(props.target))
const game = computed(()=>data.value?.game)
const wins:Filters = {hu:'胡牌',zimo:'自摸',qiangganghu:'抢杠胡'}
const human = (bot:boolean|null) => bot==null?'未记录':bot?'电脑':'真人'
</script>

<template>
  <div class="detail">
    <p v-if="error" class="notice bad" role="alert">{{ error }} <ElButton link type="primary" @click="load()">重试</ElButton></p>
    <p v-else-if="!game" class="empty panel">正在读取终局…</p>
    <template v-if="game">
      <p v-if="game.anomaly" class="notice bad">部分记录异常，以下仅展示可以核对的信息。</p>
      <section class="panel">
        <div class="panel-head">
          <div><h2>对局 {{ game.id }}</h2><p class="muted">北京时间 · {{ stamp(game.endedAt,'未记录') }}</p></div>
          <span class="pill success">已结算</span>
        </div>
        <dl class="facts">
          <div><dt>玩法</dt><dd>{{ game.variant ? variants[game.variant] : '未记录' }}</dd></div>
          <div><dt>模式</dt><dd>{{ game.mode ? modes[game.mode] : '未记录' }}</dd></div>
          <div><dt>局次</dt><dd>{{ game.round ?? '未记录' }}</dd></div>
          <div><dt>结束原因</dt><dd>{{ game.reason || '未记录' }}</dd></div>
        </dl>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>四家结算</h2><p class="muted">开局时的身份与昵称，离座及代打不改变战绩归属。</p></div></div>
        <table aria-label="四家结算">
          <thead><tr><th>座位</th><th>开局昵称</th><th>身份</th><th>玩家编号</th><th>最终得分</th><th>胡牌</th><th>杠次数</th></tr></thead>
          <tbody><tr v-for="(p,index) in game.players" :key="index">
            <td data-label="座位">{{ winds[index] }}</td>
            <td data-label="开局昵称"><strong>{{ p.name ?? '未记录' }}</strong></td>
            <td data-label="身份">{{ human(p.bot) }}</td>
            <td data-label="玩家编号">
              <ElButton v-if="p.uid" type="primary" link @click="open({area:'players',detail:{uid:String(p.uid)}})">{{ p.uid }} · 查看玩家</ElButton>
              <span v-else>{{ p.bot?'—':'未记录' }}</span>
            </td>
            <td data-label="最终得分"><strong :class="{positive:(p.score||0)>0,negative:(p.score||0)<0}">{{ score(p.score) }}</strong></td>
            <td data-label="胡牌">{{ p.won===false?'未胡':p.hu ? wins[p.hu] : '未记录' }}</td>
            <td data-label="杠次数">{{ p.gang ?? '未记录' }}</td>
          </tr></tbody>
        </table>
      </section>
      <section class="panel" v-if="game.mode==='private' || game.series">
        <div class="panel-head"><div>
          <h2>约局累计</h2>
          <p v-if="game.series" class="muted">组次 {{ game.series.number ?? '未记录' }} · 局序 {{ game.series.index ?? '未记录' }} / {{ game.series.length ?? '未记录' }} · 截至本局结算</p>
        </div></div>
        <table v-if="game.series?.members?.length" aria-label="约局累计">
          <thead><tr><th>成员序号</th><th>昵称</th><th>身份</th><th>累计得分</th><th>胡牌次数</th><th>自摸次数</th><th>杠次数</th></tr></thead>
          <tbody><tr v-for="(p,index) in game.series.members" :key="index">
            <td data-label="成员序号">{{ p.id ?? '未记录' }}</td><td data-label="昵称"><strong>{{ p.name ?? '未记录' }}</strong></td>
            <td data-label="身份">{{ human(p.bot) }}</td><td data-label="累计得分">{{ score(p.total) }}</td>
            <td data-label="胡牌次数">{{ p.hu ?? '未记录' }}</td><td data-label="自摸次数">{{ p.zimo ?? '未记录' }}</td>
            <td data-label="杠次数">{{ p.gang ?? '未记录' }}</td>
          </tr></tbody>
        </table>
        <p v-else class="empty">本局未记录约局累计</p>
      </section>
    </template>
  </div>
</template>
