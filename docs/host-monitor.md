# 主机采集（可选）

游戏进程的 CPU、常驻内存、运行时长、版本、两路连接与近一小时异常随 v2.0.5 提供。要看整台 Linux 主机的 CPU、内存、负载、根分区、业务网卡与运行时长，再安装包内的 `mahjong-monitor`。无需额外开放端口，无需单独部署 Prometheus、Grafana 或数据库。

## 安装

在运行游戏的 Linux 宿主机使用 root。需要 systemd、Bash、awk、coreutils、grep、cmp、flock、getent、用户与组管理命令和 `/sbin/nologin`。仅[采集中转计量](deployment-voice.md#可选中转计量)需 curl。CentOS 7 如有缺项，从可信软件源按需补装 `systemd bash gawk coreutils grep diffutils util-linux glibc-common shadow-utils`。安装器不会联网安装软件。

```bash
cd /root/work/myproject/majinag
bash mahjong-2.0.5-amd64.run --check
ip -o -4 addr show scope global
bash mahjong-2.0.5-amd64.run --install-monitor
bash mahjong-2.0.5-amd64.run --check-monitor
```

第一次安装会创建 `monitor/monitor.env`，目录归 root，权限 0700，配置 0600。默认按本机业务网卡 `eth0` 采集，中转计量关闭。

```ini
MONITOR_INTERFACE=eth0
MONITOR_COTURN=0
```

若网卡不同，改为对应名称，或将等号后留空暂不统计网络。不要填写 IP、网桥或多张网卡。仅支持这两项，第二项取 0 或 1。修改后在**原目录**重跑 `--install-monitor` 和 `--check-monitor`，原文件会保留。配置经校验后传给服务，采集用户无需读取 root 目录。安装、检查或升级采集都不会重建游戏与中转。

**第一次接入还需重建游戏容器**。按[游戏升级步骤](deployment-2.0.5.md)完成清桌、维护与备份确认，再执行 `bash mahjong-2.0.5-amd64.run`。已有数据目录或命名卷保持不变。以后直接更新游戏，安装器会按本机标记沿用只读挂载。采集程序有更新时，单独执行新包的 `--install-monitor`。

手工 Docker 启动时可加 `--mount type=bind,src=/var/lib/mahjong-monitor,dst=/run/mahjong-monitor,readonly`。Compose 使用[示例里的可选挂载](../deploy/compose.yaml)。均应先完成检查，并挂载整个目录，便于后续原子替换快照。只给游戏只读采集目录，不能提供 Docker 套接字、主机根目录或完整宿主机进程目录。

## 核验

- `systemctl status mahjong-monitor.timer` 查看定时器。`systemctl status mahjong-monitor.service` 在成功采样后可处于未运行状态。若安装失败，检查依赖、原目录、专用用户、已有同名文件和 `journalctl -u mahjong-monitor.service -n 20`。遇到归属或摘要异常先人工核对，不强行覆盖。
- `docker inspect -f '{{range .Mounts}}{{println .Destination .RW}}{{end}}' mahjong` 中 `/run/mahjong-monitor` 应为 `false`。进入后台「系统监控」，等待两次采样。宿主机每约 10 秒写一次快照，超过 30 秒标过期。整机 CPU 按所有核合计为 100%，进程 CPU 按单核为 100%。整机磁盘指根分区，数据卷空间另见数据库管理。
- 对照 `/proc/meminfo`、`uptime`、`df -Pk /` 与 `ip -s link show eth0`。旧内核缺少 `MemAvailable` 时，可用内存显示缺失。重启、间隔过长或计数回落时等下一次差分。中转指标未开启、暂时失败或超时均不改变游戏健康判定。
- 采集器使用无登录的独立用户，服务程序由 root 持有，定时任务限制执行时间。数据目录只保留数值差分基线和汇总 `snapshot.json`，更新时同目录替换。主机采集与中转汇总不随业务 SQLite 备份。

## 停用和卸载

在原安装目录执行 `bash mahjong-2.0.5-amd64.run --disable-monitor`。定时器会停止，原快照过期后不再显示当前值。需要恢复时重跑安装命令即可。若只停用中转计量，按[计量说明](deployment-voice.md#可选中转计量)修改即可。

彻底卸载时，先停用。按原维护流程重新部署游戏解除挂载，手工 Docker 或 Compose 也要删掉可选挂载。再执行 `bash mahjong-2.0.5-amd64.run --remove-monitor`。卸载会检查 Docker 容器，停用中的容器也需解除挂载。遇到其他文件或仍有挂载时保留组件。卸载后保留 `monitor/monitor.env` 和业务文件。

## 开发机验证

在项目根目录执行 `bash scripts/test-monitor.sh`、`bash scripts/test-turn.sh` 和 `bash scripts/test-offline.sh release/mahjong-2.0.5-amd64.run`。前者在临时目录使用固定样本与模拟服务，后两者核对离线包和模拟容器参数。真实 CentOS、Docker 与跨网通话还需单独验收。
