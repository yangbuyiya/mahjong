# Proposal

## Why

玩家想在出牌前知道选牌的后果，打完能核对每笔得失。v1.7.0 在现有三种玩法中补足选牌、临近超时和结算反馈。

## What Changes

- 手动选牌时展示听口和未见张数，标明自摸限制，同步高亮同值手牌及桌上公开牌。
- 本人仍有操作时给出最后五秒提醒，遵守静音和设备偏好。
- 终局可检查胡牌手牌、牌型、计分依据、杠分与逐笔收付。

## Capabilities

### New Capabilities

- `table-guidance` 负责本人操作期间的信息与提示。
- `round-statement` 负责终局的牌型和收支核对。

### Modified Capabilities

无。

## Impact

涉及判胡函数、结算投影、牌桌双渲染路径、设置和联机测试。沿用服务器裁决与单局计分。
