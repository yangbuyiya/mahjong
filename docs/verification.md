# 本机验收记录

Windows 上使用 Node.js 26.13.0、Chrome 和独立 WebSocket 会话验证。可由项目根目录执行 `npm test` 及 `npm run test:browser -- --screenshots` 复测。脚本用临时端口，浏览器验收需要 Chrome。

## 2.0.6 PWA 桌面应用

2026-12-25 在 Windows、Node.js 26.13.0 上验证开发分支。使用临时账号、数据库和本机端口，未操作线上站点。详见[任务清单](../openspec/changes/add-pwa-desktop-app/tasks.md)和[升级与回退](deployment-2.0.6.md)。

### 本机通过

| 命令 | 结果 |
| --- | --- |
| `npm test -- --test-concurrency=3` | 358 项全部通过，未跳过。包括旧存档、原座凭据、一次性接管、回滚、撤权、好友、维护、后台隔离和语音资格 |
| `npm run build:admin`、`npm run test:admin` | 类型检查和构建通过。用独立游戏登录与后台登录核对接管、权限、维护和备份 |
| `npm run test:browser`、`node scripts/loading-check.js`、`npm run test:series` | 四端联机、两地区、刷新、横竖屏、按需加载、扫码预填、续局和战报通过 |
| `npm run test:account`、`npm run test:friends`、`npm run test:handoff` | 注册、退出、邀请、原端丢失标签令牌、游客隔离、双向取消与主动接管、原端掉线和刷新不反抢通过 |
| `npm run test:boot`、`node scripts/site-player-check.js` | 首次连接、慢连接、无心跳响应、重复唤醒、迟到消息、维护重连及邀请不重发通过 |
| `npm run test:voice-chat` | 两套皮肤下通话按钮、模拟音源、停话、短断只听、换端停麦、手动重入与禁止自动直连降级通过 |
| `npm run test:install`、`npm run test:window` | 安装事件、取消、首局提醒、窗口竞争、安装模式、横竖屏、方向锁失败与全屏切换通过 |
| `npm run test:sw`、`npm run test:update` | 禁用存储、断网、配额写入异常、错误脚本、缓存隔离、同一浏览器两窗口协调、损坏发布、降版、代理错误页和旧站回退通过 |
| `openspec validate add-pwa-desktop-app --strict --no-interactive`、`openspec validate --all --strict --no-interactive` | 当前变更有效，全库 32 项通过 |

### 安装包和跨版本演练

- `.\deploy\pack.cmd --offline` 生成 `release/mahjong-2.0.6-amd64.run`。最终文件的 SHA-256 为 `51ef00671acc80940e3fdad253a93c809c09b47710ae773931ee952224c05817`，与同名校验文件一致。Git Bash 执行 `bash release/mahjong-2.0.6-amd64.run --check`，采集组件和 Linux amd64 镜像校验均通过。
- `bash scripts/test-offline.sh release/mahjong-2.0.6-amd64.run` 单包 38 项通过。追加 `release/mahjong-2.0.5-amd64.run` 作为第二个参数，命名卷和绑定目录各三次模拟切换通过。`bash scripts/test-monitor.sh` 的模拟安装、计量和卸载通过。上述安装器回归使用模拟 Docker 和临时系统路径，执行于本轮首次打包后。补充资源校验并重新打包后再次核对最终镜像内容、源码字节和版本。
- 从两版安装包分别取出应用层，在临时目录运行 `node scripts/admin-upgrade-check.js old/app current/app`。两种目录布局均完成 2.0.5 → 2.0.6 → 同版本 → 2.0.5 → 2.0.6。原账号、战绩、开关、维护周期、审计、备份和隔离恢复通过。
- 本机 HTTPS 测试使用临时证书及单独的 Chrome 测试配置。复制新版应用到第三个临时目录，只修改副本的 `public/style.css`，保留包版本。运行 `node scripts/pwa-upgrade-check.js local.key local.crt old/app current/app patched/app`。在同一来源切换应用，确认大厅显示 v2.0.6，同版内容变更自动切换，回退旧版后解除控制并清理专属缓存，再次升级可用。全程未手动清缓存。
- 已核对 Dockerfile、构建上下文和运行依赖。Dockerfile 新增最终文件检查，在解出的离线应用层上运行同一检查，129 个玩家资源和 2 个后台入口引用均通过。直接通过 Docker 构建的镜像仍待复核。

### 发现的问题和复测

- 首轮接管测试误用单页浏览器上下文，旧连接测试又受初始化顺序影响。修正测试环境后双向交接、原端掉线和迟到消息均通过。
- 320 像素候场界面曾挤压音乐按钮。将安装入口限定在大厅后，两套皮肤通过。公告模拟连接补上心跳响应后，减动和轮播通过。冷启动曾重复请求标志图，增加预加载后复测通过。
- Service Worker 接口受限曾阻断大厅，捕获读取异常后在线降级通过。更新测试改用共享缓存的窗口，在进入对局后发布变更。初版回退模拟会重新注册工作线程，模拟整页响应又触发 Chrome 本地网络访问限制。改为保留真实导航、只模拟旧服务缺少注册入口，另用两版真实应用层复核。
- 普通配置触发原生安装事件时，等待网页说明弹窗会超时。改为独立检查系统安装事件和浏览器菜单说明两条路径。

### 实测与待验收

- Windows 上 Chrome 159.0.8154.113 和 Edge 159.0.4402.78 的临时普通配置均能解析清单，安装资格检查无错误并触发原生安装事件。隐私配置显示不支持安装，手动入口仍提供说明。鼠标、模拟触控和页面缩放检查覆盖 1366×768、1024×768（125%）、768×1024、1024×600、320×568。
- 本机没有可用的 Docker 引擎。未验证真实容器替换、线上反向代理和实际挂载。HTTPS 演练使用本机 Node 服务切换。未执行系统级安装，独立应用窗口、Android、iPhone、微信、平板、macOS 和 Linux 仍待实机验证。模拟视口、音源和浏览器事件不能验证真实来电、锁屏、进程清理、异网或 Coturn 中转。

## 2.0.5 系统监控、语音管理与系统设置

**2026-12-24 · CentOS 7 安装器兼容修复**　服务器 Bash 4.2.46 会把命令替换中带引号的 here-doc 里的三处反斜杠续行合并。首包整文件摘要一致，仍误报采集组件校验失败。将原文移到独立函数后，游戏镜像和采集组件的字节均未变动。服务器反馈兼容包与本地修复包 SHA-256 一致（`6651bbe6616d2644d7c4d7a19d08bfe64075643f03555c173d39c1b3ae970f79`），`--check` 两项均通过。本机 `scripts/test-monitor.sh` 加入续行回归和单字节损坏拒绝检查。本次实机仅验证安装包，尚未验证安装、服务启停或通话。

