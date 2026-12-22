# 本机验收记录

Windows 上使用 Node.js 26.13.0、Chrome 和独立 WebSocket 会话验证。可由项目根目录执行 `npm test` 及 `npm run test:browser -- --screenshots` 复测。脚本用临时端口，浏览器验收需要 Chrome。

| 验收内容 | 结果 |
| --- | --- |
| 启动与资源加载 | [性能审查与冷缓存复测](loading-performance.md)覆盖默认大厅零录音、主题选择、分包预热、取消与过期、静态压缩及牌桌重绘。 |
| 鸿运新春 | 执行 `node scripts/skin-check.js --screenshots`，截图写入 `.tmp/skin/`。验证经典零新春请求、两地三玩法、按需查看特写、加载失败后重试、慢请求期间切回经典、双端独立外观、刷新重连、换三张选牌与计时器保留、WebGL 和 Canvas。另在 Chrome 对照 1844×853 大厅、1832×859 牌桌及 1672×941 特写，检查 568×320 和 844×390 触屏模拟布局。未进行实体手机验证。 |
| 规则与联机 | 62 项测试通过。四川 50 局，长沙和红中各 25 局，逐动作校验牌数和净分守恒。验证吃碰优先、多人胡、抢杠、癞子与鸟牌计分 |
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

## 已有 Nginx 的单容器方案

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
