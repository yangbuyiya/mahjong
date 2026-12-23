# OpenSpec 验证报告

查看[截至 1.9.4 的路线图与待验收项](roadmap.md)。下文保留各版本当时的验证范围。

## 1.3.0 好友房机器人补位

变更 [add-friend-room-bots](../openspec/changes/add-friend-room-bots/proposal.md) 采用 `spec-driven`。核对了[需求场景](../openspec/changes/add-friend-room-bots/specs/friend-room-bots/spec.md)、[技术设计](../openspec/changes/add-friend-room-bots/design.md)、[任务](../openspec/changes/add-friend-room-bots/tasks.md)和[验收记录](verification.md)。

| 维度 | 核验结果 |
| --- | --- |
| 完整性 | 7/7 项任务，4 项新增需求。两份变更均通过严格校验 |
| 正确性 | 4/4 项需求、10/10 个场景在本机有验证证据 |
| 一致性 | 服务端校验角色与局号，按实时空位一次发牌，复用电脑行动策略，延续真人全员准备和原房号机制 |

| 需求 | 实现位置 | 验收证据 |
| --- | --- | --- |
| 好友房房主 | `server/rooms.js:134,232,245–263,377–385` | `test/network.test.js:566–632` 断线保座、优先移交、旧房主先重进、超时和销房 |
| 按确认时的空位补齐 | `server/rooms.js:265–279`、`public/app.js:81–121,192–200,233–237` | `test/network.test.js:633–712` 进房顺序、模式隔离、三种玩法与权限，`scripts/bot-check.js:92–128` 多视口确认与取消 |
| 原桌保留补位电脑 | `server/rooms.js:301–332`、`public/table.js:74–104` | `test/network.test.js:679–749` 仅真人准备、代打清理，`scripts/bot-check.js:61–82,130–146` 两局保留电脑 |
| 局间等朋友 | `server/rooms.js:280–288,316–332`、`public/app.js:225` | `test/network.test.js:679–749` 取消与过期请求，`scripts/bot-check.js:148–168` 用原链接加入第三局 |

本次核验未发现阻断项、警告或未覆盖的补位场景。浏览器验证使用不同尺寸的 Chrome 会话。实体手机、异地网络与真实 Docker 部署仍需按目标环境验收。

## 初版及 1.2.0 托管与续局

变更 `add-sichuan-mahjong`，流程 `spec-driven`。依据 [提案](../openspec/changes/add-sichuan-mahjong/proposal.md)、[设计](../openspec/changes/add-sichuan-mahjong/design.md)、[任务](../openspec/changes/add-sichuan-mahjong/tasks.md) 和 5 份增量规格。原始项目为空，本次没有删除或重命名需求。

| 维度 | 核验结果 |
| --- | --- |
| 完整性 | 21/21 任务完成。19 项新增需求都有对应实现，OpenSpec 严格校验通过 |
| 正确性 | 19/19 项可追踪。36 个场景中，33 个有本机完整验证。异地好友邀请、CentOS 公网部署和复用现有反向代理仍需在目标环境验收 |
| 一致性 | 三队列、服务端判定、单实例、同源连接、两套主题、3D 与兼容画布均符合设计。未见显著编码模式偏差 |

### 需求、实现和证据

核心逻辑与测试位置列于下表，早期版本的行号仅供定位。测试命令与实测截图见[验收记录](verification.md)。

| 需求 | 核心实现 | 验证位置 |
| --- | --- | --- |
| 换三张与定缺 | `server/game.js:16–35,117–152,175–207` | `test/game.test.js:45–113` |
| 血战与结算 | `server/game.js:87–115,223–330` | `test/game.test.js:114–225` |
| 无人操作 | `server/game.js:403`、`server/rooms.js:245–274` | `test/game.test.js:226`、`scripts/browser-check.js:224` |
| 长沙麻将 | `server/game.js:87–152,242–270,291–330` | `test/hunan.test.js:51–165` |
| 红中麻将 | `server/game.js:53–99,117–152,242–270` | `test/hunan.test.js:166` 及后续自动对局 |
| 私人房间 | `server/rooms.js:114–158,180–212`、`public/app.js:73` | `test/network.test.js:83`、`scripts/browser-check.js:52`，公网待验 |
| 公开匹配 | `server/rooms.js:161–203` | `test/network.test.js:142–219,303–354` |
| 局面保密和恢复 | `server/game.js:154–167`、`server/rooms.js:45–113,229–243` | `test/network.test.js:83–141,220–281` |
| 大厅与房间 | `public/app.js:20–112` | `scripts/browser-check.js:52–122,129–167` |
| 立体牌桌 | `public/board.js:4–221`、`public/table.js:10–151` | `scripts/browser-check.js:52–122,224–247` |
| 地区主题 | `public/themes.js:3–32`、`public/music.js:1–81`、`public/themes.css:1–39` | `scripts/browser-check.js:168–222`，另验 Web Audio 实际合成音高 |
| 手机转屏 | `public/table.css:55–120`、`public/board.js:197` | `scripts/browser-check.js:41–122` |
| 本地可达 | `server/index.js:49–132`、`public/app.js:73` | `test/network.test.js:57`、`scripts/browser-check.js:52`、`deploy/probe.mjs` |
| 公网发布工具 | `deploy/run.sh`、`deploy/nginx-location.conf`、`deploy/push.sh`、`deploy/deploy.sh`、`deploy/compose.yaml`、`deploy/Caddyfile` | 脚本和配置校验、本机 HTTPS/WSS 巡检，目标机待验 |
| 离线安装与部署目录 | `deploy/pack.cmd`、`deploy/pack.py`、`deploy/install.sh.in`、`deploy/README.md` | 两种架构镜像校验、13 个文件的说明和链接检查，以及 `scripts/test-offline.sh` 的 10 项模拟检查 |
| 牌桌语音播报 | `server/game.js` 的 `announce`、`public/voice.js`、`public/voice-clips.js` | `test/voice.test.js`、`scripts/voice-check.js`，40 个片段的波形及真实出牌序列 |
| 牌友互动 | `server/rooms.js` 的 `interact`、`public/interactions.js`、`public/props.js` | `test/interaction.test.js`、`scripts/interaction-check.js` 的四会话测试，参见[互动验收](table-interactions.md) |
| 主动托管 | `server/rooms.js` 的 `setTrustee`、`autoAt`、`advance` 和 `public/table.js` 的 `controls` | `test/network.test.js` 的托管、接管及重连测试，`scripts/round-check.js` 的开关、时限和手动定缺检查 |
| 原桌续局 | `server/rooms.js` 的 `afterGame`、`continueTable` 和 `public/table.js` 的 `result` | `test/network.test.js` 的两类房间续局、过期命令和补位测试，以及 `scripts/round-check.js` 的四端两局验收 |

### 核验结论

未发现阻断性代码缺失或与已确认设计冲突之处。保留两项环境验证提醒。

1. `scripts/browser-check.js:52` 通过本机网卡在四个浏览器会话间验证邀请，设备仍在同一主机。上线后需由不同运营商网络加入同桌，复测掉线恢复，并用实体手机确认转屏与安全区。
2. `deploy/install.sh.in` 生成的安装包使用模拟 Docker 验证。尚未在 CentOS 实际导入、启动或运行备用 Caddy 方案。目标机准备就绪后，按[部署与回滚说明](deployment.md)验证容器、证书、实时连接、重启和外部访问。

本次不归档变更。