2026-12-23 在 Windows 本机使用 Node.js 26.13.0、Chrome 159、临时数据库、测试账号和模拟音源验证。参见[操作说明](admin-ui.md#v205-系统监控语音管理与系统设置)、[升级与回退](deployment-2.0.5.md)和 [OpenSpec 清单](../openspec/changes/add-admin-monitoring-voice-and-settings/tasks.md)。

| 范围 | 本机结果 |
| --- | --- |
| 服务端 | `npm test -- --test-concurrency=3` 通过 350 项，无失败或跳过。覆盖设置迁移、无库及游客状态、异常降级、请求去重、授权复查、提交后推送失败与审计回滚。首次运行有一处 Windows 临时目录清理报 EPERM，改为异步有限重试后全量通过 |
| 监控 | 进程差分、连接计数与概览一致。覆盖断线去重、存储故障及 60 分钟窗口。超限、截断、链接、时间异常、过期及恢复用临时文件模拟，另测 Windows 命名管道被拒。故意挂起采集读取，三种角色持续查询期间，在线备份校验、练习托管出牌、结算入账及健康检查通过 |
| 后台 | `npm run build:admin`、`npm run test:admin`、`node scripts/admin-site-ui-check.js --screenshots` 及 `node scripts/admin-runtime-ui-check.js --screenshots` 通过。覆盖 13 个菜单、手机抽屉、撤权清屏、自动刷新不续期、两人提交冲突、维护草稿、洛杉矶时区显示北京时间和复核焦点 |
| 桌面与手机尺寸 | 1366 × 768 监控页下滚 286 像素，360 × 844 下滚 637 像素。1050 × 500 设置页下滚 366 像素。邮件页桌面及手机分别下滚 1045、2605 像素。滚动前后保持窗口尺寸，顶栏位置不变 |
| 玩家与语音 | `npm run test:account`、`test:friends`、`test:handoff`、`test:series`、`test:voice`、`test:voice-chat`，以及 `node scripts/site-player-check.js`、`node scripts/loading-check.js` 通过。覆盖排队和结算入口更新、原桌续局、双向模拟音频、停话、迟到授权释放、手动只听重入、失联保护及强制中转失败。并跑时构建与部分浏览器用例曾中断或超时，错开后通过 |
| 主机与中转 | Git Bash 执行 `scripts/test-monitor.sh` 和 `scripts/test-turn.sh`，固定样本与模拟系统服务验证差分、缺项、重置、超时、回环计量、重复安装、停用和卸载。核对 amd64、arm64 中转归档和启动参数。未连接线上中转 |
| 离线发布 | `deploy\pack.cmd` 和 `deploy\pack.cmd --offline` 两次构建的 Linux amd64 应用层 1,658 个文件内容一致。核对源码、镜像及采集组件校验值，应用层未带私有配置、采集样本或数据库。`.run --check` 通过，`scripts/test-offline.sh` 单包 37 项、与 v2.0.4 双包 6 次模拟安装通过 |
| 升级与恢复 | 将两版实际应用层交给 `scripts/admin-upgrade-check.js`，用 Node.js 24.24.0 在隔离目录模拟命名卷及同目录绑定。原授权、战绩、备份计划、维护周期、语音策略与独立修订保留。验证临时关闭账号、旧库恢复、新版三类副本、隔离回退、再次升级、手动恢复及开关继续生效 |

**原始视窗截图**　[监控首屏](screenshots/admin-monitoring.png) · [滚动后](screenshots/admin-monitoring-bottom.png) · [手机监控](screenshots/admin-monitoring-mobile.png) · [语音](screenshots/admin-voice.png) · [手机语音](screenshots/admin-voice-mobile.png) · [设置](screenshots/admin-settings.png) · [手机设置](screenshots/admin-settings-mobile.png) · [手机滚动后](screenshots/admin-settings-bottom-mobile.png)。主机和 Coturn 未接入，另用模拟响应验证读数、过期和错误提示。

**仍待实测**　未操作目标服务器。CentOS 7 旧内核、真实 systemd 与 Docker、独立 Coturn 4.19.2、异网 HTTPS 电脑及实体手机通话、真实三角色与测试牌桌验收，保留在清单第 8 组。

## 2.0.4 全服公告与维护

2026-12-23 在 Windows、Node.js 26.13.0、Chrome 159 和 Edge 上验证。使用临时 SQLite、测试账号、模拟邮件和本地音源。见[后台操作](admin-ui.md#v204-全服公告与维护)、[升级与回退](deployment-2.0.4.md)和 [OpenSpec 任务](../openspec/changes/add-admin-announcements-and-maintenance/tasks.md)。

| 检查 | 本机结果 |
| --- | --- |
| `npm test` | 331 项通过，失败和跳过均为 0。覆盖公告定时、撤回、更正、审计与权限、清桌、结算、维护前备份、失败与取消。临时库文件被 Windows 短暂占用时，测试清理会重试 |
| `npm run build:admin`、`npm run test:admin` | 类型检查和构建通过。Chrome 与 Edge 覆盖同桌通话时发布与撤回、禁止提前确认、取消后继续出牌，以及前几期的管理功能。一次并行运行中 Edge 解封后登录断言失败，补充状态码检查后单独复测通过，首次原因未确定 |
| `node scripts/admin-site-ui-check.js --screenshots` | 临时库和真实本地服务，桌面与 360 像素触屏模拟。三种角色、北京时间排期、编辑冲突、撤权清屏、清桌确认、在线备份、维护页和手动恢复通过。在线游客只重连一次 |
| 后台侧栏 | 分别用 v2.0.4 首包和侧栏调整版在本地打开维护页。保持 1366×950 窗口，页面高 1054 像素，滚动 104 像素前后，两版侧栏底部均位于窗口第 950 像素。桌面截图记录[首屏](screenshots/admin-service-mode.png)和[滚到底部](screenshots/admin-service-mode-bottom.png)，不拼接或临时加高。调整版另测 1100×500、1366×1200 和 360 像素手机抽屉，矮窗口可以单独滚动菜单 |
| `node scripts/site-player-check.js --screenshots` | 多标签与跨账号去重、过期与撤回、减少动画、维护断网重连均通过。部分账号和维护消息由脚本模拟。两端在本地 WebRTC 通话时核对出牌、计时、焦点和语音，单房通知与全服通知可并存 |
| 管理顶栏 | 修复前「全服维护」滚动 104 像素后顶栏移至 −104 像素。修复后顶栏始终位于窗口顶部。「邮件管理」[电脑首屏](screenshots/admin-mail-top.png)与[下滚 1045 像素](screenshots/admin-mail-bottom.png)均为 1440×940，[手机模拟首屏](screenshots/admin-mail-mobile-top.png)与[下滚 2605 像素](screenshots/admin-mail-mobile-bottom.png)均为 360×820。两组均验证退出按钮可点击、日期框定位后未被遮挡 |
| 既有功能 | `npm run test:account`、`test:friends`、`test:handoff`、`test:series`、`test:voice`、`test:voice-chat` 和 `node scripts/loading-check.js` 均通过 |
| 本机 HTTPS | Nginx 1.30.9 和临时证书下，WSS 大厅和受限维护握手均通过。正式维护期间游戏账号接口受限、无效语音票据被拒，管理员仍可重新登录并恢复。删除临时库的维护状态行后，健康检查与游戏账号接口均返回 503 |
| 进程中断 | 子进程在备份文件发布后、终态提交前退出。重启仍处于准备阶段，需要重新确认。备份失败提醒使用模拟邮件，未核验真实收件 |
| OpenSpec | `openspec validate --all --strict --no-interactive` 通过 20 项 |

**安装包与挂载**　分别执行 `deploy\pack.cmd` 和 `deploy\pack.cmd --offline`，两套 Linux amd64 应用层的 1,654 个文件逐一比对一致。核对了 SHA-256、`.run --check`、服务端代码、前端资源和巡检脚本，应用层未含环境配置、数据库或备份。Git Bash 执行 `bash scripts/test-offline.sh release/mahjong-2.0.4-amd64.run`，单包 28 项通过。加上第二个参数 `release/mahjong-2.0.3-amd64.run` 后，命名卷与同目录绑定各完成升级、回退、再升级共 6 次安装调用。此处使用模拟 Docker。

**实际应用层**　从两个版本的安装包提取应用，在 Windows 使用与镜像对应的 Node.js 24.24.0 运行 `scripts/admin-upgrade-check.js <2.0.3的app目录> <2.0.4的app目录>`。临时目录 `volume/_data` 和 `majinag/data` 均通过准备和正式维护时重启、隔离回退、再升级、公告与备份核对、手动恢复和三种副本的隔离恢复。回退的 v2.0.3 会直接允许玩家访问，因此演练只监听本机，实际回退必须先在代理层限制玩家访问。同一 Node.js 版本下另有 22 项管理、维护与同步专项测试通过。

**脱敏截图**　[电脑公告编辑与预览](screenshots/admin-announcements.png) · [手机公告编辑与预览](screenshots/admin-announcements-mobile.png) · [手机清桌确认](screenshots/admin-service-ready-mobile.png) · [正式维护](screenshots/admin-service-mode.png) · [手机维护后台](screenshots/admin-service-mode-mobile.png) · [大厅轮播](screenshots/site-notice-lobby.png) · [局内通知](screenshots/site-notice-table.png) · [玩家维护页](screenshots/site-maintenance-mobile.png)。截图中的文字、编号和时间均为演练数据。

**待实测**　尚未在获授权的 HTTPS 测试环境使用真实 Docker 和实体手机联测。需核对定时公告、撤回与去重、在局清桌、备份失败邮件实收与取消、备份通过后切换维护、重启、后台登录和手动恢复后跨端返回大厅。保留任务 7.4 待验收。

## 2.0.3 管理后台三期

2026-12-23 在 Windows、Node.js 26.13.0、Chrome 和 Edge 上验证。使用本机临时 SQLite、虚拟账号和模拟邮件传输，未读取生产配置或连接线上服务。见[升级与回退](deployment-2.0.3.md)、[数据库管理](admin-database.md)、[邮件管理](admin-mail.md)和 [OpenSpec 任务](../openspec/changes/add-admin-database-and-mail/tasks.md)。

| 检查 | 本机结果 |
| --- | --- |
| `npm test` | 310 项通过，失败 0，跳过 0。覆盖 10 个接口的角色权限、撤权、请求去重、审计失败与恢复、异常备份、受控时钟调度、过期清理、邮件限频和脱敏 |
| `npm run build:admin`、`npm run test:admin -- --screenshots`、`npm run test:admin -- --edge` | 类型检查、生产构建和两种浏览器通过。在两名测试玩家同桌通话时检查数据库、创建快照并独立打开核对在局数据。确认保存计划、普通与无缓存巡检、取消和确认自定义单个收件人、模拟实收登记、角色和会话过期 |
| 模拟接口与窄屏 | 1366 与 360 像素视口核对文件缺失、任务翻页、计划冲突、撤权、切换身份、隐藏暂停、迟到响应、检查限频与收件地址清理。见[后台使用说明](admin-ui.md) |
| 既有功能 | `npm run test:account`、`test:friends`、`test:handoff`、`test:series`、`test:voice`、`test:voice-chat` 以及 `node scripts/loading-check.js` 通过 |
| 本机 HTTPS | Nginx 1.30.9 和临时证书下验证 WSS、资源隔离、Cookie、请求防伪与后台独立退出。游戏会话访问数据库和邮件接口均返回 401，超级管理员可查 |
| 并发演练 | 4,000 账号、20,000 局、80,000 条个人战绩。两轮在线备份和校验分别耗时 841、1,516 毫秒，牌桌偏差 P95 分别为 8、9 毫秒。未发现重复结算、漏计或额外断线。详见[负载记录和适用范围](admin-load-check.md) |
| 安装包 | `deploy\pack.cmd` 和 `deploy\pack.cmd --offline` 均通过。两份 Linux amd64 安装包的应用、静态资源、巡检工具和依赖逐文件一致。SHA-256 和 `--check` 通过，含维护工作线程和离线恢复工具，无环境配置、数据库、备份或邮件记录 |
| 镜像对应的 Node.js 版本 | 从镜像配置核对版本后，在 Windows 用 Node.js 24.24.0 重跑两种目录的升级和恢复流程。数据库、邮件、权限和邮件传输共 31 项专项测试全部通过 |
| OpenSpec | `openspec validate --all --strict --no-interactive` 通过 19 项 |

**安装脚本与挂载**　Git Bash 执行 `bash scripts/test-offline.sh release/mahjong-2.0.3-amd64.run`，单包 28 项通过。追加第二个参数 `release/mahjong-2.0.2-amd64.run`，命名卷和同目录 `data/` 各完成升级、回退和再升级。6 次安装调用均使用模拟 Docker，未访问真实卷。

**实际应用层**　从两份安装包提取应用，执行 `node scripts/admin-upgrade-check.js <2.0.2的app目录> <2.0.3的app目录>`。两套临时目录均通过首次升级、重启、受控回退和再次升级。原账号、好友、快照、管理员、封禁、审计、计划与已发布文件均保留。回退期新增战绩可查，邮件统计标明采集缺口。临时阻断备份目录后，概览与数据库页的告警关联同一失败任务，模拟邮箱收到一次提醒。重启未重发，后续成功解除告警，失败历史保留。

**隔离恢复**　同一脚本在两套目录中分别恢复在线单文件、排除 `./backups` 的停服目录包、保留旧备份的完整迁移包。每次写入全新目标，拒绝覆盖，复核原文件不变、完整性、外键、角色、战绩和快照。新副本停用计划，旧会话和未完成任务已处理。另以临时 WAL 样本检查未合并提交。SQLite 只读检查对人为绕过的业务约束有局限，切换前仍须按[隔离恢复步骤](restore-2.0.3.md)核对业务数据。

**脱敏截图**　[数据库管理](screenshots/admin-database.png) · [邮件管理](screenshots/admin-mail.png) · [360 像素数据库页](screenshots/admin-database-mobile.png) · [360 像素邮件页](screenshots/admin-mail-mobile.png)。截图中的计划由测试员手动开启，实收登记为模拟反馈。

**待实机验收**　任务 7.6 保持未勾选。需在获授权的 HTTPS 环境用真实 Docker、电脑、实体手机和测试邮箱核对三种角色、Linux 文件权限、在局备份、定时触发、隔离恢复、失败双重提醒、两种巡检、本人及自定义邮箱实际收件、注册及找回验证码。本机未向任何真实收件人发信。

## 2.0.2 管理后台二期

2026-12-23 在 Windows、Node.js 26.13.0、Chrome 和 Edge 上使用本机测试账号、临时 SQLite、模拟邮箱和浏览器模拟麦克风验证。未连接生产库。见[使用说明](admin-ui.md)、[升级与回退](deployment-2.0.2.md)和 [OpenSpec 清单](../openspec/changes/add-admin-game-operations/tasks.md)。

| 检查 | 结果 |
| --- | --- |
| `npm test` | 279 项通过，失败 0，跳过 0。覆盖三个角色、重复请求、撤权、失败回滚、多端强退、多人延后封禁、八局约局第三局结算、重启恢复和解散。纯游客局仅计概览，混合桌按已结算局归并 |
| `npm run build:admin`、`npm run test:admin -- --screenshots`、`npm run test:admin -- --edge --screenshots` | 类型检查、生产构建、桌面与 360 像素视口通过。两个游戏端同时在桌，验证通话、接管、备注、改名、封禁与取消、纯文本通知、解散、解封和下载。预置一局已结算混合桌，解散后只导出该局，保留原开局昵称 |
| 前端模拟接口 | 1366 与 360 像素下验证同名、返回保留筛选、409 重新核对、503 重试、隐藏暂停、只读与撤权、补录和导出日期边界 |
| 既有功能 | `npm run test:account`、`test:friends`、`test:handoff`、`test:series`、`test:voice`、`test:voice-chat` 和 `node scripts/loading-check.js` 全部通过 |
| 本机 HTTPS | Nginx 1.30.9、回环地址与临时证书下验证 WSS 大厅、资源隔离、后台 Cookie 和防伪令牌。三个新列表均拒绝游戏会话，管理员独立登录后可查 |
| 战绩负载 | 8 万条个人战绩归并为 2 万局，补录约 4.4 秒，导出 5,000 局约 536 毫秒。中断后可继续。详见[测量、查询计划与牌桌计时](admin-history-check.md) |
| 打包和安装检查 | `deploy\pack.cmd` 与 `deploy\pack.cmd --offline` 均生成 Linux amd64 安装包。校验 SHA-256 和 `--check`，两次构建的服务端、游戏端和后台静态文件一致。单包检查 28 项通过，含配置、资源、损坏包、挂载保护及失败回退，应用层无配置密钥、数据库和 CSV |
| OpenSpec | `openspec validate --all --strict --no-interactive` 通过 18 项 |

**升级演练**　Git Bash 下运行 `bash scripts/test-offline.sh release/mahjong-2.0.2-amd64.run`。再追加第二个参数 `release/mahjong-2.0.1-amd64.run`，分别对命名卷和同目录 `data/` 检查升级、回退、再升级，6 次安装调用均保留原挂载。Docker 命令和挂载信息由脚本模拟。

从两份安装包提取实际应用层，执行 `node scripts/admin-upgrade-check.js <旧版app目录> <新版app目录>`。两套临时目录均通过 2.0.1 初始化、2.0.2 升级与重启、仅本地访问的回退、再次升级。检查数据库完整性、好友、在局快照、授权、审计、封禁和统计起点。旧版可登录已封禁的测试账号，故回退时必须隔离玩家访问。再升级后旧凭据失效，限制重新生效，回退期新增战绩已补录。

**脱敏截图**　[玩家与待生效封禁](screenshots/admin-players.png) · [房间详情](screenshots/admin-rooms.png) · [四家结算](screenshots/admin-games.png) · [360 像素封禁状态](screenshots/admin-ban-mobile.png)

**未覆盖**　本机无 Docker 引擎，未实测 Linux 容器挂载。未部署到目标服务器。任务 7.4 保留未完成，需在获授权的 HTTPS 环境用电脑、实体手机和测试账号核对三角色、在局封禁跨重启、通知和解散，并逐局对照混合桌、纯游客桌的积分、日志、概览及导出。

## 2.0.1 管理后台一期

2026-12-23 在 Windows、Node.js 26.13.0、Chrome 和 Edge 上使用临时 SQLite、模拟收件箱和测试账号。见[内部操作](admin-ui.md)、[部署与回退](deployment-2.0.1.md)和 [OpenSpec 清单](../openspec/changes/add-admin-console/tasks.md)。

| 本机检查 | 结果 |
| --- | --- |
| `npm test` | 246 项通过，失败 0，跳过 0。包含并发首次确认、密码重置、最后一名超级管理员保护、审计写入失败回滚、跨日在线、结算去重和历史缺口 |
| `npm run test:admin` 和 `npm run test:admin -- --edge` | 桌面和 360 像素竖屏通过。覆盖仅游客提示、向导取消及过期、刷新与隐藏、7/30 天趋势、重试、授权冲突、撤权、日志翻页、迟到响应和切换账号 |
| 独立浏览器上下文 | 两人加入好友房，用模拟麦克风加入通话。后台操作前后均看到 2 个在线账号、2 条语音连接和 1 个活跃房间。两端 WebRTC 音频收包数继续增长，手牌、座位和倒计时不变，新的游戏登录能接管 |
| 游戏回归 | `npm run test:account`、`test:friends`、`test:handoff`、`test:voice`、`test:voice-chat` 及 `node scripts/loading-check.js` 通过。游戏未请求后台资源 |
| HTTPS 代理 | 本机 Nginx 1.30.9 回环地址与临时证书，原代理配置只改上游端口。游戏、管理页面和 API、WSS 大厅、语音信令入口、Cookie 隔离、退出和静态压缩缓存通过 |
| 安装包 | `deploy\pack.cmd` 及 `deploy\pack.cmd --offline` 均完成类型检查和构建。两包的 1,633 个应用文件逐一相同，`--check` 和 SHA-256 校验通过。空缓存离线构建按预期停止并提示预热依赖 |
| 安装与回退 | `scripts/test-offline.sh` 28 项、`scripts/test-migrate-data.sh` 5 项通过。用模拟 Docker 检查两种挂载分别执行新版、兼容旧版、再执行新版的命令和路径。另用 `scripts/admin-upgrade-check.js` 加载新旧安装包的应用层，分别对两个临时库升级、重启、回退和再升级，保留账号、好友、战绩、牌桌快照、授权、审计及统计起点 |
| 规格 | `openspec validate --all --strict --no-interactive` 通过 17 项 |

**本地截图**　[桌面概览](screenshots/admin-overview.png) · [手机视口](screenshots/admin-mobile.png) · [授权名单](screenshots/admin-members.png)。使用当日新建的测试库，此前日期没有记录。

**尚未覆盖**　本地没有 Docker 引擎，未验证真实容器、Linux 挂载和目标服务器。OpenSpec 7.3 保留未完成，需在获授权的 HTTPS 测试环境用电脑和实体手机核对首次取码、三种角色、真实通话、重启及至少一局结算。

## 2.0.0 好友房实时语音

**本机功能、回归和离线包检查通过。公网跨网长局和真实设备音频仍待验收。** 语音默认关闭。见[玩家指南](getting-started.md#好友房实时语音)、[部署与排障](deployment-voice.md)和 [OpenSpec 清单](../openspec/changes/add-friend-room-voice-chat/tasks.md)。

### 本机复测

- `npm test` 通过 220 项，零失败、零跳过。[服务测试](../test/voice-service.test.js)、[网络测试](../test/voice-network.test.js)和[对端测试](../test/voice-peer.test.js)覆盖同桌鉴权、会话过期、换端、三种玩法、旧消息、限流、乱序候选和两端先后换发中转凭据。
- `npm run test:voice-chat -- --screenshots` 依次运行[控件检查](../scripts/voice-controls-check.js)、[中转失败检查](../scripts/voice-relay-check.js)和[四端通话检查](../scripts/voice-chat-check.js)。Chrome 159.0.8154.113 通过全套。另用 `node scripts/voice-chat-check.js --edge` 在 Edge 159.0.4402.72 通过四端检查。
- 旧报牌 `npm run test:voice` 仍可独立运行。该命令及 `test:interaction`、`test:handoff`、`test:friends`、`test:round`、`test:bots`、`test:series`、`test:browser`、`test:account`、`test:guidance` 均通过。`node scripts/audio-settings-check.js` 与 `node scripts/loading-check.js` 通过，含大厅不请求实时语音模块的检查。

### 按规格核对

| 规格 | 验证方法与结果 |
| --- | --- |
| [同桌通话](../openspec/changes/add-friend-room-voice-chat/specs/friend-room-voice/spec.md) · 6 条需求、12 个场景 | 两账号、两游客从候场、邀请入座到结算、续局、散桌。浏览器使用虚拟麦克风的测试脉冲区分四端，逐端检测实际播放混音，每端只听到另外三人。断开一对后其余五对继续。屏蔽续期回包后检查旧音轨按 10 秒授权期限停止。同页恢复只听，模拟手机登录接管后旧端停发，新端须主动加入。核对手牌、时限、累计分与战绩去重。 |
| [通话控制](../openspec/changes/add-friend-room-voice-chat/specs/voice-chat-controls/spec.md) · 6 条需求、12 个场景 | 检查只听免授权、主动开麦、迟到授权、拒绝后重试、播放拦截、按压取消及设备中断。同名换座仍定向静音，补位新人不继承。检查音乐衰减、报牌、恢复前台不开麦。经典和新春均检查 WebGL 与 Canvas，覆盖 1280×720、844×390、568×320、320×568、390×844。可查看[四人通话](screenshots/voice-chat-table.png)和[横屏结算](screenshots/voice-chat-mobile.png)。来电和真实手机操作仍需补测。 |
| [部署与隐私](../openspec/changes/add-friend-room-voice-chat/specs/voice-chat-deployment/spec.md) · 5 条需求、10 个场景 | 检查无配置、无账号、旧页面与新旧服务兼容、直连告知与取消、短期凭据、强制中转和故障。核对邀请、日志、战报、存档与在线备份未混入通话内容、原始协商信息或凭据。代理、离线升级及中转实测范围见下文。跨运营商自动中转和真实长局仍需补测。 |

### 部署与故障演练

- **升级回退**　在隔离目录用同一份临时 SQLite 库，从 1.9.4 升到 2.0.0 开启四端语音，再关闭语音并回退 1.9.4。两位账号玩家、两位游客、好友关系、首局两条个人战绩、第二局手牌与积分一致，各阶段 `quick_check` 和 `foreign_key_check` 通过。
- **站点代理**　本机临时 HTTPS 站点分别用 Nginx 1.31.11 和 Caddy 2.11.9。语音关闭、启用、再次关闭时，首页、`/healthz`、`/ws` 均正常。启用后 `/ws/voice` 对无效票据返回 4403。该检查只确认控制连接。
- **媒体中转**　在隔离的 Linux 虚拟机中运行离线镜像里的 Coturn 4.19.2。匿名分配返回 401，超额返回 486，监听 3478，中转端口在 49160–49259 内。虚拟机内 UDP 双端中转 40 发 40 收。最初的受限 NAT 没有返回 UDP 响应，改用仅绑定本机的隔离网卡后复测通过。
- **双向收音与中断**　两端 Chrome 分别用纯 TCP 和纯 UDP 接入同一 TURN 服务。两种测试都确认双向收音，初次连接及两轮加速换发凭据后，双方选中路径均为 `relay/relay`，各保留一条原连接。停掉中转后收音中断，14 秒内未出现直连候选，游戏连接正常。加速换发通过调整测试端点的签发时间触发，未实际等待十分钟。
- **离线交付**　`bash scripts/test-offline.sh release/mahjong-2.0.0-amd64.run` 通过 20 项检查，含默认关闭、配置查找、坏包拒绝、启动失败回退、Compose 和私密文件排除。核对游戏包及两种架构的中转包 SHA-256，校验镜像和应用层文件。Docker 命令使用模拟程序，未在真实 Docker 主机或生产卷部署。

### CentOS 上的 Coturn 启动检查

服务器回传的检查结果显示，游戏仍在运行 1.9.4，语音预检识别到原卷。Coturn 容器曾反复重启，日志为 `exec /usr/bin/turnserver: operation not permitted`。在同一台 CentOS 主机、Docker 26.1.3、同一 4.19.2 镜像下，隔离网络且不挂载配置，使用原权限运行 `turnserver --version` 的退出码为 1。仅增加 `--cap-add NET_BIND_SERVICE` 后输出 `4.19.2`，退出码为 0。

[启动脚本](../deploy/run-turn.sh)已修正。执行 `bash scripts/test-turn.sh` 校验两种架构的镜像文件能力、镜像 ID 和实际传给模拟 Docker 的参数。主机已有对应镜像时可用 `bash scripts/test-turn.sh --docker` 额外执行隔离版本检查。版本检查只验证程序可执行，后续还需核对端口监听及异地收音。详见[中转启动排障](deployment-voice.md)。

### 待补的现场验收

1. **任务 6.3**　在真实 HTTPS 测试站点用 Wi-Fi 与移动网络分别验证直连、自动中转和强制中转，连续通话跨过 10 分钟凭据期限，再中断、恢复中转。记录选中路径类型、双向收音、恢复秒数和带宽，不保存原始地址和凭据。
2. **任务 6.4**　记录桌面 Chrome、Edge、Android Chrome、iOS Safari 和微信内置浏览器的设备与版本。四人实测扬声器回声、蓝牙切换、来电、横竖屏、锁屏恢复和出牌操作，分别标注可通话、仅只听或只能打牌。上述自动化未使用真实麦克风和扬声器。

## 1.9.4 好友与在线邀请

- `npm test` 通过 199 项。新增的三组好友测试共 38 项，涵盖 SQLite 事务回滚、同名和换座、双向申请、越权、登录撤销、跨端同步、断线保座、重启和写盘失败。用可控时钟验证发出后 29,999 毫秒仍可加入，30,000 毫秒起拒绝。
- `test/friends-network.test.js` 使用独立 HTTP 和 WebSocket 会话。红中首局结算后从原座发申请，在另一端同意，普通成员回房邀请。房号加入与接受邀请竞争最后一个座位，仅成功入座者拿到手牌，四人能原桌续局。另验证四川和长沙的邀请流程。
- `npm run test:friends -- --screenshots` 通过。使用经典和新春皮肤，在 1280×720、844×390 和 568×320 检查按需加载与失败重试、申请提醒、免打扰、已有弹窗、多份邀请、换玩法撤邀、满房和换号清屏。冻结接收页面，实际等待 30 秒后恢复，邀请已撤下。可查看[结算加好友](screenshots/friends-results.png)、[好友列表](screenshots/friends-contacts.png)和[收到邀请](screenshots/friends-accept.png)。
- `npm run test:account`、`test:handoff`、`test:bots`、`test:series`、`test:round` 和 `test:browser` 通过，复测游客入房、账号登录、换端、补电脑、扫码、累计计分、托管和原桌续局。
- 本机用 80 个互为好友的模拟账号触发一轮状态同步，每个账号只读取一次好友资料，未额外逐对查询邀请偏好。使用内存库和模拟连接，仅验证查询次数。
- 在隔离目录使用同一 SQLite 数据库，从 1.9.3 升级到 1.9.4，重启后回退到 1.9.3，再升至 1.9.4。核对四个测试账号、原战绩、好友和待处理申请、黑名单及邀请偏好，确认旧邀请失效。各阶段通过 `quick_check` 与 `foreign_key_check`。关闭账号功能后仍可游客开房。

本轮使用本机 Node.js 服务、模拟邮箱和 Chrome 横屏模拟，未部署到目标服务器。Docker 升级、真实邮件、实体手机和异地网络仍按[服务器验收清单](roadmap.md#目标服务器验收)检查。

## 1.9.3 牌局恢复和换端

- `npm test` 通过 161 项。浏览器另用 `npm run test:bots` 确认真人补入、原桌续局、房主腾位和下一局四人开桌。`npm run test:voice` 验证了重连去重、一炮多响单次播报和过期不补播。
- `bash scripts/test-offline.sh release/mahjong-1.9.3-amd64.run` 通过 9 项模拟安装检查，核对 linux/amd64、镜像层摘要、恢复模块及私有文件排除。未在 CentOS 上部署。首次升级先空桌备份，确认保留同一个卷。
- `node --test test/recovery-crash.test.js` 启动独立游戏进程，强制结束后用同一个临时磁盘库重新启动。好友房已提交的换三张、匹配桌、人机练习已打出的牌和等待室设置都能恢复，暗牌不串座。旧出牌指令被拒，未成桌的排队回大厅。
- `node --test test/recovery.test.js test/room-store.test.js` 使用可控时钟检查停服时剩余 8 秒，停机一分钟后仍有 8 秒。重启后三分钟仍在本局可接回。覆盖普通再掉线、主动托管、全桌离线、移交房主、换人、胡牌展示与局间重启。通过 SQLite 触发器模拟写入故障，验证接管失败保留原凭据，结算事务回滚后重试只入账一次。
- 本机临时磁盘库一次实测，16 桌轮流写入 320 次独立事务，单次平均 0.52 毫秒，P95 为 0.96 毫秒，事件循环延迟 P95 为 1.65 毫秒。该测量不含网络或生产服务器负载。
- `node --test test/account-seat.test.js` 用临时库重启服务后，新设备用账号登录即可恢复原手牌，旧凭据不能抢回。`npm run test:handoff` 用独立 Chrome 会话模拟电脑与横屏手机，双向登录接手，检查原端清屏、保持登录、倒计时、原选择和刷新不反抢。
- `npm run test:account`、`test:series`、`test:round` 和 `test:browser` 通过。覆盖注册与找回、四局约局、二维码、战报、托管与原桌续局，账号测试用模拟邮箱。实体手机、生产卷和公网仍需按[验收清单](roadmap.md)检查。

## 专项验收

| 验收内容 | 结果 |
| --- | --- |
| 邮箱账号与个人战绩 | `npm run test:account` 以独立浏览器会话、临时 SQLite 和测试收件箱验证注册、找回、两端登录、对局入账、筛选、刷新和退出。`node --test test/account-history.test.js` 验证磁盘数据库重启、同名隔离、代打和翻页。`npm test` 另覆盖验证码用途、会话撤销及发信参数。自动化回归不发外部邮件。 |
| Linux DO 邮件实测 | 另用临时数据库，按[邮件部署说明](deployment.md#开启邮箱登录和战绩)指定连接 IP。桌面注册和横屏找回各发一封真实邮件，SMTP 均返回 250。测试在内存中取出待发正文里的验证码并提交，两次均通过，重放失败。重置后旧密码和会话失效，新密码可登录原账号。未读取收件箱，部署环境仍需核对实际到达、时延和垃圾邮件分类。 |
| 局中提示与明细 | `npm run test:guidance` 覆盖经典与新春、WebGL 与 Canvas、可见张数、同牌高亮、倒计时去重和结算续局。震动使用模拟接口。 |
| 好友约局 | `npm run test:series` 使用本机独立会话和固定牌例，验证选局数、出牌时间、累计、重连、原房下一组、战报并列与 PNG 下载。二维码测试将两种地址映射到本机，解码五种尺寸的截图，核对邀请链接与实际入座。实体手机扫码和异地公网仍需实测。 |
| 启动与资源加载 | [性能审查与冷缓存复测](loading-performance.md)覆盖默认大厅零录音、主题选择、分包预热、取消与过期、静态压缩及牌桌重绘。 |
| 鸿运新春 | 执行 `node scripts/skin-check.js --screenshots`，截图写入 `.tmp/skin/`。验证经典零新春请求、两地三玩法、按需查看特写、加载失败后重试、慢请求期间切回经典、双端独立外观、刷新重连、换三张选牌与计时器保留、WebGL 和 Canvas。另在 Chrome 对照 1844×853 大厅、1832×859 牌桌及 1672×941 特写，检查 568×320 和 844×390 触屏模拟布局。未进行实体手机验证。 |
| 规则与联机 | 87 项测试通过。四川 50 局，长沙和红中各 25 局，逐动作校验牌数和净分守恒。验证吃碰优先、多人胡、抢杠、癞子与鸟牌计分 |
| 好友房补位 | 三种玩法均通过两位真人加两名电脑的联机测试。另测房主移交、断线重连、重复请求和真人匹配隔离。执行 `npm run test:bots -- --screenshots`，在 Chrome 中验证 568×320 横屏、320×568 竖屏和电脑等待室，确认前第三位朋友入座时补位数从 2 变 1。三位真人加一名电脑完成两局，房主选「等朋友」后，第四位真人经原链接开第三局 |
| 房主切换玩法 | 联机测试覆盖等待页与结算页切换：凑齐四人或原位续局均按新玩法发牌，四川余 55 张先换三张，红中余 59 张庄家出牌。非房主、牌局进行中、匹配与练习桌、过期局号、非法玩法和多余字段都被拒绝且牌桌不变。浏览器验证等待页与结算页按钮仅房主可见，全桌主题、文案即时同步，下一局保留新玩法 |
| 主动托管和续局 | `npm run test:round -- --screenshots` 通过。四个独立 Chrome 触屏会话在同一房间连续完成两局。房主使用 WebGL，另三位使用兼容画布。验证切换托管不延时、刷新后接管、取消准备、四人准备后房号座位和玩法不变。第二局重新计分、恢复手动 |
| 续局边界 | 服务端实测好友房及匹配桌原桌续局、离线重连、超时与主动离桌后原号补位、重新匹配。旧局的托管、离桌、牌局互动和出牌请求都被拒绝 |
| 自动报牌 | `npm run test:voice` 在 Chrome 手机视口执行，女声报牌包的 35 个片段均有有效波形。使用固定牌序验证先后打出两张一万、碰、过、静音打二万、刷新重连、自摸和语音开关 |
| 声音设置 | `node scripts/audio-settings-check.js` 验证男女声各 56 个片段、42 句固定原声、两种主题、八首曲目、切换音色、音量、静音、刷新记忆、曲目加载失败回退、前后台切换和手机横屏操作。 |
| 局内互动 | `npm run test:interaction` 在四个独立 Chrome 会话中验证 7 页趣味语录、原声与经典语录、同桌气泡、声音片段、指定目标、三种道具的落点、静音、屏蔽动画及离桌清理。另在 13 种视口检查开局选牌和互动区的遮挡。[截图与调研](table-interactions.md) |
| 真人匹配 | 12 个套接字交错进入三条队列，按玩法各成一桌。验证重复操作、取消、重连、离线托管和再来一局 |
| 浏览器四端 | 四个独立 Chrome 会话。回环地址开房，经局域网地址的邀请链接和房号分别入座。验证换三张、定缺、出牌、刷新恢复、离桌与再次匹配。各会话只收到本人的暗手 |
| 湖南切换 | 两种湖南玩法均从庄家出牌开始。长沙余 55 张，红中余 59 张。验证湖南主题、规则、练习、跨玩法入房与刷新 |
| 手机浏览器模拟 | 390×844 竖屏。568×320、667×375、844×390 横屏。检查真实按钮命中、横屏一行手牌、转屏选牌保留。加速服务端倒计时完成整局、四人零和与再练一局 |
| 音乐与图形 | Chrome 的 Web Audio 振荡器在用户点击后运行，两套曲谱切换时采样到不同音高。WebGL 绘制通过，模拟阻断 Three.js 资源时兼容画布可显示牌桌 |
| 本机可达 | 回环地址和本机 WLAN 网卡的健康检查、首页与 WS 握手通过。Windows 启动器检测独立 NVM 新版运行时，未更改全局版本 |
| 部署 | Git Bash 语法检查、非法域名拒绝、Docker Compose 配置解析和 Caddy 配置校验通过。本机临时证书验证 HTTPS、WSS 和四端开桌 |

**验收边界**　尚未在真实手机、另一台物理设备或公网跨地区环境实测。本机没有 Docker 引擎，未构建运行 Linux 容器或在 CentOS 上部署，证书自动签发、跨网时延与并发容量须在目标环境验证。见[上线与回滚](deployment.md)。

## 胡牌提示与特效

2026-12-22 在本机 Chrome 和 Node.js 26.13.0 上复测。所有固定手牌、加速或延长窗口都只在测试进程生效。线上对局由服务器按每批 2000 毫秒计时，客户端动画不决定下一手或结算。

| 可复测入口 | 检查结果 |
| --- | --- |
| `npm test` | 共 87 项通过。分别覆盖好友房、全球匹配和练习桌的四川、长沙、红中九种组合。检查胡牌裁决前保密、四家当次净分、抢杠不收补杠分、多响一次翻鸟、牌值 0、起手无唯一摸牌、最后一张、三家胡及三玩法纯流局直接结算。 |
| `node --test test/network.test.js test/win-window.test.js` | 使用独立 WebSocket 连接。九种组合将展示期缩至 25 毫秒，另用四路连接验证默认两秒和另一房间隔离。手动、练习电脑、补位、主动托管、超时与离桌代打均能触发。提前操作、重复快照、切换托管和重连不改截止时间。验证下一家获得完整时限、过期回调不再摸牌、下一局重置及最后一人离桌清理。 |
| `node scripts/win-check.js --screenshots` | 固定九组牌，核对牌名、来源与胡家风位、昵称、四家增减、静音和高亮。简洁双响验证东 −5、南 +1、西 +4、北 0。湖南先提示再结算。截图时暂停测试时钟，另开一桌按默认时长连续三次自摸，第一家已胡后继续观战，重复快照不重启，中途刷新只恢复静态信息，第三次提示后才结算。 |
| `node scripts/win-renderer-check.js` | 替换演出并检查仅一个 WebGL 上下文，牌墙、手牌网格与坐标保持不变。四个视角分别验证三响、多人抢杠的指向，结束后释放材质、纹理和几何，停止重绘。 |
| `node scripts/win-layout-check.js` | 两个独立前台 Chrome 会话在同一好友房使用不同皮肤和显示偏好。为检查转屏，将窗口延长至 90 秒并由脚本提前结束。桌面 1366×768、横屏 568×320 和 844×390、竖屏 390×844 共 16 张图。最长昵称截断，已胡角标避开音乐键，关闭规则、互动和新春特写，误触不出牌。首局三响后原桌续局，次局双响后可正常打出九条。 |
| `node scripts/voice-check.js` | 男女声、静音、同一批多响播一次、后台和断线不补播、原桌下局复用序号、音频未就绪时不阻塞或追播。 |
| `node scripts/loading-check.js` 与 `node scripts/board-loading-check.js` | 大厅、候场、简洁、减少动态效果和 Canvas 回退均不请求专属演出模块。验证导入失败、迟到模块、快速离桌及切换牌桌，不补播旧动画。 |

其他回归包括 `npm run test:browser`、`npm run test:interaction`、`npm run test:round`、`npm run test:bots`、`node scripts/skin-check.js`、`node scripts/audio-settings-check.js` 和 `node scripts/music-loading-check.js`。定帧截图在 `.tmp/wins/`，转屏截图在 `.tmp/win-layout/`。将定帧命令的 `--screenshots` 换为 `--frames` 可按 25 帧/秒采集七段演出的连续画面。

[熊猫跃起](screenshots/win-panda.jpg) · [赤狐落地](screenshots/win-fox.jpg) · [点炮引线](screenshots/win-bomb.jpg) · [三响](screenshots/win-triple.jpg) · [多人抢杠](screenshots/win-intercept.jpg)

[568×320 横屏](screenshots/win-compact.png) · [844×390 简洁模式](screenshots/win-simple.png) · [390×844 新春竖屏](screenshots/win-portrait.png)

**实测范围**　胡牌专项使用本机回环地址的真实 WebSocket，已有四端浏览器用例还通过本机局域网地址入房。移动端使用 Chrome 触控仿真，WebGL 使用软件渲染。未测实体手机帧率、跨物理设备、真实公网延迟与丢包。

## 已有 Nginx 的单容器方案

### 1.9.2 邮箱首次选址

- 本机用空数据目录、无代理进程和 `SMTP_CONNECT_IP=auto` 运行 `node server/account/check-mail.js --fresh`，通过实时解析、TLS 和 SMTP 认证，未发送邮件。检查结束时目录仍为空。实测 DNSPod 与阿里云返回的地址不同，单凭 DNS 响应无法确定能否发信。
- `npm test` 通过 143 项，覆盖两家海外服务不可用、不同响应格式、地址不可达、IPv6 选择、证书错误、并发握手清理、错误地址回退和独立巡检。浏览器回归 `npm run test:account` 使用内存收件箱，覆盖注册、跨端登录、找回密码和旧会话失效，两套皮肤、五种尺寸均通过。
- `bash scripts/test-offline.sh release/mahjong-1.9.2-amd64.run` 通过 9 项模拟检查，另核对镜像层摘要、架构、版本与发信代码。未发现私有配置、授权码或备用地址记录。尚未在目标 CentOS 上安装该包。
- 生产服务器需要独立执行 [首次选址巡检](deployment.md#linux-do-邮箱直连)。只有 `--fresh` 通过才能确认当前网络无需手动指定地址，也没有借用历史记录。

### 1.9.1 邮箱自动选址

- `npm test` 通过 135 项，包含 HTTPS DNS 双源、缓存过期、并发合并、非法地址、握手失败换址、备用记录超期、认证与投递失败不重复提交等场景。`npm run test:account` 在两种皮肤、五种视口下通过。
- 临时数据库和空缓存启用 `SMTP_CONNECT_IP=auto`。本机借助现有 HTTPS 代理访问两家 DoH 服务，邮件通过 TLS 直接连接。桌面注册与横屏找回各投递一次，均获得 SMTP 250，两次共查询一轮 A 和 AAAA。测试只在内存中读取待发正文里的验证码。两次验证均成功，重复使用被拒绝，重置后旧密码与旧会话失效，新密码登录原账号。没有检查收件箱。
- 空目录巡检通过在线解析完成认证。另一个进程在无法访问 DoH 时，读取同一目录中的备用记录并通过认证。两次巡检均未发送邮件。部署环境的网络和首次启动是否有备用地址仍须[在服务器上确认](deployment.md#linux-do-邮箱直连)。
- `bash scripts/test-offline.sh release/mahjong-1.9.1-amd64.run` 通过 9 项模拟安装检查，含安装包同目录读取带 `auto` 的配置。复核了镜像摘要、架构、版本与发信模块，确认安装包未包含私有配置或地址缓存。
- 据部署者提供的 CentOS 日志，1.9.1 已读取安装包同目录的配置并启动，健康检查、首页和 WebSocket 大厅通信通过。首次自动解析失败，临时指定地址后通过连接与认证，巡检未发送邮件。该结果仅对应 1.9.1。后续见[路线图与验收清单](roadmap.md)。

### 1.9.0 离线安装

在项目根目录使用 Git Bash 5.2 的 `BASH_COMPAT=4.2` 和 `4.3` 两种兼容设置，分别执行 `bash scripts/test-offline.sh release/mahjong-1.9.0-amd64.run`。脚本使用模拟 Docker、临时目录和测试配置，不读取真实账号文件。覆盖游客启动、跨目录查找、显式路径优先、两种配置错误、仅校验、架构不匹配及两种损坏包检查。安装时数据卷参数始终存在，避免旧版 Bash 在 `set -u` 下展开空数组。兼容设置不能完全模拟旧版解释器，尚未在 CentOS 的原生 Bash 和真实 Docker 上复测。

服务器确认无进行中的牌局后，在安装包所在的私有目录运行以下命令。使用邮箱时，将 `account.env` 单独放在安装包旁，或先设置 `MAHJONG_ACCOUNT_ENV` 指向绝对路径。游客模式只需安装包。

```bash
bash mahjong-1.9.0-amd64.run --check
bash mahjong-1.9.0-amd64.run
curl -fsS http://127.0.0.1:13000/healthz
```

健康接口应返回 `{"ok":true}`。启用邮箱时另可执行 `docker exec mahjong node server/account/check-mail.js` 验证连接和认证，不触发真实邮件。

### 1.3.0 历史记录

- 1.3.0 两个 Linux 离线包分别针对 amd64 和 arm64。按 Node 24 官方镜像层与锁定的生产依赖组装，crane 校验通过。校验了架构、镜像清单和入口，两个应用层一致。取出应用层后在 Windows 的 Node.js 中运行全部 56 项测试通过。
- 已用 `.\deploy\pack.cmd --arch all --offline` 从本机缓存生成两个单文件包。各包内嵌的镜像摘要与对应归档及清单一致。检查了 [deploy 目录说明](../deploy/README.md) 的 13 个文件和本地链接。
- 在项目根目录用 Git Bash 执行下面两条命令。模拟 Docker 和主机架构，两份正式包各通过 5 项检查，覆盖仅校验、离线安装、架构不符、损坏包校验和损坏包安装。首次安装只使用本地镜像，异常路径均在调用 Docker 前退出。

  ```bash
  bash scripts/test-offline.sh release/mahjong-1.3.0-amd64.run
  bash scripts/test-offline.sh release/mahjong-1.3.0-arm64.run
  ```

- 1.3.0 已用 `--dry-run` 核对推送和拉取脚本的目标标签，未向阿里云推送。此前已通过本地回环测试仓库验证 amd64 推送与拉取，使用模拟 Docker 验证首次启动、更新、回退和冲突保护，尚未在真实 Docker 守护进程执行。
- Nginx 实际加载 `deploy/nginx-location.conf` 通过语法检查，代理本机 Node 的 13000 端口。HTTP/WS 和临时证书 HTTPS/WSS 均验证了三种玩法四人开桌。公网域名、服务器登录权限、SELinux 及跨网质量须在目标机核实。

## 实际画面

[横屏补齐](screenshots/bots-room-compact.png) · [竖屏补齐](screenshots/bots-room-portrait.png) · [动态确认](screenshots/bots-confirm-landscape.png) · [真人准备](screenshots/bots-ready-landscape.png) · [等朋友](screenshots/bots-wait-compact.png)

[托管横屏](screenshots/trustee-landscape.png) · [托管竖屏](screenshots/trustee-portrait.png) · [窄屏托管](screenshots/trustee-compact.png) · [原桌准备](screenshots/ready-landscape.png) · [竖屏准备](screenshots/ready-portrait.png) · [窄屏准备](screenshots/ready-compact.png) · [同一房间第二局](screenshots/round-two.png)

[四川大厅](screenshots/desktop.jpg) · [湖南大厅](screenshots/hunandesk.jpg) · [玩法切换](screenshots/picker.jpg) · [湖南牌桌](screenshots/hunantable.jpg) · [竖屏大厅](screenshots/hnphone.jpg) · [竖屏手牌](screenshots/table-portrait.png) · [结算](screenshots/settlement.png)

![四川横屏](screenshots/sichuan-landscape.png)

![湖南横屏](screenshots/changsha-lobby.png)

![横屏选牌](screenshots/table-landscape.png)
