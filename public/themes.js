import { $, dialog, icon } from './ui.js'
import { changeMusic } from './music.js'

export const variants={
  sichuan:{region:'四川',label:'血战到底',hint:'换三张 · 定缺 · 胡后续战'},
  changsha:{region:'湖南',label:'长沙麻将',hint:'可吃牌 · 二五八将 · 扎鸟'},
  hongzhong:{region:'湖南',label:'红中麻将',hint:'红中百搭 · 只自摸 · 抓鸟'}
}
export let variant
export function choose(value) {
  variant=Object.hasOwn(variants,value)?value:'sichuan'
  const {region,label}=variants[variant]
  const hunan=region==='湖南'
  document.body.dataset.variant=variant
  document.body.dataset.region=hunan?'hunan':'sichuan'
  document.title=region+'麻将 · '+label
  $('.subtitle span').textContent=label
  $('h1 img').alt=region+'麻将'
  $('h1').setAttribute('aria-label',region+'麻将')
  $('h1 span').innerHTML=hunan?'湖<br>湘':'川<br>蜀'
  localStorage.setItem('variant',variant)
  changeMusic(hunan)
}
export function selector(room) {
  dialog('切换玩法',Object.entries(variants).map(([id,v])=>
    `<button type="button" class="variant" data-do="${room?'pickVariant':'select'}" data-variant="${id}" aria-pressed="${id===variant}">
      <span class="face"></span>
      <span><strong>${v.region} · ${v.label}</strong><small>${v.hint}</small></span>
      ${id===variant?'<b>✓</b>':icon('next')}
    </button>`).join(''))
}
const common=`<p>东家坐庄先出牌，不换牌、不定缺。点选手牌后，点“出牌”或再次点击同一张确认。牌墙耗尽或有人胡牌后结算。</p>`
export const onlineRules=`<p>好友房跟随房主的玩法，四人到齐自动开局。两三位真人都在线时，房主可选「补齐并开局」。结算后默认保留电脑，真人全部准备后继续。房主选「等朋友」即准备，大家准备好后电脑腾位，可用原房号邀请朋友。</p>
<p>好友房每组累计得分，房主可在首局开始前设置局数和出牌秒数。点牌局记录可看累计，结算后能保存战报。打完一组后全员准备会清零开新组。</p>
<p>全球匹配只匹配本服务器同玩法的真人。人机练习有三名电脑陪打。超时自动代打，掉线请在 90 秒内用原标签页重连。主动离桌后无法恢复原座。</p>
<p>每个账号同时只能坐一桌。在另一台设备登录同一账号即可接手，原设备退回大厅。游客请保留原标签页。</p>
<p>服务器重启恢复牌局后，未回桌的座位由电脑暂时代打，本局结束前可接回。已打出的牌保留，结算时若全桌都不在线则散桌。</p>`
const points=`<h3>杠分与联机</h3>
<p>直杠由出牌者付 2 分，暗杠每家付 2 分，补杠每家付 1 分。</p>
${onlineRules}</article>`
export const regionalRules={
  changsha:`<article><h3>长沙休闲版 · 108 张</h3>${common}
  <p>只有下家能吃，上家打出的牌可以和两张手牌组成同花顺子。胡优先于碰杠，碰杠优先于吃。可以抢补杠、一炮多响。</p>
  <h3>大小胡和扎鸟</h3>
  <p>小胡 1 分，须用二、五或八做将。清一色、碰碰胡、七对、将将胡为大胡，计 6 分，不限将牌，不叠加。自摸三家付，点炮一人付。</p>
  <p>胡后最多扎两鸟。按点数分配，东家一五九、南家二六、西家三七、北家四八。每只鸟落在收付任一方，该笔积分翻倍。</p>${points}`,
  hongzhong:`<article><h3>红中休闲版 · 112 张</h3>${common}
  <p>万筒条加四张红中。红中可在手中代替任何一张牌凑顺子、刻子、将或七对。红中能打出，不能碰杠，也不能代替碰杠的牌。</p>
  <h3>自摸与抓鸟</h3><p>可以碰杠，不能吃、点炮胡或抢杠胡。四张红中不直接算胡。自摸后其余三家各付 2 分，最多抓两鸟，每见一张一、五、九或红中，每家再付 1 分。</p>${points}`
}
