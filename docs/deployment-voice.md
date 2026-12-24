# 好友房实时语音部署

v2.0.0 默认关闭语音。只升级游戏时，按 [Nginx 单容器部署](deployment.md)或 [Caddy 部署](deployment-caddy.md)沿用原域名、账号设置和数据卷即可。游戏安装包不含中转服务。语音与邮箱、账号互相独立，游客也能在好友房加入。

## 开启语音

1. 先确认玩家从同一个 HTTPS 域名进入游戏。原 [Nginx 配置](../deploy/nginx-location.conf)或 [Caddyfile](../deploy/Caddyfile) 已代理整个站点。自定义代理需同时转发 `/ws`、`/ws/voice`，保留 Host（含非标准端口）、Origin 和 WebSocket 升级头。媒体由浏览器间的 WebRTC 连接承载。
2. 将 [voice.env.example](../deploy/voice.env.example) 复制为服务器私有目录中的 `voice.env`，权限设为 `600`。不要提交或打包实值，避免分享 Docker 检查输出或完整 Compose 配置。文件每行一项，使用 `KEY=value`，不加引号、空格或行尾注释。示例为允许直连的最小配置，请换成玩家实际访问的源。

   ```dotenv
   VOICE_ENABLED=true
   VOICE_ORIGIN=https://mj.example.com
   VOICE_POLICY=auto
   ```

3. 在维护窗口重新执行部署命令，浏览器刷新。安装包 `.run` 只查找**包所在目录**的 `voice.env`，单独的 `run.sh` 及 `deploy.sh` 默认查找 `/etc/mahjong/voice.env`。可显式指定服务器绝对路径，如 `MAHJONG_VOICE_ENV=/opt/mahjong/voice.env bash mahjong-2.0.0-amd64.run`。自定义路径和卷名每次更新时都要沿用。运行中的容器不会自动读取文件变化。

| 字段 | 含义 |
| --- | --- |
| `VOICE_ENABLED` | 仅 `true` 开启。默认位置没有文件、空文件或 `false` 时游戏照常运行。 |
| `VOICE_ORIGIN` | HTTPS 的协议、域名和非默认端口，若有账号则与 `GAME_ORIGIN` 一致。去掉尾斜线、路径和查询串。仅回环开发可用 HTTP，例如 `http://127.0.0.1:3000`。 |
| `VOICE_POLICY` | 默认 `auto` 允许直连，同桌可能获知网络地址。可配置中转作为备选，否则部分跨网组合可能不通。`relay` 强制中转，故障时也不尝试直连。 |
| `VOICE_STUN_URLS` | 可空。仅 `auto` 使用，示例为 `stun:turn.example.com:3478`。 |
| `VOICE_TURN_URLS` | `relay` 必填。示例为 `turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp`。两个地址列表各限 8 个地址，英文逗号分隔。使用 `turns:` 时只支持 TCP。 |
| `VOICE_TURN_SECRET` | 配置 TURN 时必填。与所有已列中转的共享密钥相同，32 至 256 个字符，限英文字母、数字和 `+/=_-`。 |

显式路径不可读、字段未知、重复键、开关或策略拼写错误时部署脚本会在替换游戏容器前退出。服务发现站点、连接地址或密钥配置无效时关闭语音，游戏仍可用。不要在 `account.env` 或网页中设置语音密钥。

## 可选的独立 Coturn

