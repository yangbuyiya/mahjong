# Design

## Context

房间由单个 Node.js 进程维护，命令同步执行。`refresh` 在续局时把 `room.game` 置空并在四座在线时调用 `createGame(room.variant)`，玩法在发牌瞬间读取，房间对象上无其他玩法快照。客户端 `render` 已在收到状态时执行 `choose(s.variant)` 自动跟随房间玩法（主题、文案、音乐）。房主专属命令已有 `hostAction` 的校验范式：身份、房号、局号、字段白名单。参见 [提案](proposal.md) 与 [切换规格](specs/room-variant-switch/spec.md)。

## Goals / Non-Goals

- 复用单一发牌路径与按座位的私有视图，服务端独占校验房主、阶段与玩法取值；等待页与结算页各加一个入口，共用现有玩法弹窗。
- 保持匹配队列、人机练习、托管、重连期与补位规则不变。范围不包含牌局进行中换玩法、非好友房换玩法、按玩法分别的匹配队列调整。

## Decisions

1. 新增 `revariant` 命令挂入 `command` 第一个分支（房间内命令区），校验顺序为：好友房且房主 → 无牌局或 `phase === 'over'` → `sameRound` → 玩法取值必须是 `this.queues` 之一 → `Object.keys(msg).length === 4`（type/code/round/variant）。字段白名单沿用现有防伪造手段，玩法列表以匹配队列为单一来源，不另设常量。
2. 玩法与当前相同或重复点击时只回发本人状态，不刷新全桌；切换成功仅改 `room.variant` 后 `refresh`，发牌延迟到续局条件满足，天然满足「下一局生效」。若其余真人已全部准备且房主随后准备，同一刷新内直接按新玩法开局。
3. `themes.js` 的 `selector` 增加房间模式参数：房间模式下按钮改为 `data-do="pickVariant"`，当前玩法高亮不变（客户端本地玩法已随房间同步）。`app.js` 点击后发送 `revariant` 并关弹窗；错误经现有 error 通道以 toast 提示。
4. 等待页 `waiting` 的房间操作区与结算页 `result` 的链接区各加一个「切换玩法」次要按钮，仅 `mode === 'private' && hostSeat === seat` 时渲染，复用 `swap` 图标，不新增样式结构。

## Risks / Trade-offs

- 迟到或双击请求 → 局号、房号与阶段校验拒绝过期请求，同玩法重复请求幂等无害。
- 有真人离桌（代打占位）时切换 → 结算页仍允许房主切换；真人准备后电脑腾位回等待页，新朋友按新玩法加入，语义自洽。
- 旧标签页停留在旧玩法主题 → 收到下一帧状态即由 `choose` 纠正；不发布独立协议版本号，前后端同仓同步上线。

## Migration Plan

不涉及数据迁移与协议破坏性变更，旧客户端不会发送新命令。房间状态在内存中，回滚即切回上一提交构建的镜像，重启清空牌桌。
