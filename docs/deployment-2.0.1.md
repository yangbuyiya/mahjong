# 川湘麻将 v2.0.0 升级到 v2.0.1

## 1. 打包和上传

在 Windows 项目根目录运行 `.\deploy\pack.cmd`。首次打包需要联网安装后台构建依赖。只上传 `release\mahjong-2.0.1-amd64.run` 到服务器 `/root/work/myproject/majinag/`。

保留原来的 `account.env`、`voice.env`、`turnserver.conf`、数据和兼容的旧包。无需重装 Coturn，无需再执行迁移脚本。

## 2. 升级

等所有玩家离桌，暂停新开局。在原部署目录按[备份步骤](deployment.md#备份和恢复)保存当前数据库，确认备份成功后执行。

```bash
cd /root/work/myproject/majinag
bash mahjong-2.0.1-amd64.run --check
bash mahjong-2.0.1-amd64.run
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Source}} -> {{.Destination}}{{end}}{{end}}' mahjong
curl -fsS http://127.0.0.1:13000/healthz
```

确认镜像为 `mahjong:2.0.1`，健康检查返回 `{"ok":true}`。已经迁移的服务器应显示 `bind /root/work/myproject/majinag/data -> /data`。未迁移的继续使用原命名卷 `mahjong-data`。挂载与升级前不一致时先停止写入并核查。用原账号检查好友、战绩和语音。

## 3. 首次开通后台

确认游戏账号服务已启用、自己已有游戏账号。在服务器执行一次取码命令。

```bash
docker exec -it mahjong node server/admin/setup-code.js
```

打开 [管理后台](https://mj.yby6.com/admin/)，输入临时码和自己的游戏邮箱、密码。核对编号与昵称，确认成为首位超级管理员，再登录后台。临时码 10 分钟内有效，仅自己使用。确认后入口关闭，以后升级不用再取码。

用电脑登录后台时，手机应能继续打牌和通话。重启后重新登录后台，核对管理员、日志和结算数。详见[角色与授权](admin-access.md)和[统计口径](admin-metrics.md)。

## 需要回退时

暂停后台访问，清桌并另存当前数据库和授权名单。在原目录按实际挂载选择一个兼容的 v2.0.0 安装包。

| 当前挂载 | 回退命令 |
| --- | --- |
| 主机 `data/` | `bash mahjong-2.0.0-amd64-data.run` |
| 原命名卷 `mahjong-data` | `bash mahjong-2.0.0-amd64.run` |

不加 `--migrate-data`。复查挂载和健康状态。旧版保留后台表，回退期间停止采集。再次升级时使用同一份数据库，复核授权、操作日志和统计起点。恢复旧备份会使授权和游戏记录一起回到备份时的状态。
