# 川湘麻将 · 项目架构与部署流程

以 v2.0.5 的单机部署为例。**游戏和管理后台共用一个 Docker 容器。** 需要跨网语音中转时加装 Coturn，需要整机监控时启用主机采集器。

## 一局麻将怎么运行

```text
手机或电脑浏览器
    │ HTTPS / WSS
    ▼
Nginx（mj.yby6.com）
    │ 127.0.0.1:13000 → 容器端口 3000
    ▼
mahjong（Node.js）
    ├── /           游戏大厅和牌桌
    ├── /admin/     运营管理后台
    ├── /ws         同步出牌、碰杠胡和结算
    └── /ws/voice   验证语音资格、协商连接
```

服务器负责校验操作和计分。内置 SQLite 保存账号、好友、牌局和战绩，数据挂载到容器外，升级时继续沿用。

## 为什么要装这些组件

| 需要的功能 | 用什么 | 为什么需要 |
| --- | --- | --- |
| 公网访问 | Nginx + HTTPS 证书 | 用同一域名访问游戏和后台，转发实时连接，让浏览器可以申请麦克风权限 |
| 运行游戏 | Docker + `mahjong` | 离线包已包含前后端、Node.js 和 SQLite，服务器无需另装 Node.js、MySQL 或 Redis |
| 注册、找回密码、备份告警 | [SMTP 邮箱](deployment.md#开启邮箱登录和战绩) | 在 `account.env` 配置发信账号。只玩游客局可跳过，管理后台需要游戏账号 |
| 好友房语音 | 浏览器 WebRTC + [Coturn](deployment-voice.md) | 不同网络下两人可能无法直连，独立的 `mahjong-turn` 容器负责中转音频 |
| 整机监控 | [mahjong-monitor](host-monitor.md) | 游戏自带进程监控。要看整台服务器的 CPU、内存、磁盘和网卡，需在宿主机每 10 秒采集一次，游戏只读采集结果 |
| 中转流量 | [Coturn 内置指标](deployment-voice.md#可选中转计量) | 采集器读取本机 `127.0.0.1:9641/metrics`，无需开放公网端口或另装 Prometheus |

**语音怎么走**　玩家加入好友房语音后，游戏服务器帮助双方建立连接。`auto` 模式下，音频能直连就直接在浏览器之间传输，直连失败才经 Coturn 转发。后台统计的是该中转实例已结束会话的收发字节，直连不计入。游戏报牌和音效由浏览器本地播放。

## 首次部署和日常升级

**首次部署**　按[部署指南](deployment.md)准备 Docker、域名和 Nginx，按需配置账号与语音。Coturn 需单独部署。整机采集器随游戏包提供，首次接入时先执行 `--install-monitor` 和 `--check-monitor`，再安装游戏。启用后台后，按[首次授权](admin-access.md#首次启用)设置超级管理员。

**日常升级**　通常只需上传一个新版 `.run`，已有 Coturn 和主机采集器可继续使用。以下以 v2.0.5 为例，后续换成对应版本的文件名。

1. 在 Windows 项目根目录执行 `.\deploy\pack.cmd`，把 `release/` 下的新版 `.run` 上传到服务器原目录。
2. 在服务器原目录执行 `bash mahjong-2.0.5-amd64.run --check`，确认采集组件和游戏镜像均通过校验。
3. 在后台「全服维护」开始准备。等当前单局结束、清桌后确认备份，校验成功并进入正式维护。
4. 执行 `bash mahjong-2.0.5-amd64.run` 更新游戏。核对版本、健康检查、数据挂载和后台登录，再手动恢复开放。

**升级时保留**　部署目录为 `/root/work/myproject/majinag`。保留原 `data/` 或 `mahjong-data` 数据卷、`account.env`、`voice.env`、`turnserver.conf` 和 `monitor/monitor.env`。备份与旧安装包留作回退。具体命令见 [v2.0.5 升级与回退](deployment-2.0.5.md)。
