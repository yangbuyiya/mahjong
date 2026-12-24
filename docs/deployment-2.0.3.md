# 川湘麻将 v2.0.2 升级到 v2.0.3

## 1. 打包和备份

1. 在 Windows 项目根目录运行 `.\deploy\pack.cmd`。已有完整缓存时可用 `.\deploy\pack.cmd 2.0.3 --offline`。以下以 Linux x86_64 为例，只上传 `release\mahjong-2.0.3-amd64.run` 到原部署目录 `/root/work/myproject/majinag/`。
2. 保留 v2.0.2 安装包、原数据、`account.env`、`voice.env` 和独立中转配置。沿用原来指定的配置路径。无需重装 Coturn、增加端口或执行 `--migrate-data`。
3. 在服务器校验安装包并记下当前镜像和挂载。校验失败或挂载不符时停止升级。

```bash
cd /root/work/myproject/majinag &&
bash mahjong-2.0.3-amd64.run --check &&
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}} {{.Source}} -> {{.Destination}}{{end}}{{end}}' mahjong
```

原来使用主机目录的，保留安装包旁的 `data/`，不要设置 `MAHJONG_DATA_VOLUME`。原来使用命名卷的，继续使用原卷，不要在安装包旁另建 `data/`。同一份数据只运行一个实例。

通知玩家离桌，暂停新访问和后台写入。按[停服备份步骤](deployment.md#备份和恢复)另存数据库目录，核对归档成功。备份脚本会重新启动原容器，升级检查完成前继续限制外部访问。

## 2. 安装和核对

```bash
cd /root/work/myproject/majinag &&
bash mahjong-2.0.3-amd64.run &&
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}} {{.Source}} -> {{.Destination}}{{end}}{{end}}' mahjong &&
curl -fsS http://127.0.0.1:13000/healthz
```

确认镜像为 `mahjong:2.0.3`，挂载与升级前相同，健康检查返回 `{"ok":true}`。异常时保持访问隔离，核对容器和挂载。不要用空目录替换原数据。

- 用原管理员账号重新登录 `/admin/`，**无需重新取码或授权**。核对管理员、封禁、好友、战绩和操作日志。仅超级管理员可见新增入口。游客模式或未初始化时不运行后台维护任务。
- 在[数据库管理](admin-database.md)执行完整性检查，再手动备份。等任务完成，核对校验与文件状态。在线副本位于原挂载的 `account/backups/`。**自动备份首次升级默认关闭**。确认空间充足后，可启用北京时间每日 04:00、保留 7 天的计划，或调整时间和保留期。另做异地加密备份。
- 在[邮件管理](admin-mail.md)核对脱敏配置、采集起点和普通巡检。自动选址时再做无缓存巡检。两者均不发信。仅在获授权的测试环境向本人或单个指定邮箱发测试邮件，取得反馈后登记实收。备份失败提醒只发给当前有效超级管理员的注册邮箱。

详见[后台操作](admin-ui.md)、[隔离恢复](restore-2.0.3.md)、[并发演练](admin-load-check.md)和[验收记录](verification.md)。本机验证不包含目标服务器部署、实体手机或真实邮箱实收。

## 3. 受控回退和再次升级

1. 暂停外部访问并清桌。记下当前计划，取消勾选「启用自动备份」并保存，确认已停用。等检查、备份、清理和邮件任务结束，核对结果未知的记录，避免重复发信。另存当前[停服目录包](deployment.md#备份和恢复)、托管的 `backups/` 和配置。保留原挂载。
2. 在同一目录执行以下命令。回退只替换应用版本，不用升级前的数据库覆盖当前数据。

```bash
cd /root/work/myproject/majinag &&
bash mahjong-2.0.2-amd64.run --check &&
bash mahjong-2.0.2-amd64.run &&
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}} {{.Source}} -> {{.Destination}}{{end}}{{end}}' mahjong &&
curl -fsS http://127.0.0.1:13000/healthz
```

3. 确认镜像为 `mahjong:2.0.2`，挂载、授权、封禁与战绩无误。旧版不执行三期维护任务、不发备份提醒，也不采集邮件统计。回退期间按需手工停服备份。
4. 再次升级前重复备份和校验。沿用同一挂载，等待启动核对结束，检查备份文件、历史任务、授权和邮件统计缺口。回退期的空缺不能按零次发送计算。确认原计划仍停用后，按需重新开启。
