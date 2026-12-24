# 使用 Caddy 在 CentOS Stream 部署川湘麻将

本文适用于没有现有反向代理的主机。已有 Nginx 和 HTTPS 时请使用[单容器部署流程](deployment.md)。

一台公网主机运行一个游戏进程。朋友在不同网络打开同一域名即可凭房号入座，全球匹配也只汇集该实例选择同一玩法的在线玩家。四川血战、湖南长沙、湖南红中各有自己的队列。四人匹配不会用电脑补位。单独运行的几台服务器各有自己的房间和队列。

## 一次性准备

1. 准备 CentOS Stream 9 或 10、Bash、tar、gzip、coreutils 和 findutils。以下示例把域名写作 `mj.example.com`，执行前全部换成你自己的真实域名。只传域名，不带协议、路径或端口。
2. 设置 A 记录指向服务器公网 IPv4。只有公网 IPv6 能直达同一主机时才添加 AAAA。让云安全组、主机防火墙及路由器允许 TCP 80、443 到达该主机。确认这两个端口没有被其他服务占用。3000 仅在容器网络内使用。首次部署建议让域名直连服务器。[Caddy 自动 HTTPS 的条件](https://caddyserver.com/docs/automatic-https)
3. 保证服务器和构建环境能访问 Docker Hub、锁文件中的 npm 软件源和证书颁发服务。按 [Docker 官方 CentOS 安装说明](https://docs.docker.com/engine/install/centos/) 安装 Docker Engine、Buildx、Compose 插件，启用 Docker 服务。已有环境可以直接核对版本。脚本不会卸载旧包、停止其他站点或改动防火墙。

在启用了 CentOS Extras 的新主机上，可使用以下命令。遇到导入密钥提示，先按上方官方文档核对指纹。

```bash
sudo dnf install dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
```

## 解压后执行一条命令

把可信发布包上传到服务器，例如保存为 `~/mahjong.tar.gz`。在独立的新目录解压，保留旧目录供回滚。

```bash
mkdir -p ~/mahjong/releases/v1
tar -xzf ~/mahjong.tar.gz -C ~/mahjong/releases/v1
cd ~/mahjong/releases/v1
sudo bash deploy/deploy.sh mj.example.com
```

最后一条命令会检查部署包和 Compose 配置，构建 Node 24 与 Caddy 2 镜像，校验代理配置，在游戏服务健康后启动网关。Caddy 自动申请和续签证书，并将同域名的 HTTP 请求和 WebSocket 升级转发至游戏服务。[Compose 启动顺序](https://docs.docker.com/compose/how-tos/startup-order/) 与 [Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) 说明了相应机制。

脚本等待首次证书签发，并从游戏容器经网关验证 HTTPS 首页、`/healthz` 和 `/ws` 的 WSS 大厅握手。此检查保留真实域名和证书校验，直接使用容器网络找到网关。它不验证公网 DNS 路由或跨网访问，仍要执行下一节。

## 可选的好友房通话

默认关闭，游客房间也可以启用。参照[语音部署指南](deployment-voice.md)创建 `/etc/mahjong/voice.env`，也可在命令中显式指定绝对路径，如 `sudo MAHJONG_VOICE_ENV=/opt/mahjong/voice.env bash deploy/deploy.sh mj.example.com`。修改后重新执行部署命令。只有游戏容器读取这些变量。Caddy 按原站点代理 `/ws` 和 `/ws/voice`，可选 Coturn 单独运行。

部署巡检只检查游戏。语音启用后，以下命令额外校验语音入口，保留域名和证书检查。随后从公网实测两人通话。回滚到 1.9.4 前，先按[停用语音和回退](deployment-voice.md#停用语音和回退)处理，再按下文使用旧目录。

```bash
game=$(sudo docker ps -q --filter label=com.docker.compose.project=sichuan-mahjong --filter label=com.docker.compose.service=game)
sudo docker exec "$game" node deploy/probe.mjs https://mj.example.com --gateway --voice
```

## 公网验收

在部署服务器以外的网络执行 `curl -fsS https://mj.example.com/healthz`，预期得到 `{"ok":true}`。持有项目和已安装依赖的电脑也能执行 `node deploy/probe.mjs https://mj.example.com`，它会进一步检查首页、证书及大厅通信。

| 操作 | 预期结果 |
| --- | --- |
| 电脑连宽带，手机关 Wi-Fi 用移动数据，再找两名朋友分别打开域名 | 四端 HTTPS 均无证书警告，浏览器网络面板的 `/ws` 升级成功，等待一分钟后仍能操作 |
| 一人开房，一人打开邀请链接，两人输入房号 | 分享地址是公网域名。四席齐后自动进入同一牌局，庄家 14 张，其余各 13 张 |
| 四川桌完成换三张、定缺和出牌后，一名玩家刷新原标签页 | 回到原座位，各端公开牌及轮次一致。新用户无法冒用原座 |
| 进入湖南长沙或湖南红中好友房 | 新入座玩家使用湖南主题，从庄家出牌开始，牌墙分别余 55 张和 59 张 |
| 回到大厅，三人选择全球匹配，其中一人取消，再让两名玩家加入 | 取消者留在大厅，四名在队玩家开新桌，桌上无电脑 |
| 所有玩家离桌后重启游戏容器，再次运行巡检 | 服务恢复，已散桌的房间不会重建，已完成的个人战绩仍可查 |

## 维护与回滚

从当前版本的解压目录运行以下命令。项目名固定为 `sichuan-mahjong`。同机、同名项目会更新已有部署。

```bash
sudo bash deploy/deploy.sh mj.example.com check
sudo bash deploy/deploy.sh mj.example.com status
sudo bash deploy/deploy.sh mj.example.com logs
```

- `check` 只验证包文件、域名格式和 Compose 解析。运行时 `status` 应看到游戏服务健康、网关运行。`logs` 输出各服务最后 100 行。
- **首次从 1.9.2 或更早版本升级、回滚到不支持存档的版本前请清桌并备份。** 1.9.3 起，在同一游戏卷重启可恢复正在打的牌局，匹配队列需要重新排队。保留旧版本目录、镜像、游戏卷 `sichuan-mahjong_game_data`（自定义时沿用原卷名）和两个 Caddy 命名卷。证书卷含私钥，请限制访问。
- 1.9.4 的好友关系、黑名单、申请和邀请开关使用原账号库。回退到 1.9.3 后旧服务忽略好友表，再次升级时保持相同的游戏卷即可读取。服务重启后需重新发送在线邀请。参见[好友数据升级和回退](deployment.md#好友数据升级和回退)，Compose 继续使用下方的回滚命令。
- 更新时将新包解压到另一目录，例如 `~/mahjong/releases/v2`，进入该目录，运行与首次部署相同的命令。镜像标签由部署输入文件的内容计算，不依赖解压路径。
- 如果新版本不可用，进入未改动的旧目录并使用旧镜像回滚。旧镜像已清理时，用旧目录的默认部署命令重新构建。回滚后再次进行公网验收。

```bash
cd ~/mahjong/releases/v1
sudo bash deploy/deploy.sh mj.example.com rollback
```

## 故障定位

- **证书仍未签发**　检查 A、AAAA 是否都可达，以及 80 和 443 是否被其他服务占用。查看网关日志。脚本巡检超时会保留容器，修正 DNS 后可重新用外部巡检验证，避免频繁重建。
- **能看到页面，无法入桌**　检查浏览器 `/ws` 的状态码。若前面额外接入了代理，确保允许 WebSocket，并保留浏览器访问时的 Host 和 Origin。不要让静态缓存接管 `/ws`。
- **经常找不到房间**　核对所有人是否在同一个域名、同一实例。不要水平扩容游戏服务。内网地址和本机回环地址只能用于各自可达的网络。
- **镜像构建失败**　检查 Docker 拉取权限、软件源连接、磁盘和时间同步。部署包应包含 `.dockerignore`、`Dockerfile`、`package.json`、`package-lock.json`、`deploy/`、`server/` 和 `public/`，脚本使用 LF 换行。
