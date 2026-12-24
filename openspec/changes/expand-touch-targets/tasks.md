# Tasks

## 1. CSS 热区规则

- [ ] 1.1 `public/style.css`：为页头 `.round` 按钮补 `position:relative` 并新增 `::after` 热区伪元素（`inset:-5px`，约 35→45 px）
- [ ] 1.2 `public/table.css`：为 `#match-info button` 补 `position:relative` 并新增 `::after` 热区（`inset:-11px`，约 22→44 px）
- [ ] 1.3 `public/table.css`：为 `.seat` 互动按钮新增 `::after` 热区（上下各 3 px、左右各 6 px，高 38→44 px）

## 2. 验证

- [ ] 2.1 视觉回归：对改动选择器截取改动前后截图，逐像素对比确认零视觉变化（`.tmp/ui-audit/shot` 工具）
- [ ] 2.2 热区实测：844×390 与 320×568 视口下重跑触摸目标扫描，确认 `.round`、`#match-info button`、`.seat` 的有效热区 ≥44×44 px 且相互不抢占归属
- [ ] 2.3 交互回归：`node scripts/round-check.js` 四端回归全绿，确认无 JS 行为变化