已有兼容 [Coturn REST 认证](https://github.com/coturn/coturn)的服务可直接填入地址和密钥。保持两台服务器时间同步。游戏服务仅向已验座并加入通话的成员发放有效期 10 分钟的临时凭据，约 8 分钟后按在桌资格更新。离桌后不能续领，已签发的临时凭据在到期前仍可能用于分配，须配合中转配额。不要记录原始协商帧、候选地址、票据、凭据或媒体内容。

### 准备离线镜像

开发机在项目根目录运行以下命令之一。Python 3.11+ 即可，首次需联网获取固定版本的官方镜像，缓存齐全时可加 `--offline`。

```powershell
python -X utf8 deploy/pack-turn.py
python -X utf8 deploy/pack-turn.py --arch arm64
```

[打包脚本](../deploy/pack-turn.py)锁定 `coturn/coturn:4.19.2` 的 Linux 平台摘要，校验来源清单、架构、配置及各镜像层。按服务器 `uname -m` 选择 `amd64`（x86_64）或 `arm64`（aarch64）。从可信渠道向 Linux Docker 主机的全新私有目录上传以下文件。

- `release/mahjong-turn-4.19.2-amd64.tar.gz` 及同名 `.sha256`，ARM 主机换为 `arm64`。
- [run-turn.sh](../deploy/run-turn.sh)、[turnserver.conf.example](../deploy/turnserver.conf.example) 和 [voice.env.example](../deploy/voice.env.example)。

### 地址、端口和配额

模板使用一块有公网 IPv4 的网卡。将中转域名的 A 记录指向它。在防火墙和安全组中，仅针对中转开放客户端入口 **3478/UDP 和 TCP**，以及媒体中转 **49160–49259/UDP**。保留回包和中转出站 UDP。不要经由 Nginx 或 Caddy 的 HTTP 代理转发这些端口，游戏继续使用 443。

- `listening-ip` 与 `relay-ip` 写服务器实际绑定的地址，`realm` 换为中转域名。若位于 NAT 后，两项写本机地址，并按 [Coturn 配置说明](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf)添加 `external-ip=公网IPv4/本机IPv4`。保持中转端口一一映射，检查同一公网地址的回流访问。两端同走这一台中转时也要能互通。
- 样例禁用匿名转发、组播和向常见内网网段转发。独立隔离中转网络，限制向内部服务和云元数据地址的访问。按本机业务收紧出站规则时保留同一中转地址上的媒体端口。不要为解决 NAT 问题开放整个内网。
- 单个临时身份最多 12 个分配，全局 80 个。单次分配每方向限 128000 字节/秒，总带宽上限参数为 10240000 字节/秒。实际容量依赖网络、设备、同时说话人数和重连情况。扩容时同步调整端口范围、配额和带宽。
- 示例不启用 TURN 的 TLS 监听。如果需要 `turns:turn.example.com:5349?transport=tcp`，还需移除 `no-tls`，配置 `tls-listening-port=5349`、`cert` 与 `pkey`，在启动脚本中把匹配域名的完整证书链和私钥只读挂载到对应路径，授权容器用户读取，并开放 TCP 5349。游戏站点始终使用 HTTPS。

### 首次配置和启动

以下命令仅在新目录执行一次，不要覆盖已有配置。使用可信终端，关闭命令跟踪。生成一份随机共享密钥直接写入两个文件，无需打印。若使用独立游戏主机，将 `voice.env` 安全传给游戏主机，确认权限，并移除中转主机上的多余副本。

```bash
(
  set -euC
  umask 077
  secret=$(openssl rand -hex 32)
  { cat turnserver.conf.example; printf '\nstatic-auth-secret=%s\n' "$secret"; } > turnserver.conf
  { grep -v '^VOICE_TURN_SECRET=' voice.env.example; printf '\nVOICE_TURN_SECRET=%s\n' "$secret"; } > voice.env
)
```

编辑 `turnserver.conf` 完成上述地址设置。编辑 `voice.env`，启用语音、替换站点、填入中转地址并选定策略。保留生成的密钥行。然后在中转主机执行以下命令。

```bash
sudo chown 65534:65534 turnserver.conf
sudo chmod 600 turnserver.conf
sudo bash run-turn.sh
sudo docker ps --filter name=^/mahjong-turn$
```

启动脚本按主机架构校验归档、导入镜像并核对镜像 ID，使用主机网络、非特权用户、只读配置和临时可写目录。仅给专用配置文件使用 SELinux 私有标签。已有同名容器时不会替换。配置变更后需重新启动中转，若编辑器替换了文件，还需重建该容器以刷新文件挂载。按上文部署游戏并完成下面的检查。

### 容器反复重启，日志显示 exec /usr/bin/turnserver: operation not permitted

先用 `docker inspect -f '{{.State.Status}} {{.RestartCount}} {{.State.ExitCode}}' mahjong-turn` 区分运行与重启状态。4.19.2 镜像的程序文件声明了 `cap_net_bind_service=ep`，即使监听 3478，单独使用 `--cap-drop ALL` 也可能使 Linux 在执行程序时返回 [EPERM](https://man7.org/linux/man-pages/man7/capabilities.7.html)。新版启动命令只在移除全部能力后加回 `NET_BIND_SERVICE`，保留非 root 用户、只读根文件系统和禁止提权选项。

在日志出现上述错误时，可用原镜像做无网络、无挂载的版本检查。应打印 `4.19.2` 并正常退出。

```bash
img=$(docker inspect -f '{{.Image}}' mahjong-turn)
docker run --rm --pull=never --network none --read-only --user 65534:65534 \
  --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
  --entrypoint /usr/bin/turnserver "$img" --version
```

仅重启容器不会更新权限。确认当前目录的 `turnserver.conf` 和镜像是这台中转原来使用的文件，保留配置和密钥，换用修正后的 [run-turn.sh](../deploy/run-turn.sh)。仅对已确认因上述错误反复重启的专用中转容器执行以下操作。已有正常中转时不要执行。

```bash
docker update --restart=no mahjong-turn &&
docker stop mahjong-turn &&
docker rename mahjong-turn "mahjong-turn.failed-$(date +%Y%m%d-%H%M%S)" &&
bash run-turn.sh
sleep 5
docker inspect -f '{{.State.Status}} {{.RestartCount}} {{.State.ExitCode}}' mahjong-turn
ss -lnt 'sport = :3478'
ss -lnu 'sport = :3478'
```

确认状态持续为 `running`、重启次数不再增长、TCP 和 UDP 均在实际网卡地址监听，再继续升级游戏。无需重新生成共享密钥。

## 可选中转计量

v2.0.5 后台的「语音管理」可独立查看部署状态、策略、运营开关、语音参与人数和通话房间数。超级管理员确认关闭后会结束现有通话，禁止新加入。恢复后玩家需要手动加入。已签发的短期中转凭据可能在到期前仍可用。改动后台开关不会改写 `voice.env` 和中转密钥。

**默认无需修改 Coturn**。需要看同机中转的收发字节时，先[安装主机采集](host-monitor.md)，确认使用项目固定的 4.19.2 镜像。通过 `docker exec mahjong-turn /usr/bin/turnserver --version` 和 `docker exec mahjong-turn /usr/bin/turnserver --help 2>&1 | grep prometheus` 核对版本、参数及指标支持。确认 `ss -lnt 'sport = :9641'` 没有占用。

1. 选择无通话的维护窗口，备份原私有 `turnserver.conf`，保留地址、端口、密钥和权限。参照[模板](../deploy/turnserver.conf.example)，在配置中同时启用下列三行。Coturn 默认指标地址可能接受外部连接，必须限定回环，保持用户标签关闭。无需新增公网端口、反代或抓取服务。

   ```ini
   prometheus
   prometheus-address=127.0.0.1
   prometheus-port=9641
   ```

2. 按原部署方式重启专用中转，文件被替换时重建以刷新挂载。保留主机网络、UDP/TCP 3478、原中转端口范围和 `NET_BIND_SERVICE`。核对 `ss -lnt 'sport = :9641'` 仅显示 `127.0.0.1:9641`。若监听其他地址，立即停用指标并恢复原配置。再用 `curl -q --noproxy '*' -fsS --max-time 2 http://127.0.0.1:9641/metrics | grep -E '^turn_total_traffic_(rcvb|sentb) '` 确认计数。刚启动可能尚未产生会话数据。
3. 在 `monitor/monitor.env` 设 `MONITOR_COTURN=1`，重新执行游戏包的 `--install-monitor` 和 `--check-monitor`。游戏已挂载采集目录时无需重启游戏。在隔离环境完成一轮强制中转通话，等中转会话结束和下一次采样，核对双方收发计数变化。

按 [Coturn 4.19.2 计数定义](https://github.com/coturn/coturn/blob/4.19.2/src/apps/relay/prom_server.c#L243-L259)，只取实例客户端侧**已结束会话**的累计接收和发送字节。共享实例包括其他使用者，直连部分不计，中转计数不可用于推算实时带宽或个人用量。启用后暂缺计数或采集失败显示不可用，计数下降用新值并提示重置。未配置计量时显示「未接入」，均不影响通话。

单独停用计量时，先把 `MONITOR_COTURN` 改回 `0` 并重跑 `--install-monitor`。在无通话窗口从中转配置中一同注释三项，按原方式重启或重建中转，确认 9641 不再监听、原端口和双向语音正常。保留主机采集与游戏语音部署。

## 逐层验证与排障

在安装好项目依赖的开发机执行。也可将 `node` 换为 `docker exec mahjong node` 在游戏服务器执行，前提是容器能访问真实域名。Compose 内网巡检见 [Caddy 说明](deployment-caddy.md)。

```bash
node deploy/probe.mjs https://mj.example.com
node deploy/probe.mjs https://mj.example.com --voice
```

1. **游戏健康**。第一条检查 `/healthz`、首页和 `/ws` 大厅状态。语音关闭或中转不可用时也应通过。
2. **语音信令**。第二条额外检查大厅能力和 `/ws/voice`，用无效占位票据确认被拒，不入桌、不申请麦克风。语音关闭时应提示未启用并返回非零。检查代理是否允许两条路径升级、站点源和端口是否一致。
3. **双向通话**。使用不同网络的两个设备，在同一好友房分别主动加入并开麦。轮流说话，确认双方收音。只记录选中的连接类型和是否双向可达。`relay` 时两端选中的本地和远端候选应全部是 `relay`。跨过十分钟继续测试。匿名分配应被拒。认证失败先查时间、密钥和域名，无中转候选查入口端口，已分配但无声再查媒体端口、NAT 回流、静音与播放权限。
4. **故障隔离**。只在测试环境停掉专用中转。强制中转时确认语音中断且无直连候选，游戏、报牌和健康检查仍可用。恢复中转后重试。允许直连时分别在可直连和受限网络验证实际路径。

## 停用语音和回退

1. 将 `VOICE_ENABLED` 改为 `false`，在维护窗口按原方式重新部署游戏。刷新页面，确认游戏巡检通过、`--voice` 提示未启用且不再签发凭据。确认没有其他使用者后可在中转主机执行 `sudo docker stop mahjong-turn`。
2. 如需回退游戏，先空桌、[备份整个数据目录](deployment.md#备份和恢复)，保留原卷名、原账号配置、代理与旧包。在原私有目录执行 `bash mahjong-1.9.4-amd64.run`，或按 [Compose 回滚流程](deployment-caddy.md#维护与回滚)使用原目录。语音未引入牌局或账号数据库迁移，无需回写旧备份。
3. 刷新后再验健康接口、游客开房、账号登录、好友关系及历史战绩。恢复 2.0.0 也沿用同一卷。通话、麦克风和临时授权不会随牌局恢复，玩家需主动重新加入。
