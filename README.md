<p align="center">
  <a href="docs/brand/logo.png"><img src="docs/brand/logo-small.png" width="124" height="124" alt="四川熊猫和湖南赤狐捧着一张红中"></a>
</p>

<h1 align="center">川湘麻将</h1>

<p align="center">
  <strong>四川血战到底 · 长沙麻将 · 红中麻将</strong><br>
  一款可以自己部署的四人 3D 网页麻将。手机和电脑打开同一个网址，就能坐到同一桌。
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#怎么开桌">怎么开桌</a> ·
  <a href="#好友与语音">好友与语音</a> ·
  <a href="#游戏画面">游戏画面</a> ·
  <a href="docs/rules.md">玩法与计分</a> ·
  <a href="#运营管理中心">运营管理中心</a> ·
  <a href="https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md">公网部署</a>
</p>

> **2026 年 12 月 23 日更新 · v1.9.4 至 v2.0.4**<br>
> 牌友可以在结算页互加好友，下次开桌直接邀请。好友房新增[四人实时语音](#好友与语音)。站点管理员可以在[运营管理中心](#运营管理中心)查看在线人数、处理异常牌桌、核对战绩、管理备份与邮件，还能发布全服公告、安排停服维护。
>
> 主分支 `main` 当前为 v1.9.4，已支持好友邀请。体验实时语音、管理后台和全服公告，请使用 [v2.0.4 开发版](https://github.com/yangbuyiya/mahjong/tree/0310e02f4399bb9675c8f89919b83a883ef3badf)。

[![鸿运新春主题下的四川血战到底，四位牌友在好友房中出牌](docs/screenshots/spring-match.jpg)](docs/screenshots/spring-match.jpg)

## 怎么开桌

游客打开大厅就能玩，三种玩法都支持以下开桌方式。

- **约朋友**　创建房间，每组可选 1、4、8 或 16 局，出牌限时可选 10、15、20 或 30 秒。朋友扫码、打开邀请链接或输入六位房号就能入座。两三个人也能开局，房主点「补齐并开局」即可让电脑坐满空位。
- **找牌友**　点「全球匹配」，同一服务器上选择相同玩法的四位真人会自动成桌。
- **自己练**　点「人机练习」，和三名电脑牌友直接开局。

好友房默认连打 4 局，每次出牌 20 秒。真人都准备好就能原桌续局。房主可以在等待或结算时切换下一局的玩法，也可以在结算时点「等朋友」，让电脑腾出座位。每局自动累计积分，打完可以把[本组排名和逐局分差](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/getting-started.md#连打和战报)保存成[战报图](docs/screenshots/friend-report.png)。

## 好友与语音

| 好友邀请 · v1.9.4 | 好友房四人语音 · v2.0.0 |
| :---: | :---: |
| [![大厅收到好友邀请，显示玩法、局数和倒计时](docs/screenshots/friends-accept.png)](docs/screenshots/friends-accept.png) | [![四人通话中的牌桌，可切换发言方式和单独静音](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/voice-chat-table.png)](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/voice-chat-table.png) |

**再约上次的牌友**　双方登录后，可以在好友房或匹配的结算页点昵称旁的加好友图标，也可以在大厅「好友」里输入玩家编号。对方同意后，[好友列表](docs/screenshots/friends-contacts.png)会综合手机和电脑的状态，显示谁在线、在匹配、已入房或正在打牌。还可以关闭「接收邀请」、删除好友或拉黑。

**邀请在线好友**　好友房里任何已登录的玩家都能点空座的「＋」，[邀请空闲且允许接收邀请的好友](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/getting-started.md#好友与在线邀请)。对方在大厅点「立即加入」就能入座。邀请 **30 秒有效，不占座**，先到先坐。

**从候场聊到下一局**　实时语音默认关闭。服务器[开启语音](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-voice.md)后，好友房里的真人都能点耳机图标[加入语音](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/getting-started.md#好友房实时语音)，游客也可以。手机请用 HTTPS 打开游戏。

- 加入时默认只听，无需麦克风权限。想说话时选「自由麦」或「按住说话」。
- 可单独静音某位牌友、调节通话音量，或开启降噪和「说话时降低音乐」。[通话设置](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/table-interactions.md#好友房实时语音)与报牌开关相互独立。
- 原桌续局可以继续聊，退出语音也能留在桌上。刷新页面或换设备后，需要重新加入语音。

## 账号、战绩与重连

- **个人战绩**　服务器[开启账号服务](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md#开启邮箱登录和战绩)后，在大厅用邮箱注册，忘记密码可用邮件验证码重置。登录后可跨设备查看[每局的牌友、胡法和分数](docs/screenshots/account-history.png)，也能按模式查看胜率。游客局只提供当桌结算和战报。
- **托管与重连**　临时有事可以开「托管」，回来再接手。普通掉线后保留原标签页，90 秒内可自动重连或刷新回桌。
- **换设备续打**　在另一台手机或电脑上[重新登录同一账号](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/getting-started.md#账号和个人战绩)，就能接回原座。旧设备退回大厅并保持登录。游客需用原标签页回桌。
- **公告与维护**　点大厅的滚动标题或桌边「公告」可看全文，出牌和通话照常进行。进入[准备维护](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/getting-started.md#公告与维护)后，已开局的玩家仍可重连并打完当前一局，结算后散桌。保留页面，重新开放后会自动回到大厅。

## 游戏画面

| 四川 · 熊猫与青山 | 湖南 · 赤狐与水镇 |
| :---: | :---: |
| [![四川麻将大厅](docs/screenshots/sichuan-lobby.jpg)](docs/screenshots/sichuan-lobby.jpg) | [![湖南麻将大厅，当前选择长沙麻将](docs/screenshots/hunan-lobby.jpg)](docs/screenshots/hunan-lobby.jpg) |
| **血战到底 · 换三张** | **红中麻将 · 摸牌出牌** |
| [![四川麻将起手选中三张万子](docs/screenshots/sichuan-exchange.jpg)](docs/screenshots/sichuan-exchange.jpg) | [![湖南红中麻将，手中有两张红中](docs/screenshots/hongzhong-match.jpg)](docs/screenshots/hongzhong-match.jpg) |

在大厅点「切换玩法」。**四川血战到底**先换三张、再定缺，有人胡牌后其余玩家继续。**长沙麻将**可以吃牌，小胡要用二、五、八做将。**红中麻将**里红中可以百搭，只能自摸。

- **出牌提示**　选中手牌会高亮桌面上的同牌。打出后能听牌时，可预览[能胡哪些牌、最多还有几张未见](docs/rules.md#选牌与听口)。最后 5 秒有声音提醒，也可开启震动。
- **动作与结算**　吃碰杠和胡牌可选 3D 特效或简洁显示。胡牌时全桌同步显示胡法和各家得失，终局后可在[结算明细](docs/rules.md#结算明细)逐笔核对分数。
- **手机与主题**　手机横屏时手牌排成一行，转屏会保留选牌。经典与[鸿运新春](docs/screenshots/spring-settings.png)可以在局中切换，每位玩家单独选择。
- **声音与互动**　普通话报牌可选男声或女声，8 首背景音乐可跟随地区或自选。点「互动」可选 56 句快捷语，点牌友的座位可以[送花、扔鸡蛋或西红柿](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/table-interactions.md#报牌快捷语和道具)。

## 运营管理中心

启用账号服务并完成[首次授权](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-access.md#首次启用)后，管理员可在电脑或手机上打开同一站点的 `/admin/`。后台沿用游戏邮箱和密码，独立登录和退出，不影响正在打的牌局。

| 功能 | 管理员能做什么 |
| --- | --- |
| [数据概览](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-metrics.md) | 查看在线账号、游客、排队人数和活跃房间，按近 7 天或 30 天对比活跃人数、结算局数和玩法占比。 |
| [授权与日志](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-access.md#会话与权限) | 超级管理员可分配或收回超级、普通、只读三种角色，查看全部操作日志。普通管理员可查本人操作。 |
| [玩家管理](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-players.md) | 按编号或昵称查找玩家，添加备注、纠正昵称、强制下线、封禁或解封。玩家正在打牌时，封禁在本局结束后生效。 |
| [房间管理](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-ui.md#房间排查) | 查看座位、托管和近期公开操作，筛查计时异常或长时间无进展的牌桌。可向单个房间发通知或确认解散，已结算成绩保留。 |
| [战绩管理](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-ui.md#查询和导出战绩) | 按玩家、日期、玩法和模式筛选，核对四家得分、胡牌和杠牌。纯游客局只计入概览。超级管理员可导出脱敏 CSV。 |
| [全服公告](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-access.md#公告与全服维护) | 普通和超级管理员可预览大厅滚动消息、入厅弹窗和局内通知，立即或定时发布，设置下架时间、更正或撤回。 |
| [全服维护](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-2.0.4.md) | 超级管理员可暂停新局，结束排队和候场。所有牌桌结束后，确认并校验本次备份才能进入正式维护。维护结束需手动重新开放。 |
| [数据库管理](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-database.md) | 检查 SQLite 完整性，在线备份、设置每日备份和保留天数。备份失败时后台告警并发送邮件提醒。 |
| [邮件管理](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-mail.md) | 巡检 SMTP 连接与认证，发送测试邮件，查询注册和找回密码的验证码发送结果、耗时及限流情况。 |

只读管理员可查看概览、玩家、房间、战绩、已发布的有效公告和维护状态。**数据库与邮件管理仅限超级管理员**。自动备份默认关闭，恢复数据需按[恢复指南](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/restore-2.0.3.md)在服务器上操作。

| 数据概览 · v2.0.1 | 四家结算 · v2.0.2 |
| :---: | :---: |
| [![后台在线人数与趋势图](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/admin-overview.png)](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/admin-overview.png) | [![后台查看单局四家结算](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/admin-games.png)](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/admin-games.png) |

查看 v2.0.3 的[在线备份与计划](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/admin-database.png)和[邮件巡检与发送记录](https://raw.githubusercontent.com/yangbuyiya/mahjong/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/screenshots/admin-mail.png)，或阅读[后台使用说明](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/admin-ui.md)。

## 快速开始

安装 **Node.js 22.13 或更高版本**。下载[主分支源码](https://github.com/yangbuyiya/mahjong/archive/refs/heads/main.zip)或 [v2.0.4 开发版源码](https://github.com/yangbuyiya/mahjong/archive/0310e02f4399bb9675c8f89919b83a883ef3badf.zip)并解压。Windows 用户可以直接双击 [`start.cmd`](start.cmd)。也可以在项目根目录运行以下命令。

```sh
npm ci
npm start
```

打开 [本机大厅](http://127.0.0.1:3000/)。同一 Wi-Fi 下只需一台电脑启动服务，其他人用手机打开邀请链接即可。异地联机需要将服务[部署到公网](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md)，所有人访问同一个域名。

以上步骤可直接玩游客局。主分支可按[部署指南](docs/deployment.md#开启邮箱登录和战绩)开启邮箱账号。v2.0.4 还可以配置[语音直连或 TURN 中转](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-voice.md)。

**v2.0.4 可选后台**　Docker 镜像和离线包已包含后台页面。从源码运行后台时，先在项目根目录执行 `npm --prefix admin-web ci --ignore-scripts` 和 `npm run build:admin`，再启动服务。

## 项目与文档

浏览器用 **Three.js** 绘制牌桌，无法使用 WebGL 时自动切换到 Canvas。**Node.js** 服务端负责发牌、判定和计分，通过 **WebSocket** 同步牌局。好友房语音使用 **WebRTC**，后台使用 Vue 3、TypeScript、Element Plus 和 ECharts。

从 v1.9.3 起，**SQLite** 会保存好友房、已开局的匹配和练习。启用账号服务后，账号、好友关系和个人战绩也保存在同一数据库。保留数据重启服务后，电脑会临时代打未回来的玩家，本局结束前都能接回。未成桌的匹配需重新排队。详见[升级和牌局恢复](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md#升级和牌局恢复)。

- **玩家指南**　[开房与重连](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/getting-started.md) · [玩法与计分](docs/rules.md) · [语音与互动](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/table-interactions.md)
- **部署与维护**　[Docker 离线部署](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/deploy/README.md) · [Nginx](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md) · [Caddy](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-caddy.md) · [数据迁移](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md#将现有命名卷迁到主机目录) · [备份和恢复](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment.md#备份和恢复)
- **版本升级**　[v2.0.0 语音与中转](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-voice.md) · [v2.0.1 运营概览与授权](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-2.0.1.md) · [v2.0.2 玩家、房间与战绩](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-2.0.2.md) · [v2.0.3 数据库与邮件](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-2.0.3.md) · [v2.0.4 全服公告与维护](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/deployment-2.0.4.md)
- **开发与验证**　[通信协议](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/protocol.md) · [按需加载](docs/loading-performance.md) · [测试与验收](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/verification.md) · [路线图](https://github.com/yangbuyiya/mahjong/blob/0310e02f4399bb9675c8f89919b83a883ef3badf/docs/roadmap.md)

项目代码采用 [MIT 许可](LICENSE)。[美术与音乐](docs/art.md)及[第三方音频](public/audio/credits.html)的来源和许可另有说明。

## 社区致谢

我们认同 [LINUX DO](https://linux.do/) 社区开放分享、彼此互助的精神。感谢每一位分享经验、耐心答疑的社区成员。
