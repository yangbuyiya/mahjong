# 川湘麻将 v2.0.6 升级与回退

适用于已部署 v2.0.5 的单机站点。先在隔离环境演练，同版本替换也要备份。玩家端需要 HTTPS 和同源根路径，保留原域名、证书、WebSocket 转发、数据目录或命名卷、账号和语音配置。现有采集器和 Coturn 可继续使用。

## 准备

1. 在 Windows 项目根目录运行 `.\deploy\pack.cmd`，缓存齐全时可加 `--offline`。默认生成 `release/mahjong-2.0.6-amd64.run` 和同名的 `.sha256`。按主机架构选包，以下以 amd64 为例。
2. 把两个文件传到原部署目录，保留已验证的 v2.0.5 安装器。若现场使用 Bash 4.2 兼容包，回退命令按[原升级说明](deployment-2.0.5.md)替换旧文件名。替换同名包之前，先把当前包和校验文件另存。
3. 代理应将 `/`、`/sw.js`、`/manifest.webmanifest`、`/release.json` 和带重试参数的文件交给源站重新验证，勿将接口或缺失文件改写成首页。确认 `/admin/` 仍使用独立登录。

```bash
cd /root/work/myproject/majinag &&
sha256sum -c mahjong-2.0.6-amd64.run.sha256 &&
bash mahjong-2.0.6-amd64.run --check &&
bash mahjong-2.0.5-amd64.run --check
```

## 更新

在后台「全服维护」开始准备，等本局结束、清桌并完成备份校验。确认已进入正式维护，无其他写入，保存独立备份并记录原挂载。校验失败时停止替换。

```bash
bash mahjong-2.0.6-amd64.run &&
curl -fsS http://127.0.0.1:13000/healthz &&
curl -fsS http://127.0.0.1:13000/release.json | cut -c 1-160
docker inspect -f '{{.Config.Image}} {{range .Mounts}}{{.Source}} -> {{.Destination}} rw={{.RW}} {{end}}' mahjong
```

核对镜像、原 `/data` 挂载、后台维护周期、账号与战绩、语音及入口开关。公网 HTTPS 的发布索引也应返回 `2.0.6`，同版本修复包若改变玩家文件，`revision` 应改变。检查工作线程和图标响应后，在后台手动恢复开放。

用普通网页和[桌面入口](getting-started.md#添加到桌面)分别检查大厅角落版本、邀请、登录、接管和断线恢复。保留一个旧窗口，验证空闲后自动切换。首次从 v2.0.5 升级的页面没有更新检测能力，需要正常重新进入一次。

## 回退与再次升级

先隔离玩家流量，重复维护、清桌和独立备份步骤。保留当前库和配置，在原目录执行以下命令。

```bash
bash mahjong-2.0.5-amd64.run --check &&
bash mahjong-2.0.5-amd64.run &&
curl -fsS http://127.0.0.1:13000/healthz
```

核对挂载、后台、维护和数据后再开放。旧服务的 `/release.json` 应返回 404，健康检查和旧首页正常。已安装玩家在空闲大厅连续确认旧站后会自动注销本应用的工作线程并返回旧版，保留登录和偏好。无需清缓存或重装。旧版的活跃座位仍使用原登录接手机制。再次升级时重复上面的检查。数据不符时停止开放，按[隔离恢复](restore-2.0.3.md)核对备份。
