# 川湘麻将部署 · 已有 Docker 和 Nginx

游戏前后端在同一个镜像里。以下以 **Linux x86_64 服务器、宿主机 Nginx、麻将专用子域名** 为例。继续使用原有域名、证书和 443 端口。无需 Compose，服务器无需安装 Node.js。三种玩法共用一个容器。

## 方案一 · 离线部署，只上传一个文件

服务器执行 `uname -m`。如果是 `x86_64`，在 Windows 项目根目录执行 `.\deploy\pack.cmd`，将 `release/mahjong-1.3.0-amd64.run` 以二进制方式上传。已有该包可直接上传。若为 `aarch64`，执行 `.\deploy\pack.cmd --arch arm64`，上传和执行时把文件名中的 `amd64` 改成 `arm64`。

在服务器的上传目录中，用有 Docker 权限的账号运行以下命令。

```bash
bash mahjong-1.3.0-amd64.run
curl -fsS http://127.0.0.1:13000/healthz
```

安装包会检查架构和镜像完整性，执行 `docker load` 并用内嵌的 `run.sh --local` 启动。看到 `{"ok":true}` 后跳到[接入已有 Nginx](#接入已有-nginx)。无需额外上传 `run.sh` 或登录仓库。开发机要求、离线缓存、更新与回退详见[部署目录说明](../deploy/README.md)。

## 方案二 · 从阿里云发布

### 1. 本机推送到阿里云

在阿里云 ACR 确认有 `yby6/mahjong` 仓库，建议用私有仓库。以下默认沿用杭州仓库域名。以控制台的「访问凭证」和「仓库基本信息」为准。若控制台给出 `crpi-...` 新域名，须在本机和服务器使用相同域名。参见[阿里云推送和拉取镜像](https://help.aliyun.com/zh/acr/user-guide/use-a-container-registry-personal-edition-instance-to-push-and-pull-images)。

这台 Windows 开发机已备好 1.3.0 镜像和 crane 工具。在项目根目录的 PowerShell 执行以下命令。按提示在本机输入 ACR 登录名和镜像仓库访问密码，或使用 `deploy/.local-config`。不要把凭证写进脚本或发到聊天里。

```powershell
.\deploy\push.cmd --archive
```

此命令校验并推送现有 `release/mahjong-amd64.tar.gz`。换电脑时需自行准备镜像、校验文件及 [crane](https://github.com/google/go-containerregistry/tree/main/cmd/crane) 或走下方 Docker 构建流程。镜像要先推送成功，服务器才能拉取。

### 2. 服务器拉取并运行

首次只需将 [run.sh](../deploy/run.sh) 复制到服务器。进入脚本所在目录，使用同一个有 Docker 权限的账号执行。私有仓库首次需要登录，登录名和密码都按 ACR 控制台提示输入。

```bash
docker login registry.cn-hangzhou.aliyuncs.com
bash run.sh
curl -fsS http://127.0.0.1:13000/healthz
```

脚本会拉取 `registry.cn-hangzhou.aliyuncs.com/yby6/mahjong:1.3.0`，以 `mahjong` 为容器名启动，映射 `127.0.0.1:13000:3000`，验证首页和 WebSocket 握手。健康接口返回 `{"ok":true}`。无需在云安全组开放 13000。若同名容器由其他命令创建，脚本会退出并保留原容器。

## 接入已有 Nginx

在麻将专用域名的 HTTPS `server` 块里替换原 `location /`，保留自己的 `server_name` 和证书。让网页、`/healthz`、`/ws` 都走这个域名的根路径，不能把应用挂在 `/mahjong/` 子路径。保留请求的 Host 和[WebSocket 升级头](https://nginx.org/en/docs/http/websocket.html)。

```nginx
location / {
    proxy_pass http://127.0.0.1:13000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 300s;
}
```

```bash
sudo nginx -t && sudo nginx -s reload
```

用手机移动数据打开 `https://你的域名/healthz`，再打开域名首页创建房间。用其他网络打开邀请链接，验证四人能进同一桌。页面正常但一直断线时检查 `/ws` 是否返回 101。完整跨网检查见[验收表](deployment-caddy.md#公网验收)。

## 备用操作

- **只有镜像归档时**　将镜像与 `run.sh` 上传后，[导入镜像](https://docs.docker.com/reference/cli/docker/image/load/)并运行 `docker load -i mahjong-amd64.tar.gz && bash run.sh --local 1.3.0`，随后接入 Nginx。按架构和实际版本号调整命令。源码包 `mahjong.tar.gz` 不能作为镜像导入。
- **更换仓库**　用 `ALIYUN_REGISTRY`、`NAMESPACE`、`IMAGE_NAME` 环境变量覆盖默认值。例：本机 PowerShell 设置 `$env:ALIYUN_REGISTRY='你的ACR域名'`，服务器 Bash 设置 `export ALIYUN_REGISTRY='你的ACR域名'` 并执行 `docker login "$ALIYUN_REGISTRY"`。ARM 版发布前在 PowerShell 设置 `$env:DOCKER_PLATFORM='linux/arm64'`。
- **下次发布新代码**　在有 Docker Buildx 的开发机，先登录或按 [配置样例](../deploy/.local-config.example) 填写仅自己可读的 `deploy/.local-config`。执行 `bash deploy/push.sh 1.3.1`，Windows 也可执行 `.\deploy\push.cmd 1.3.1`。新代码须重新构建，勿加 `--archive`。服务器执行 `bash run.sh 1.3.1`。可先传 `--dry-run` 预览目标。更换到旧版本时使用相应旧标签。房间、排队和积分存于内存，重启会清空，请等空桌再更新。
- **Nginx 也在容器里**　普通桥接网络下，Nginx 容器的 127.0.0.1 指向它自身。将两个容器接入同一个用户自定义 Docker 网络，代理改成 `http://mahjong:3000`。每次替换游戏容器后重新接入该网络并重载 Nginx。
- **新服务器没有反向代理**　可按[另一套 Caddy 部署说明](deployment-caddy.md)操作。已有 Nginx 占用 80/443 时不要运行 `deploy/deploy.sh`。
