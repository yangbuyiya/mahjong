<script setup lang="ts">
import { Bell } from '@element-plus/icons-vue'
import { kinds, type Content } from './site'

defineProps<{content:Content}>()
</script>

<template>
  <section class="panel">
    <div class="panel-head"><div><h2>玩家视角预览</h2><p class="muted">按已选渠道示意，仅本人可见。</p></div></div>
    <div class="preview">
      <template v-if="content.lobby">
        <h3>大厅滚动</h3>
        <div class="ticker"><Bell aria-hidden="true"/><span>{{ content.title || '公告标题' }} · {{ content.body || '公告正文' }}</span> ›</div>
      </template>
      <template v-if="content.popup">
        <h3>入厅弹窗</h3>
        <article>
          <small>{{ kinds[content.kind] }}</small>
          <strong>{{ content.title || '公告标题' }}</strong>
          <p>{{ content.body || '公告正文' }}</p>
          <span>知道了</span>
        </article>
        <p class="muted">同一浏览器每个发布版本只弹一次。</p>
      </template>
      <template v-if="content.table">
        <h3>局内通知</h3>
        <details open>
          <summary>{{ content.title || '公告标题' }}</summary>
          <p>{{ content.body || '公告正文' }}</p>
        </details>
        <p class="muted">牌桌内可收起，不弹窗。</p>
      </template>
      <p v-if="!content.lobby && !content.popup && !content.table" class="muted">请选择至少一个展示渠道。</p>
    </div>
  </section>
</template>

<style scoped>
.preview {display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:0 var(--pad) var(--pad)}
h3 {font-size:13px;color:var(--muted);font-weight:500}
h3:not(:first-child) {margin-top:9px}
.ticker,details {color:#ffe5a7;background:#114f41;border-radius:10px;padding:11px 15px}
.ticker {display:flex;align-items:center;gap:10px}
.ticker span {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
article {display:grid;gap:9px;padding:18px;text-align:center;background:#fffaed;border:1px solid #eedab4;border-radius:12px}
article small {color:var(--amber)}
article strong {font-size:17px}
article span {margin:auto;padding:5px 24px;border-radius:20px;background:var(--green);color:#fff}
article p,details p {text-align:left;white-space:pre-wrap}
summary {cursor:pointer}
details p {color:#fff;margin-top:6px}
</style>
