# 川湘麻将 v2.0.5 升级

在 Windows 项目根目录执行 `.\deploy\pack.cmd`，把 `release\mahjong-2.0.5-amd64.run` 上传到 `/root/work/myproject/majinag`。保留旧包、原数据挂载、`account.env`、`voice.env` 和 `turnserver.conf`。

**CentOS 7**　首版安装器在 Bash 4.2 上可能误报「主机采集组件校验失败」。已在本机打包模板中修复。若服务器上已经生成并校验了 `mahjong-2.0.5-amd64-bash42.run`，本次所有命令都用这个文件名。以后重新打包仍使用常规文件名。

**先校验**　这一步不会替换容器。校验失败时不要继续安装。

```bash
cd /root/work/myproject/majinag &&
bash mahjong-2.0.5-amd64.run --check
```

**可选的整机监控**　默认业务网卡为 `eth0`。如有不同，按[主机采集说明](host-monitor.md)调整 `monitor/monitor.env`。两条命令只管理采集组件。跳过这步仍能查看麻将进程、连接及异常。

```bash
bash mahjong-2.0.5-amd64.run --install-monitor &&
bash mahjong-2.0.5-amd64.run --check-monitor
```

**进入维护**　在 v2.0.4 的「全服维护」开始准备，清桌后确认备份。等本次备份校验通过、进入正式维护，保留独立备份。确认没有其他任务在写入。

**正式更新游戏**　在同一目录执行。沿用原来的 `data/` 或命名卷，不需要再次迁移。

```bash
bash mahjong-2.0.5-amd64.run &&
curl -fsS http://127.0.0.1:13000/healthz &&
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{.Source}} -> {{.Destination}} rw={{.RW}} {{end}}' mahjong
```

确认 `/data` 仍指向原数据。安装采集时应另有只读的 `/run/mahjong-monitor`。重新登录 `/admin/` 核对维护周期、备份、系统监控、语音策略与系统设置，再手动恢复开放。新房初始为 4 局、20 秒，匹配和练习开放。语音沿用原部署。

无需重建现有中转服务。如需查看中转字节，再按[可选中转计量](deployment-voice.md#可选中转计量)单独配置。未接入不影响通话。

## 回退

先在反向代理隔离玩家，保留当前库、配置和备份。待写入完成、停服备份后，在原目录执行 `bash mahjong-2.0.4-amd64.run --check && bash mahjong-2.0.4-amd64.run`。v2.0.4 保留四期维护状态，但不识别新入口限制和语音开关。若需要保持停话，回退前也要在部署配置中关闭语音。再次升级后核对修订、审计、维护和备份，确认限制有效再开放。需恢复时请先做[隔离恢复](restore-2.0.3.md)。
