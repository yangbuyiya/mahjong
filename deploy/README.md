# 川湘麻将部署目录

**[从 2.0.4 升级到 2.0.5](../docs/deployment-2.0.5.md)**，正常升级沿用原有数据、账号和语音配置。游戏进程监控随包启用，查看整机指标需另行[安装主机采集](../docs/host-monitor.md)，[中转计量](../docs/deployment-voice.md#可选中转计量)默认关闭。

**[从 2.0.3 升级到 2.0.4](../docs/deployment-2.0.4.md)**，首次升级请先清桌、隔离外部访问并停服备份。保留原数据挂载与管理员授权。后续版本可用后台维护模式组织升级。

**[从 2.0.2 升级到 2.0.3](../docs/deployment-2.0.3.md)**，清桌并[停服备份](../docs/deployment.md#备份和恢复)，沿用原挂载、管理员授权和语音配置。自动备份默认关闭。另见[从 2.0.1 升级到 2.0.2](../docs/deployment-2.0.2.md)及[首次授权](../docs/deployment-2.0.1.md#3-首次开通后台)。

**服务器已装 Docker，Nginx 跑在宿主机上，推荐用新版 `.run` 离线安装。** 游客模式只需上传安装包。启用邮箱登录和个人战绩时，在同一私有目录再放一份独立的 [`account.env`](../docs/deployment.md#开启邮箱登录和战绩)。安装包已包含游戏镜像和启动脚本，服务器无需下载源码、登录镜像仓库或安装 Node.js、Python、Compose。

**从 1.9.4 升级到 2.0.0**，保留原数据卷和账号配置即可。好友房实时语音默认关闭，游客也能独立启用。参见[语音配置、可选中转与回退](../docs/deployment-voice.md)。

**首次从 1.9.2 或更早版本升级到 2.0.0，请先等所有牌桌结束并离桌。** 旧版没有进行中牌局的存档。另存旧包，已有数据库时先[备份完整数据目录](../docs/deployment.md#备份和恢复)。原来使用 `/etc/mahjong/account.env` 的服务器，可在每次执行新版安装包前运行 `export MAHJONG_ACCOUNT_ENV=/etc/mahjong/account.env` 继续使用原文件，也可将配置迁到安装包旁。

1.9.3 起会为游客和登录玩家保存当前牌局。单容器默认使用 `mahjong-data`，也可[一次性迁到安装包旁的 data/](../docs/deployment.md#将现有命名卷迁到主机目录)。两种方式在容器内均用 `MAHJONG_DATA_DIR=/data/account`，同一份数据只运行一个游戏实例。保留数据重启后，好友房、已开局的全球匹配与人机练习可续打，排队中的玩家需重新匹配。详见[升级和恢复规则](../docs/deployment.md#升级和牌局恢复)。

**从 1.9.3 升级到 1.9.4**，请保留原数据卷和账号配置。已启用账号时，好友、申请、黑名单和邀请偏好保存在现有 SQLite 中。在线邀请只保留 30 秒，服务重启后需要重新邀请。游客仍可用链接、房号或二维码加入。详见[好友数据升级和回退](../docs/deployment.md#好友数据升级和回退)。

Linux DO 邮箱可选用 [`SMTP_CONNECT_IP=auto`](../docs/deployment.md#linux-do-邮箱直连)，仅适用于 `mail.linux.do`、端口 `465`、`SMTP_SSL=true`。1.9.2 新增腾讯 DNSPod 和阿里云解析。升级后运行 `docker exec mahjong node server/account/check-mail.js --fresh` 可验证首次选址，忽略且不改动已有记录。普通巡检去掉 `--fresh`，可建立或使用备用记录。两种巡检均不发邮件。

## 最短部署流程

1. **在 Windows 项目根目录打包**。先在服务器执行 `uname -m` 确认 CPU 架构，再按表选一行。命令在 PowerShell 执行，成品放在项目的 `release/` 下。

   | 服务器输出 | 电脑上的打包命令 | 安装包 |
   | --- | --- | --- |
   | `x86_64` | `.\deploy\pack.cmd` | `mahjong-2.0.5-amd64.run` |
   | `aarch64` | `.\deploy\pack.cmd --arch arm64` | `mahjong-2.0.5-arm64.run` |

2. **上传并启动**。将新版安装包上传到服务器的私有目录。已有同目录配置时，更新只需替换 `.run`。首次启用邮箱时，另行上传或创建 `account.env`，执行 `chmod 600 account.env`。在上传目录中使用有 Docker 权限的账号执行以下命令。下例是 x86_64，ARM 服务器把文件名中的 `amd64` 换成 `arm64`。

   ```bash
   bash mahjong-2.0.5-amd64.run
   curl -fsS http://127.0.0.1:13000/healthz
   ```

   返回 `{"ok":true}` 表示服务已响应。安装前可执行 `bash mahjong-2.0.5-amd64.run --check` 校验内嵌镜像与采集组件，不会调用 Docker。

3. **首次接入域名**。把 [nginx-location.conf](nginx-location.conf) 中的 `location /` 放进麻将独立域名的 HTTPS `server` 块，替换原来的同名段。保留自己的证书和域名，执行 `sudo nginx -t && sudo nginx -s reload`。手机关闭 Wi-Fi 后打开 `https://你的域名/`，创建房间并邀请异地朋友入桌。无需对公网开放 13000。

如果 Nginx 也在 Docker 容器里，请看[容器网络说明](../docs/deployment.md#备用操作)。容器内的 `127.0.0.1` 指向该容器自己。

## 账号配置从哪里读取

- 如果指定了 `MAHJONG_ACCOUNT_ENV`，优先使用它指向的现有文件，路径必须是绝对路径。
- 未指定时，新版 `.run` 只查找**安装包所在目录**的 `account.env`。从其他目录执行也一样，不查当前工作目录，不回退到 `/etc/mahjong/account.env`。单独运行 `run.sh` 和通过 `deploy.sh` 部署 Compose 仍默认读取 `/etc/mahjong/account.env`。
- 未指定路径且默认文件不存在，或文件为空时，使用游客模式。显式路径错误、文件不可读或格式错误会报错，需修正后再运行。

## 语音配置从哪里读取

`voice.env` 与账号、邮件配置分开。优先使用 `MAHJONG_VOICE_ENV` 指定的绝对路径，其次是 `.run` 所在目录中的同名文件。单独执行 `run.sh` 或 `deploy.sh` 时，默认位置是 `/etc/mahjong/voice.env`。默认文件缺失时不开通语音。不要把长期密钥放在源码目录或安装包中。

## 每个文件是做什么的

| 文件 | 在哪里用 | 用途 |
| --- | --- | --- |
| [README.md](README.md) | 本机或服务器 | 本页。按环境选择部署方式，查找命令和各文件职责。 |
| [pack.cmd](pack.cmd) | Windows 开发机 | 离线打包入口，调用 `pack.py`。修改代码后运行它生成新包。 |
| [pack.py](pack.py) | 开发机 | 按锁文件安装生产依赖，将游戏和对应架构的 Linux Node.js 基础镜像打包，生成镜像归档、校验清单和单文件安装包。 |
| [install.sh.in](install.sh.in) | 打包时自动使用 | 安装包模板。打包时填入版本、架构、校验值和 `run.sh`，再附上镜像。服务器执行生成的 `.run`，无需单独运行模板。 |
| [run.sh](run.sh) | 已有 Nginx 的服务器 | 单容器启动和更新。默认从阿里云拉取，加 `--local` 使用已导入的镜像。映射 `127.0.0.1:13000 → 3000`，巡检失败时尝试恢复旧容器。已内嵌到 `.run`。 |
| [nginx-location.conf](nginx-location.conf) | 宿主机 Nginx | 反向代理配置片段，转发网页、健康接口、`/ws` 和 `/ws/voice` 实时连接。仅需在现有域名中配置一次。 |
| [probe.mjs](probe.mjs) | 游戏容器或开发机 | 检查 `/healthz`、首页及 WebSocket 大厅收发。启动脚本会自动执行，也可手动巡检公网 HTTPS 和 WSS。加 `--voice` 单独核对语音信令。 |
| [push.cmd](push.cmd) | Windows 开发机 | 用 Git Bash 调用 `push.sh` 向阿里云发布镜像。离线安装可跳过。 |
| [push.sh](push.sh) | 开发机 | 默认用 Docker Buildx 构建并推送。加 `--archive` 用 crane 校验并推送已有镜像，不会重新打包最新代码。 |
| [.local-config.example](.local-config.example) | 开发机，可选 | 阿里云仓库地址和凭证样例。需要时复制为 `.local-config` 供 `push.sh` 读取。真实配置留在本机，切勿提交或上传。 |
| [account.env.example](account.env.example) | 服务器，可选 | 邮箱注册和重置的配置模板，未含凭据。按[配置读取规则](#账号配置从哪里读取)单独存放 `account.env`，勿打包或提交。 |
| [voice.env.example](voice.env.example) | 游戏服务器，可选 | 语音开关、公开站点、连接策略和中转凭据模板。 |
| [pack-turn.py](pack-turn.py) | 开发机，可选 | 按架构准备独立 Coturn 镜像和校验文件，无需本机 Docker。 |
| [turnserver.conf.example](turnserver.conf.example) 和 [run-turn.sh](run-turn.sh) | 中转服务器，可选 | 按[中转指南](../docs/deployment-voice.md)配置、校验和启动 Linux 独立中转。 |
| [deploy.sh](deploy.sh) | 空白服务器 | 另一套入口，需要完整源码和 Docker Compose。支持 `up`、`check`、`status`、`logs`、`rollback`。已有 Nginx 占用 80/443 时请跳过。 |
| [compose.yaml](compose.yaml) | 由 `deploy.sh` 调用 | 定义游戏和 Caddy 两个容器、健康检查、日志、独立游戏数据卷、证书卷及 80/443 端口。 |
| [Caddyfile](Caddyfile) | Caddy 容器 | 读取 `GAME_DOMAIN`，由 Caddy 管理 HTTPS 并代理到 `game:3000`。已有 Nginx 时用不到。 |

## 打包和更新

开发机使用 Python 3.11+、Node.js 22.13+ 和 npm，无需本地 Docker。首次打包需要联网获取基础镜像和依赖。缓存齐全时可加 `--offline`。Linux 或 macOS 在项目根目录运行 `python3 deploy/pack.py`，参数相同。

```powershell
# 一次打两种架构
.\deploy\pack.cmd --arch all

# 仅用本机缓存打包 2.0.5
.\deploy\pack.cmd 2.0.5 --offline
```

默认版本取自 `package.json`。更新时保留上一份兼容的 `.run`，将新包上传到原目录并用 Bash 执行。已迁移的服务器自动沿用 `data/`，不要再指定 `MAHJONG_DATA_VOLUME` 或用只支持命名卷的旧包回退。脚本遇到其他方式创建的同名 `mahjong` 容器会停止，不会替换它。

从 v2.0.3 回退到 v2.0.2 前，先停用自动备份并等待维护任务结束。常规停服目录包排除 `./backups`，另存托管副本。完整迁移保留这些文件。回退期间无邮件统计，再升级时核对采集缺口。恢复请按[新目录或新卷隔离验证步骤](../docs/restore-2.0.3.md)操作。

回退到 1.9.2 或更早版本前，先清桌并备份。1.9.2 可沿用两种邮件巡检，1.9.1 使用普通巡检。回退到更早版本时，先把 `account.env` 中的 `SMTP_CONNECT_IP=auto` 改为空值或已确认的固定 IP，再执行旧包。如果旧脚本不支持 `SMTP_CONNECT_IP`，请删除这一整行。必要时用 `MAHJONG_ACCOUNT_ENV` 显式指定配置文件的绝对路径。

| `release/` 中的文件 | 如何使用 |
| --- | --- |
| `mahjong-版本-架构.run` | 推荐上传的单文件包，用 `bash` 执行。 |
| `mahjong-amd64.tar.gz`、`mahjong-arm64.tar.gz` | 单独的 Docker 镜像。手动部署时按架构选一个，执行 `docker load -i mahjong-amd64.tar.gz` 后再执行 `bash run.sh --local 2.0.5`。版本须与打包时一致。 |
| `mahjong-images.sha256` | 对应上述镜像归档的 SHA-256 清单，供 `push.sh --archive` 校验。 |
| `mahjong-版本-架构.tar.gz` 和同名 `.sha256` | 多版本共存时可单独保存。推送脚本选用该版本归档与无版本号归档中较新的一份，并核对镜像内标签。 |
| `mahjong-turn-4.19.2-架构.tar.gz` 和同名 `.sha256` | 配合 `run-turn.sh` 使用的可选离线中转镜像与校验文件。 |
| `mahjong.zip`、`mahjong.tar.gz` | 另行发布的项目源码包。用于开发或 Compose 部署，不能交给 `docker load`。 |

## 其他发布方式和排查

- **使用阿里云 ACR**　开发机运行 `.\deploy\push.cmd --archive` 推送已打好的默认架构镜像，在服务器登录仓库后运行 `bash run.sh`。自定义版本需在推送与启动时指定相同标签。详见[推送、拉取与反代](../docs/deployment.md)。
- **没有 Nginx 的新机器**　准备完整源码后按 [Caddy 部署说明](../docs/deployment-caddy.md) 操作。
- **查看服务**　在服务器执行 `docker logs --tail 50 mahjong`。开发机已安装项目依赖时，可运行 `node deploy/probe.mjs https://你的域名` 检查实际域名的网页和大厅连接。
