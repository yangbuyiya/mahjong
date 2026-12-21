# Proposal

## Why

好友房在等待和结算阶段都无法更换玩法。房主建错玩法或大家玩腻了一门时，只能全员退出、重建房间、重新发邀请链接，原房号和座位全部作废。

## What Changes

- 新增房主专用命令 `revariant`：好友房在等待开局（尚无牌局）或结算（牌局结束）时，房主可切换血战到底、长沙麻将、红中麻将三种玩法之一，房号、座位与局号保留。
- 等待页与结算页向房主提供「切换玩法」入口，复用现有玩法选择弹窗；切换后全桌立即同步新玩法的主题、文案与音乐。
- 新玩法在下一局发牌时生效：四川仍从换三张开始，长沙、红中直接庄家出牌；补位电脑按新玩法行动。
- 非房主、牌局进行中、匹配桌、练习桌及非法玩法请求一律拒绝，不影响当前牌桌；匹配与人机练习入口保持原样。

## Capabilities

### New Capabilities

- `room-variant-switch` 覆盖好友房房主在等待与结算两个阶段切换玩法的服务端校验、全桌同步与下一局生效规则。

### Modified Capabilities

## Impact

涉及服务端房间命令（server/rooms.js 新增 `revariant` 分支与校验）、等待页与结算页界面（public/app.js、public/table.js）、玩法选择弹窗（public/themes.js `selector` 支持房间模式）、WebSocket 联机测试（test/network.test.js）。复用现有 `createGame(variant)` 与客户端 `choose` 同步逻辑，无新依赖，无数据迁移。
