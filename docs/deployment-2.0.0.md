# 川湘麻将 v1.9.4 → v2.0.0 部署步骤

适用于 `https://mj.yby6.com` 所在的 CentOS 服务器。首次升级从第 1 步开始。**本次 Coturn 已通过两次监听检查，可以从第 5 步继续。**

## 1. 确认旧版本和数据卷

```bash
cd /root/work/myproject/majinag
uname -m
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' mahjong
ip -o -4 addr show dev eth0
```

确认架构为 `x86_64`，镜像为 `mahjong:1.9.4`，数据卷为 `mahjong-data`，核对网卡地址与云控制台的内网 IPv4 一致。保留原来的 `account.env` 和 `mahjong-1.9.4-amd64.run`。

## 2. 配置网络并上传安装包

- 将 `turn.yby6.com` 的 A 记录直接指向服务器公网 IPv4，关闭 CDN 代理。
- 云安全组和服务器防火墙放行 `3478/TCP`、`3478/UDP`、`49160–49259/UDP`。
- 沿用游戏域名和 HTTPS 证书，确认 Nginx 同时代理 `/ws` 和 `/ws/voice`。

从本机项目的 `release/` 上传以下两个文件到服务器的 `/root/work/myproject/majinag/`。

- `mahjong-2.0.0-amd64.run`
- `mahjong-2.0.0-coturn-amd64.tar.gz`

## 3. 解压补充包，生成配置并预检

```bash
cd /root/work/myproject/majinag
tar -xzf mahjong-2.0.0-coturn-amd64.tar.gz --keep-old-files
chmod 600 account.env
if [ -f voice.env ]; then chmod 600 voice.env; fi
bash majinag-2.0.0.sh prepare
```

首次按提示输入云控制台显示的**公网 IPv4**。脚本自动生成 `voice.env` 和 `turnserver.conf`，与 `account.env` 放在同一层。看到「预检通过」后继续，游戏仍在运行。

## 4. 启动 Coturn 中转

在安装包所在目录执行，后续命令也都在这里运行。

```bash
bash majinag-2.0.0.sh turn
```

看到「TCP/UDP 3478 两次监听检查通过」即可继续。

> 本次旧脚本遇到 `exec /usr/bin/turnserver: operation not permitted`。仅在出现同一错误时，上传修正版 `majinag-2.0.0.sh` 替换同名文件，再执行 `bash majinag-2.0.0.sh repair-turn`。正常启动时跳过。

## 5. 将语音模式改为 auto

```bash
cd /root/work/myproject/majinag
sed -i 's/^VOICE_POLICY=relay$/VOICE_POLICY=auto/' voice.env
grep -E '^VOICE_(ENABLED|ORIGIN|POLICY)=' voice.env
```

确认以下三项。修改后无需重启 Coturn。

```dotenv
VOICE_ENABLED=true
VOICE_ORIGIN=https://mj.yby6.com
VOICE_POLICY=auto
```

## 6. 清桌后升级游戏

等所有玩家离桌后，在同一目录执行。脚本会短暂停服，自动备份数据库目录，沿用 `account.env` 和原数据卷 `mahjong-data`。

```bash
bash majinag-2.0.0.sh apply
```

备份保存在当前目录的 `before-2.0.0-*.tar.gz`。看到「游戏安装成功」后再验证。

## 7. 验证升级和通话

```bash
bash majinag-2.0.0.sh verify
docker inspect -f '{{.Config.Image}} {{.State.Status}}' mahjong
```

- 游戏显示 `mahjong:2.0.0 running`，健康检查返回 `{"ok":true}`。
- 巡检显示「语音信令入口通过，策略 auto，已配置中转」。
- 用原账号登录，核对好友和战绩。电脑连 Wi-Fi，手机用移动网络，进入同一好友房，分别加入语音、开启自由麦，确认双向收音。

## 8. 把数据库迁到主机目录（只做一次）

确认游戏已运行 v2.0.0。上传 `release/mahjong-2.0.0-amd64-data.run` 到原部署目录，保留配置文件，**不要提前创建 `data/`**。等所有玩家离桌后用 root 执行，迁移完成前请暂停登录和开局。

```bash
cd /root/work/myproject/majinag
bash mahjong-2.0.0-amd64-data.run --migrate-data
docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Source}} -> {{.Destination}}{{end}}{{end}}' mahjong
curl -fsS http://127.0.0.1:13000/healthz
```

迁移会短暂停服，备份整个原卷到 `before-data-*.tar.gz`，检查数据库副本后启动游戏。看到 `bind /root/work/myproject/majinag/data -> /data` 和 `{"ok":true}` 后，用原账号核对好友和战绩。主库在 `data/account/mahjong.sqlite`。

保留备份和原卷 `mahjong-data`。原卷只保留迁移时的数据，**迁移后不要再用旧版安装包或 `majinag-2.0.0.sh apply`**。

## 9. 后续版本打包、上传和升级

升级到 v2.0.1 时，另见[后台首次取码和回退步骤](deployment-2.0.1.md)。

1. **本地打包**。在 Windows 项目根目录双击 `deploy\pack.cmd`。脚本按 `package.json` 的版本号在 `release\` 下生成安装包。下文以 v2.0.1 为例，操作时用实际文件名。

2. **上传服务器**。只上传 `release\mahjong-2.0.1-amd64.run` 到 `/root/work/myproject/majinag/`，保留 `data/` 和原有配置文件。

3. **执行升级**。常规升级不会自动备份。清桌并[备份数据库](deployment.md#备份和恢复)后，在服务器执行以下命令。

   ```bash
   cd /root/work/myproject/majinag
   bash mahjong-2.0.1-amd64.run
   ```

安装包自动沿用同目录的 `data/`、`account.env` 和 `voice.env`。不用再加 `--migrate-data` 或重装 Coturn。未迁移的服务器继续沿用原命名卷。
