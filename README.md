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
  <a href="#游戏画面">游戏画面</a> ·
  <a href="docs/rules.md">玩法与计分</a> ·
  <a href="docs/deployment.md">公网部署</a>
</p>

[![鸿运新春主题下的四川血战到底，四位牌友在好友房中出牌](docs/screenshots/spring-match.jpg)](docs/screenshots/spring-match.jpg)

## 怎么开桌

- **约朋友**　创建房间，选好局数和出牌时间。朋友可以扫码、打开邀请链接或输入六位房号。两三个人也能开局，房主点「补齐并开局」即可让电脑坐满空位。
- **找牌友**　点「全球匹配」，同一服务器上选择相同玩法的四位真人会自动成桌。
- **自己练**　点「人机练习」，和三名电脑牌友直接开局。

临时有事可以开「托管」，回来再接手。打完一局，好友房里的真人都准备好就能原桌续局。朋友晚点到，房主可以在结算时点「等朋友」，腾出电脑的座位。

**想再约上次的牌友？** 登录后，在结算页点昵称旁的加好友图标，或在大厅「[好友](docs/getting-started.md#好友与在线邀请)」里输入玩家编号。对方同意后，你们就能在好友房点空座的「＋」邀请彼此。邀请保留 30 秒，先到先坐。

**想换设备接着打？** 牌局中在手机或电脑上重新登录同一账号，会自动接回原座，另一端退回大厅并保持登录。游客请保留原标签页。

**想跨设备看战绩？** 在开启账号服务的大厅点「账号」，用邮箱注册。电脑和手机登录同一账号后，点「[战绩](docs/screenshots/account-history.png)」可以看每局的牌友、胡法、分数和分类统计。游客仍能直接开玩，游客局只提供当桌结算和战报。

## 游戏画面

| 四川 · 熊猫与青山 | 湖南 · 赤狐与水镇 |
| :---: | :---: |
| [![四川麻将大厅](docs/screenshots/sichuan-lobby.jpg)](docs/screenshots/sichuan-lobby.jpg) | [![湖南麻将大厅，当前选择长沙麻将](docs/screenshots/hunan-lobby.jpg)](docs/screenshots/hunan-lobby.jpg) |
| **血战到底 · 换三张** | **红中麻将 · 摸牌出牌** |
| [![四川麻将起手选中三张万子](docs/screenshots/sichuan-exchange.jpg)](docs/screenshots/sichuan-exchange.jpg) | [![湖南红中麻将，手中有两张红中](docs/screenshots/hongzhong-match.jpg)](docs/screenshots/hongzhong-match.jpg) |

在大厅点「切换玩法」。**四川血战到底**先换三张、再定缺，有人胡牌后其余玩家继续。**长沙麻将**可以吃牌，小胡要用二、五、八做将。**红中麻将**里红中可以百搭，只能自摸。

选中手牌会标亮桌面上的同牌，能听牌时还会提示可胡哪些牌。终局后可以逐笔核对分数。好友房默认连打 4 局，自动累计每局输赢，打完可以把[总战报](docs/screenshots/friend-report.png)保存成图片。

- **手机横屏**时手牌排成一行，转屏会保留选牌。经典与[鸿运新春](docs/screenshots/spring-settings.png)可以在局中切换，每位玩家单独选择。
- **普通话报牌**可选男声或女声，背景音乐可跟随地区或自选曲目。点「互动」发快捷语，点牌友的座位可以[送花、扔鸡蛋或西红柿](docs/table-interactions.md)。

## 快速开始

安装 **Node.js 22.13 或更高版本**，[下载源码](https://github.com/yangbuyiya/mahjong/archive/refs/heads/main.zip)并解压。Windows 用户可以直接双击 [`start.cmd`](start.cmd)。也可以在项目根目录运行以下命令。

```sh
npm ci
npm start
```

打开 [本机大厅](http://127.0.0.1:3000/)。同一 Wi-Fi 下只需一台电脑启动服务，其他人用手机打开邀请链接即可。异地联机需要将服务[部署到公网](docs/deployment.md)，所有人访问同一个域名。

## 项目与文档

浏览器用 **Three.js** 绘制牌桌，无法使用 WebGL 时自动切换到 Canvas。**Node.js** 服务端负责发牌、判定和计分，通过 **WebSocket** 同步牌局。从 1.9.3 开始，SQLite 会保存好友房、已开局的匹配和练习。服务重启后，电脑会临时代打未回来的玩家，本局结束前都能接回。未成桌的匹配需重新排队。详见[升级和牌局恢复](docs/deployment.md#升级和牌局恢复)。[启用邮箱登录和战绩](docs/deployment.md#开启邮箱登录和战绩)后，账号和个人战绩也保存在同一个数据卷。

[开房与重连](docs/getting-started.md) · [Docker 部署](deploy/README.md) · [通信协议](docs/protocol.md) · [按需加载](docs/loading-performance.md) · [测试与验收](docs/verification.md)

项目代码采用 [MIT 许可](LICENSE)。[美术与音乐](docs/art.md)及[第三方音频](public/audio/credits.html)的来源和许可另有说明。
