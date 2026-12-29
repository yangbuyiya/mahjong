# 川湘麻将部署 · 已有 Docker 和 Nginx

游戏前后端在同一个镜像里。以下以 **Linux x86_64 服务器、宿主机 Nginx、麻将专用子域名** 为例。继续使用原有域名、证书和 443 端口。无需 Compose，服务器无需安装 Node.js。三种玩法共用一个容器。

**只玩游客局，直接部署即可。** 如需邮箱登录、战绩和好友功能，首次启动前在服务器[配置账号](#开启邮箱登录和战绩)。已有部署请先核对以下升级步骤。

**[从 2.0.5 升级到 2.0.6](deployment-2.0.6.md)**，请先在隔离环境验证桌面更新与回退。若仍在 2.0.4，请先看[2.0.5 升级说明](deployment-2.0.5.md)，清桌并确认维护备份后，沿用原来的安装方式。整机指标需在重建游戏容器前[安装主机采集](host-monitor.md)，中转计量单独启用。

**[从 2.0.3 升级到 2.0.4](deployment-2.0.4.md)**，首次升级请先清桌、隔离外部访问并停服备份。保留原数据挂载与管理员授权。后续版本可用后台维护模式组织升级。

**[从 2.0.2 升级到 2.0.3](deployment-2.0.3.md)**，沿用原挂载、管理员授权和语音配置。新增[数据库管理](admin-database.md)和[邮件管理](admin-mail.md)，自动备份首次升级默认关闭。另见[从 2.0.1 升级到 2.0.2](deployment-2.0.2.md)及[首次授权](deployment-2.0.1.md#3-首次开通后台)。

**从 1.9.4 升级到 2.0.0**，保留原数据卷、账号文件、域名和代理。语音默认关闭，游戏安装包无需额外拉取镜像。要让好友房通话，请另备独立的 `voice.env`。参见[实时语音配置、独立中转、验收和回退](deployment-voice.md)。

## 升级和牌局恢复

1. **从 1.9.2 或更早版本首次升级时，先让所有牌友结束并离桌。** 旧版只在内存中运行牌局，无法为旧桌补存档。保留旧安装包和原配置，已有数据库时先[停服备份](#备份和恢复)。
2. 使用原数据卷，按下方[离线部署](#方案一--离线部署)或镜像拉取流程启动 2.0.6。数据库启动时自动建表。容器继续用 `MAHJONG_DATA_DIR=/data/account`，无需额外数据库容器。不启用邮箱时，游客也会保存当前局，个人历史战绩仍只对登录玩家开放。
3. **同一个数据卷只运行一个游戏实例。** 对支持相同存档格式的版本，保留卷重启即可恢复好友房、已开局的匹配和练习，保留好友房组内累计分。未凑齐四人的队列需要重新匹配。跨到无法读取存档的旧版前，先清桌并备份，防止再次升级时恢复过期牌桌。

服务恢复后，未回来的真人由电脑临时代打，本局结束前可以接回。整桌无人在线时电脑打完本局，正常结算后散桌。有真人在线时按原规则续局。游客需保留原浏览器标签页；登录玩家在另一台设备重新登录后，须在提示中主动确认接管，原设备随后退出牌桌。演练时请用测试桌，避免电脑替真实玩家出牌。

### 好友数据升级和回退

1. 从 1.9.3 升级前，保存旧安装包和账号配置，空桌后[备份完整数据目录](#备份和恢复)。记录原卷名。单容器默认用 `mahjong-data`，Compose 默认用 `sichuan-mahjong_game_data`。
2. 沿用原卷和账号配置启动 1.9.4。启用账号时会在现有 SQLite 中增量建表，无需额外服务或新环境变量。已有账号从空好友列表开始，历史对手不会自动成为好友。游客仍能用链接、扫码和房号加入。
3. 刷新浏览器，用两个测试账号互加好友，在好友房确认能收到邀请。重启后检查好友列表、待处理申请、黑名单与邀请偏好。原邀请已失效，需重新邀请。备份中包含好友关系，请按账号数据同样保护。
4. 需要回退到 1.9.3 时，等所有人离桌，再备份当前数据并使用原配置和原卷执行旧包，例如 `bash mahjong-1.9.3-amd64.run`。旧版可继续使用原账号和战绩，忽略新增的好友表。浏览器刷新后确认能登录。再升级到 1.9.4 时仍使用这个卷，验证好友信息恢复。仅在需要将全部数据回到旧时间点时才恢复旧备份，以免丢失备份后的变更。

## 开启邮箱登录和战绩

所有部署方式都优先使用 `MAHJONG_ACCOUNT_ENV` 指定的已有文件，必须填写服务器上的绝对路径。未指定时按下表查找。

| 启动方式 | 默认配置位置 |
| --- | --- |
| 新版离线安装包 `.run` | 仅查找与 `.run` 同目录的 `account.env`。从其他目录执行时，也按安装包所在目录查找，不回退到 `/etc/mahjong/account.env`。 |
| 单独执行 `run.sh`（含 `--local`）或用 `deploy/deploy.sh` 启动 Compose | `/etc/mahjong/account.env` |

未指定路径且默认文件不存在，或配置文件为空时，服务以游客模式启动。显式指定的路径有误、文件存在但不可读或文件格式错误时，部署会报错，请修正后重试。

**从旧版离线包升级**时，若要继续使用原有的 `/etc/mahjong/account.env`，每次安装或更新都可在安装命令前指定该路径。

```bash
MAHJONG_ACCOUNT_ENV=/etc/mahjong/account.env bash mahjong-2.0.6-amd64.run
```

也可将原文件迁到新版安装包所在的私有目录，保留文件名 `account.env` 和权限 `600`，并在启动前执行 `unset MAHJONG_ACCOUNT_ENV` 取消旧设置。

### 首次配置

1. 按上表在服务器创建仅部署账号可读的 `account.env`，权限设为 `600`。内容参照[配置模板](../deploy/account.env.example)。每行填写一项，等号两侧不加空格，值不用引号。`SMTP_USER` 填 SMTP 登录名，`SMTP_FROM` 填服务商允许的发件邮箱，`SMTP_PASSWORD` 填授权码。真实文件独立保存，勿提交、打包或发送给他人。

   ```dotenv
   GAME_ORIGIN=https://mj.example.com
   SMTP_ENABLED=true
   SMTP_HOST=smtp.qq.com
   SMTP_CONNECT_IP=
   SMTP_PORT=465
   SMTP_USER=
   SMTP_FROM=
   SMTP_PASSWORD=
   SMTP_SSL=true
   SMTP_TO=
   ```

2. 将 `GAME_ORIGIN` 替换为玩家实际访问的 HTTPS 源，非标准端口要写全，如 `https://mj.example.com:8443`。不带路径。QQ 邮箱先开启 SMTP 并创建授权码。若使用 Linux DO 邮箱，将主机改为 `mail.linux.do`，端口仍为 `465`、`SMTP_SSL=true`，换用对应服务的账号和授权信息。请以服务商配置和下方连通性测试为准。使用 587 等 STARTTLS 端口时设 `SMTP_SSL=false`，仍[强制加密并校验证书](https://nodemailer.com/smtp)。`SMTP_TO` 留空，验证码只发往本次注册或重置的邮箱，10 分钟有效。
3. 运行下方任一部署命令。自选路径时，在启动前执行 `export MAHJONG_ACCOUNT_ENV=/服务器绝对路径/account.env`，后续更新也要保留该设置。更改邮件配置后重新执行部署命令以重建容器。凭据由运行环境传给游戏进程，有 Docker 管理权限的人能查看，勿公开 `docker inspect` 和 Compose 的完整配置。
4. 启动后运行 `docker exec mahjong node server/account/check-mail.js`，只检查 SMTP 连接、加密及认证，[不会发邮件或验证最终投递](https://nodemailer.com/smtp#verifying-the-connection)。如遇超时，检查服务器 DNS、出站端口和邮件服务可用性。认证失败则核对登录名和授权码。再用自己的邮箱在 HTTPS 大厅进行一次注册收信测试。使用 Compose 时将上面的 `mahjong` 换成 `"$(docker ps -q --filter label=com.docker.compose.project=sichuan-mahjong --filter label=com.docker.compose.service=game)"`。

未设 `SMTP_ENABLED=true` 时只开放游客功能。启用后缺少必要字段会报配置错误。数据目录由容器设置，本机调试时可用 `node --env-file=外部文件路径 server/index.js`，另填 `MAHJONG_DATA_DIR` 指向项目外的私有目录。仅开发时可用 `GAME_ORIGIN=http://127.0.0.1:3000`。

### Linux DO 邮箱直连

从 1.9.1 至 1.9.4 升级到 2.0.0 时，已设 `SMTP_CONNECT_IP=auto` 可沿用原配置。默认省略该项或留空，按域名连接。只有 Linux DO 邮箱的 465 隐式 TLS 支持直连。若要开启自动选址，在服务器的 `account.env` 中替换以下四项，保留其余账号配置，然后重新部署。

```dotenv
SMTP_HOST=mail.linux.do
SMTP_PORT=465
SMTP_SSL=true
SMTP_CONNECT_IP=auto
```

也可将 `auto` 换成一个经管理员确认的固定 IPv4 或 IPv6 地址，不加方括号、协议或端口。两种直连方式均保留 `SMTP_HOST=mail.linux.do`，TLS 握手时不发送 SNI，认证前仍强制校验证书链和原域名。服务商可能更换地址，请勿在镜像或脚本中硬编码 IP。

**验证首次选址**。从 1.9.2 起，自动模式支持以下两种巡检。两者都验证 SMTP 连接与认证，不发送邮件。

```bash
# 仅限 auto。忽略已有记录，也不写入记录，模拟首次部署
docker exec mahjong node server/account/check-mail.js --fresh
# 普通巡检。可建立或使用备用记录，与游戏共用
docker exec mahjong node server/account/check-mail.js
```

`--fresh` 成功表示当前无需预设 IP 或旧记录即可连接。若只有普通巡检成功并提示使用备用地址，仍需排查实时解析或新地址的连通性。

自动模式按需向腾讯 DNSPod、阿里云、Google 和 Cloudflare 发起加密 DNS（DoH）查询，只查询邮件主机地址，不发送账号或凭据。游戏启动时不查询，并发请求共享查询，按 DNS 记录的 TTL 在内存中缓存结果，到期后按需刷新。

普通巡检和游戏在持久卷的 `/data/account/smtp-address.json` 保存最近验证成功的公网地址和时间。解析失败或返回的地址无法建立可信连接时，可尝试七天内的备用地址，每次连接都重新校验证书。只在建连阶段切换地址，认证和投递失败不会自动重发。

#### 手动建立备用记录

若四家服务均未提供可连接的地址，又没有有效备用记录，自动选址会失败。请检查服务器到解析服务的出站 HTTPS 和到邮箱的 TCP 465。若已确认当前有效的公网 IP，可在 `auto` 模式下将下面的占位文字换成该地址再执行。两次巡检都不会发送邮件。

```bash
docker exec -e SMTP_CONNECT_IP=已确认的公网IP mahjong node server/account/check-mail.js &&
docker exec mahjong node server/account/check-mail.js
```

第一条命令只为本次巡检临时指定固定 IP，验证成功后在持久卷中建立备用记录。第二条使用容器原有的 `auto` 配置确认连接。若仍失败，请检查持久卷写权限、出站 HTTPS 与 SMTP 端口，或直接在 `account.env` 中指定固定 IP 后重新部署。

**回退到 1.9.1** 可保留原配置和数据卷。该版仅使用 Google 和 Cloudflare 解析，回退后请运行普通巡检。回退到更早版本前，把 `account.env` 中的 `SMTP_CONNECT_IP=auto` 改为 `SMTP_CONNECT_IP=` 或已确认的固定 IP。若旧脚本不支持 `SMTP_CONNECT_IP`，请删除整行。

## 方案一 · 离线部署

服务器执行 `uname -m`。如果是 `x86_64`，将 `release/mahjong-2.0.6-amd64.run` 以二进制方式上传。需要自行打包时，在 Windows 项目根目录执行 `.\deploy\pack.cmd`。若为 `aarch64`，执行 `.\deploy\pack.cmd --arch arm64`，上传和执行时把文件名中的 `amd64` 改成 `arm64`。

游客模式只需上传新版 `.run`。启用账号时，将独立的 `account.env` 另行上传或创建在同一个私有目录。例如，执行 `bash /opt/mahjong/mahjong-2.0.6-amd64.run` 时，默认读取 `/opt/mahjong/account.env`。下次更新只需替换安装包，保留原配置。

在服务器的上传目录中，用有 Docker 权限的账号运行以下命令。

```bash
bash mahjong-2.0.6-amd64.run
curl -fsS http://127.0.0.1:13000/healthz
```

安装包会检查架构和镜像完整性，执行 `docker load` 并用内嵌的 `run.sh --local` 启动。看到 `{"ok":true}` 后跳到[接入已有 Nginx](#接入已有-nginx)。无需额外上传 `run.sh` 或登录仓库。开发机要求、离线缓存、更新与回退详见[部署目录说明](../deploy/README.md)。

### 将现有命名卷迁到主机目录

已用单容器运行 v2.0.0 时，可按[一次性迁移步骤](deployment-2.0.0.md#8-把数据库迁到主机目录只做一次)用同版本支持迁移的安装包执行 `--migrate-data`。请在 Docker 所在的 Linux 主机上用 root 执行，保留原配置并确保有足够空间存放备份和副本。目标是安装包旁边的 `data/`，容器内仍为 `/data`。清桌后再操作，迁移期间不要启动其他实例。

迁移后把新版安装包放回原目录，直接用 Bash 执行。安装器会核对现有挂载。若原容器仍用命名卷且同目录已有 `data/`，请先查清来源。原卷及迁移备份不会同步新增数据。不要运行仅支持命名卷的旧安装器或指定 `MAHJONG_DATA_VOLUME`。

## 方案二 · 从阿里云发布

### 1. 本机推送到阿里云

在阿里云 ACR 确认有 `yby6/mahjong` 仓库，建议用私有仓库。以下默认沿用杭州仓库域名。以控制台的「访问凭证」和「仓库基本信息」为准。若控制台给出 `crpi-...` 新域名，须在本机和服务器使用相同域名。参见[阿里云推送和拉取镜像](https://help.aliyun.com/zh/acr/user-guide/use-a-container-registry-personal-edition-instance-to-push-and-pull-images)。

在 Windows 运行 `.\deploy\pack.cmd` 生成 2.0.6 镜像归档，准备好 crane 工具后，在项目根目录的 PowerShell 执行以下命令。按提示在本机输入 ACR 登录名和镜像仓库访问密码，或使用 `deploy/.local-config`。仓库凭证和服务器发信设置分开保存。

```powershell
.\deploy\push.cmd --archive
```

此命令校验并推送现有 `release/mahjong-amd64.tar.gz`。若同目录的 `mahjong-2.0.6-amd64.tar.gz` 更新，则使用这份归档及其同名 `.sha256`。镜像内标签与目标版本不一致时会终止。换电脑时需自行准备镜像、校验文件及 [crane](https://github.com/google/go-containerregistry/tree/main/cmd/crane) 或走下方 Docker 构建流程。镜像要先推送成功，服务器才能拉取。

### 2. 服务器拉取并运行

将新版 [run.sh](../deploy/run.sh) 复制到服务器，旧版脚本的默认镜像标签可能不同。进入脚本所在目录，使用同一个有 Docker 权限的账号执行。私有仓库首次需要登录，登录名和密码都按 ACR 控制台提示输入。

```bash
docker login registry.cn-hangzhou.aliyuncs.com
bash run.sh
curl -fsS http://127.0.0.1:13000/healthz
```

脚本会拉取 `registry.cn-hangzhou.aliyuncs.com/yby6/mahjong:2.0.6`，以 `mahjong` 为容器名启动，映射 `127.0.0.1:13000:3000`，验证首页和 WebSocket 握手。健康接口返回 `{"ok":true}`。无需在云安全组开放 13000。若同名容器由其他命令创建，脚本会退出并保留原容器。

## 接入已有 Nginx

在麻将专用域名的 HTTPS `server` 块里替换原 `location /`，保留自己的 `server_name` 和证书。让网页、`/healthz`、`/ws` 和可选的 `/ws/voice` 都走这个域名的根路径，不能把应用挂在 `/mahjong/` 子路径。保留请求的 Host 和[WebSocket 升级头](https://nginx.org/en/docs/http/websocket.html)。

```nginx
location / {
    proxy_pass http://127.0.0.1:13000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 300s;
}
```

```bash
sudo nginx -t && sudo nginx -s reload
```

用手机移动数据打开 `https://你的域名/healthz`，再打开域名首页创建房间。用其他网络打开邀请链接，验证四人能进同一桌。页面正常但一直断线时检查 `/ws` 是否返回 101。启用语音时再用 `node deploy/probe.mjs https://你的域名 --voice` 验证信令入口，然后用两个设备实际相互收音。完整跨网检查见[验收表](deployment-caddy.md#公网验收)。

### 更新探测与静态缓存的代理检查

客户端靠 `/release.json` 探测发布变化，靠首页里的发布标识比较运行版本。代理对这两个入口**不要长期缓存**：`/release.json` 被缓存固定后，已打开的页面探测不到新发布，发布回退也会被误读；首页带 ETag 协商（`Cache-Control: no-cache`），原样转发即可。检查方法：部署新版后，`curl -s https://你的域名/release.json | head -c 200` 的 `version` 应立即变为新版本；回退旧版时同样立即变化。若代理开启了缓存，请为 `/release.json` 配置 `proxy_no_cache 1` 或跳过缓存区。

Nginx 不需要为 Service Worker 做额外配置：`/sw.js` 与普通静态文件一样走协商缓存，客户端自行管理本地副本。客户端的离线缓存只存同源公开静态资源；代理不应改写这些响应的内容类型，也不要对静态路径注入额外查询参数，否则内容校验会把它们当作不同资源。

客户端回退演练（v2.0.6 → 无发布索引的旧服务）由 `node scripts/update-check.js` 覆盖：旧站连续确认后客户端自行注销本地缓存并透传旧站，服务器侧无需下发清理脚本。只需保证回退时 `/healthz` 与首页正常可访问，客户端即会在退避确认后自动恢复旧版入口。

## 备份和恢复

单容器默认使用 [Docker 命名卷](https://docs.docker.com/engine/storage/volumes/) `mahjong-data`，迁移后使用安装包旁的 `data/`。Compose 默认使用独立的 `sichuan-mahjong_game_data`。数据库位于容器内 `/data/account/mahjong.sqlite`，目录属主为 `1000:1000`。下面的备份命令直接读取当前容器的挂载，适用于这两种存储方式。不要执行 `docker compose down -v` 或清理备份卷。

**SQLite 使用 WAL 模式，最新提交可能仍在 `mahjong.sqlite-wal` 中。** 不要在运行中单独复制主文件。按用途选择备份方式。

| 方式 | 内容与用途 |
| --- | --- |
| [后台在线备份](admin-database.md) | v2.0.3 起超级管理员可在对局期间创建并校验独立的 `account/backups/任务编号.sqlite`。恢复时只使用该副本，不搭配原库日志。 |
| 日常停服目录包 | 在 `/data/account` 下归档主库、当时存在的 `-wal`、`-shm` 及同批文件。排除托管的 `./backups`，避免重复打包。已有备份另行保存。 |
| [完整迁移包](#将现有命名卷迁到主机目录) | 同版本 `.run --migrate-data` 归档整个 `/data`，保留 `account/backups/` 和已有文件。迁移与升级分开执行。 |

以下 Bash 命令用于日常停服备份。先清桌、等待维护任务结束，确认没有其他实例写入该卷。脚本会在备份后自动重启原容器。Compose 请将 `container` 换成游戏容器 ID。

备份写入当前私有目录，可能含暗牌、牌墙、账号和会话数据，需限制访问并异地加密保存。邮件、语音和中转配置另存。恢复旧备份会回到备份时间点，当时未结束的局也可能继续代打，请优先选用空桌时的备份。

```bash
(
  set -eu
  umask 077
  container=mahjong
  image=$(docker inspect -f '{{.Image}}' "$container")
  test -n "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' "$container")"
  backup=$(mktemp "./mahjong-$(date +%Y%m%d-%H%M%S)-XXXXXX.tar.gz")
  docker stop "$container"
  trap 'docker start "$container" >/dev/null' EXIT
  docker run --rm --network none --volumes-from "${container}:ro" \
    "$image" tar --exclude='./backups' -C /data/account -czf - . > "$backup"
  entries=$(tar -tzf "$backup")
  grep -Fx './mahjong.sqlite' <<< "$entries"
  if grep -Eq '^\./backups(/|$)' <<< "$entries"; then
    echo "归档含托管备份，请检查排除规则。" >&2
    exit 1
  fi
  echo "备份已保存 $backup"
)
```

**恢复必须保留原库，先按[隔离恢复步骤](restore-2.0.3.md)在全新目录或新卷验证。** 在线副本以 `mahjong.sqlite` 放入空的 `account/`，停服目录包解到新挂载的 `account/`，完整迁移包 `before-data-*.tar.gz` 解到新挂载根目录。保留数字属主与权限，切勿混入其他时间点的 WAL。验证前先隔离外部访问和出站邮件，在离线副本停用计划、处理旧凭据及未完成任务。不要直接覆盖原库或同时开放两个实例。

## 备用操作

- **只有镜像归档时**　将镜像与 `run.sh` 上传后，[导入镜像](https://docs.docker.com/reference/cli/docker/image/load/)并运行 `docker load -i mahjong-amd64.tar.gz && bash run.sh --local 2.0.6`，随后接入 Nginx。按架构和实际版本号调整命令。源码包 `mahjong.tar.gz` 不能作为镜像导入。
- **更换仓库**　用 `ALIYUN_REGISTRY`、`NAMESPACE`、`IMAGE_NAME` 环境变量覆盖默认值。例：本机 PowerShell 设置 `$env:ALIYUN_REGISTRY='你的ACR域名'`，服务器 Bash 设置 `export ALIYUN_REGISTRY='你的ACR域名'` 并执行 `docker login "$ALIYUN_REGISTRY"`。ARM 版发布前在 PowerShell 设置 `$env:DOCKER_PLATFORM='linux/arm64'`。
- **从源码构建并发布**　在有 Docker Buildx 的开发机，先登录或按 [配置样例](../deploy/.local-config.example) 填写仅自己可读的 `deploy/.local-config`。执行 `bash deploy/push.sh 2.0.6`，Windows 也可执行 `.\deploy\push.cmd 2.0.6`。新代码须重新构建，勿加 `--archive`。服务器执行 `bash run.sh 2.0.6`。可先传 `--dry-run` 预览目标。其他版本请同步更换推送和启动标签。
- **Nginx 也在容器里**　普通桥接网络下，Nginx 容器的 127.0.0.1 指向它自身。将两个容器接入同一个用户自定义 Docker 网络，代理改成 `http://mahjong:3000`。每次替换游戏容器后重新接入该网络并重载 Nginx。
- **新服务器没有反向代理**　可按[另一套 Caddy 部署说明](deployment-caddy.md)操作。已有 Nginx 占用 80/443 时不要运行 `deploy/deploy.sh`。
