# Design

## Context

见 proposal.md。实测基线（844×390 移动视口）：`.round` 页头按钮 35×35 px（`public/style.css:56` 的 `2.35em` 配窄屏媒体查询 16px 字号）、`#match-info button` 22~32 px（`public/table.css:10` 的 `2em`，字号随视口 clamp）、`.seat` 互动按钮高 38 px（`public/table.css:19`）、`.tile` 宽 42~44 px（`--card` 变量）。前端为无构建的原生 CSS，全部样式集中在 `public/*.css`。

## Goals / Non-Goals

**Goals:**

- 所有低于 44×44 px 的可点控件的有效点击面积 ≥ 44×44 px
- 视觉零变化：渲染结果与改动前逐像素一致
- 改动集中在 CSS，不引入 JS、不改 DOM

**Non-Goals:**

- 不把手牌牌张 `.tile` 纳入热区扩展（见 proposal 的"不做"）
- 不调整任何控件的尺寸、间距、布局变量

## Decisions

1. **伪元素热区而非 `min-width`/`padding`**：`button::after { content:''; position:absolute; inset:<负值> }` 直接扩大命中测试范围，不参与布局、不改变绘制尺寸。用 `min-width` 会改变外观，用 `padding` 会挤压相邻元素，均违反"不改视觉"约束。需要给 `.round`、`#match-info button` 补 `position:relative`（`.seat` 已是 `position:absolute`，天然满足）。

2. **扩展量按实测差值计算，并留足 Chromium 命中舍入余量**：实测发现 Chromium 对伪元素超出宿主边界不足约 3 px 的部分命中不可靠（超出 1 px 命中、2 px 失效、6 px 才稳定，inset 阶梯实验证实）。因此扩展量不低于 6 px：`.round` 每侧 6 px（38→50）、`#match-info button` 每侧 11 px（22→44）、`.seat` 上下 6 px 左右 8 px（38→50 高）。全部落在伪元素 `inset` 上，一处一条规则。

3. **相邻热区重叠的归属**：实测页头 `.round` 按钮 gap 仅 4~5 px（中心距 33~43 px，本身低于 44 px），任意 44 px 热区必然重叠且重叠带由绘制顺序（DOM 靠后者）决定归属；`#match-info` 内 log 与托管中心距 ≥49 px，座位按钮四周空旷无邻接。重叠带宽度不超过数像素，自身范围内的点击不受影响；不改 gap（遵守"布局不变"约束），此窄带归属偏差记为已知限制。

4. **屏幕顶边死区**：页头按钮上边缘外几 px 已接近屏幕物理顶边，且 header 为 `pointer-events:none` 悬浮层，该窄条内的点按落空到大厅层——与改动前行为一致（落空而非误触），不劣化。真实触摸链路（CDP 逐点分发）验证：中心、下方 6 px、左右 3 px 全部正确命中；`elementsFromPoint` 对溢出伪元素的报告与真实事件分发不一致，热区验收以真实触摸为准。

4. **触摸目标不缩不挤**：不动 `--card`、`em` 字号等任何尺寸变量，保证与现有主题（`themes.css`）、皮肤（`skin.js`）无耦合。

## Risks / Trade-offs

- 伪元素热区会盖住按钮周围的非交互区域（如信息条文字）：这些区域原本不可点，盖住无行为损失；`.seat` 的 `<small>` 徽标扩展到按钮下方，热区覆盖它反而让徽标也可点（与按钮同义），无害。
- iOS Safari 旧版对 `::after` 命中测试的个别怪癖（罕见）：影响面仅为热区略缩回按钮自身尺寸，即回到现状，不劣化。
