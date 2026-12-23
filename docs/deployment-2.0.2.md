# 川湘麻将 v2.0.1 升级到 v2.0.2

1. Windows 项目根目录运行 `.\deploy\pack.cmd`。只上传 `release\mahjong-2.0.2-amd64.run` 到服务器 `/root/work/myproject/majinag/`。
2. 保留原 `data/`、`account.env`、`voice.env`、`turnserver.conf` 和 v2.0.1 安装包。暂停新开局，等玩家离桌，按[备份步骤](deployment.md#备份和恢复)备份并检查数据库。无需重装 Coturn 或再次迁移。
3. 在服务器执行以下命令。校验失败时停止升级。

```bash
cd /root/work/myproject/majinag &&
bash mahjong-2.0.2-amd64.run --check &&
bash mahjong-2.0.2-amd64.run &&
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Source}} -> {{.Destination}}{{end}}{{end}}' mahjong &&
curl -fsS http://127.0.0.1:13000/healthz
```

确认镜像是 `mahjong:2.0.2`，健康检查返回 `{"ok":true}`，挂载仍是 `bind /root/work/myproject/majinag/data -> /data`。原来使用命名卷的服务器应继续使用原卷。挂载不符时先暂停访问并核查。

用原管理员账号重新登录[管理后台](https://mj.yby6.com/admin/)，无需再次取码。核对管理员、玩家、房间和战绩。若提示补录，等进度完成再查旧战绩和导出。详见[使用说明](admin-ui.md)。

## 回退

**v2.0.1 不执行封禁。** 先暂停玩家与后台的外部访问，清桌并另存当前数据库。将旧包放回原目录，执行 `bash mahjong-2.0.1-amd64.run`，复查挂载和健康状态。回退期间保持访问隔离。再次升级后核对封禁、授权和补录结果，确认无误再开放。
