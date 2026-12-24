#!/usr/bin/env bash
# Usage: bash deploy/deploy.sh mj.example.com [up|check|status|logs|rollback]
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
export LC_ALL=C

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

[[ $# -eq 1 || $# -eq 2 ]] || fail '用法：bash deploy/deploy.sh 域名 [up|check|status|logs|rollback]'
export GAME_DOMAIN="$1"
action="${2:-up}"
case "$action" in
  up|check|status|logs|rollback) ;;
  *) fail '命令仅支持 up、check、status、logs 或 rollback' ;;
esac

# A single DNS hostname only. Do not let Caddyfile or shell syntax through.
hostname_pattern='^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$'
[[ ${#GAME_DOMAIN} -le 253 && "$GAME_DOMAIN" =~ $hostname_pattern ]] ||
  fail '请提供单个公网域名，例如 mj.example.com，不要带协议、路径或端口。'

for item in Dockerfile .dockerignore package.json package-lock.json server/index.js public/index.html \
    deploy/compose.yaml deploy/Caddyfile deploy/probe.mjs; do
  [[ -f "$item" ]] || fail "部署包缺少 $item"
done

command -v docker >/dev/null || fail '请按 docs/deployment.md 安装 Docker Engine 和 Compose 插件。'
docker compose version >/dev/null || fail '请安装 Docker Compose 插件。'
# Match the original image tags on rollback, regardless of the extraction directory.
GAME_RELEASE=$(
  { sha256sum Dockerfile .dockerignore package.json package-lock.json deploy/{compose.yaml,Caddyfile,probe.mjs}
    find server public -type f -print0 | sort -z | xargs -0 sha256sum
  } | sha256sum | cut -c1-20
)
export GAME_RELEASE
env_file=${MAHJONG_ACCOUNT_ENV:-/etc/mahjong/account.env}
# Pass only the game settings. Never source secrets as shell commands, interpolate
# a password through Compose or inject mail settings into the gateway.
unset GAME_ORIGIN SMTP_ENABLED SMTP_HOST SMTP_CONNECT_IP SMTP_PORT SMTP_USER SMTP_FROM SMTP_PASSWORD SMTP_SSL
if [[ -n ${MAHJONG_ACCOUNT_ENV:-} || -e $env_file ]]; then
  [[ $env_file == /* && -f $env_file && -r $env_file ]] ||
    fail '请为 MAHJONG_ACCOUNT_ENV 指定服务器上可读的绝对文件路径'
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    case "$line" in
      ''|'#'*|SMTP_TO=*|MAHJONG_DATA_DIR=*) continue ;;
      GAME_ORIGIN=*|SMTP_ENABLED=*|SMTP_HOST=*|SMTP_CONNECT_IP=*|SMTP_PORT=*|SMTP_USER=*|SMTP_FROM=*|SMTP_PASSWORD=*|SMTP_SSL=*)
        export "$line" ;;
      *) fail '账号配置文件有未知项目，请按 deploy/account.env.example 填写' ;;
    esac
  done < "$env_file"
fi
unset VOICE_ENABLED VOICE_ORIGIN VOICE_POLICY VOICE_STUN_URLS VOICE_TURN_URLS VOICE_TURN_SECRET
voice_file=${MAHJONG_VOICE_ENV:-/etc/mahjong/voice.env}
if [[ -n ${MAHJONG_VOICE_ENV:-} || -e $voice_file || -L $voice_file ]]; then
  [[ $voice_file == /* && -f $voice_file && -r $voice_file ]] ||
    fail '请为 MAHJONG_VOICE_ENV 指定服务器上可读的绝对文件路径'
  seen=' '
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    case "$line" in
      ''|'#'*) continue ;;
      VOICE_ENABLED=true|VOICE_ENABLED=false|VOICE_POLICY=auto|VOICE_POLICY=relay|VOICE_ORIGIN=*|VOICE_STUN_URLS=*|VOICE_TURN_URLS=*|VOICE_TURN_SECRET=*) ;;
      *) fail '语音配置文件格式错误，请按 deploy/voice.env.example 填写' ;;
    esac
    key=${line%%=*}
    [[ $seen != *" $key "* ]] || fail '语音配置文件含重复项目'
    seen+="$key "
    export "$line"
  done < "$voice_file"
fi
compose() {
  docker compose --project-name sichuan-mahjong --env-file /dev/null -f deploy/compose.yaml "$@"
}
compose config --quiet
printf '域名 %s，版本 %s\n' "$GAME_DOMAIN" "$GAME_RELEASE"
case "$action" in
  check) echo '部署文件和 Compose 配置有效。'; exit 0 ;;
  status) compose ps; exit 0 ;;
  logs) compose logs --tail=100; exit 0 ;;
esac

docker info >/dev/null || fail '无法连接 Docker 服务，请检查启动状态和权限。'
if [[ "$action" == up ]]; then
  compose build --pull
else
  for service in game gateway; do
    docker image inspect "sichuan-mahjong-$service:$GAME_RELEASE" >/dev/null ||
      fail '旧镜像已被清理，请在旧版本目录用 up 重新构建。'
  done
fi

compose run --rm --no-deps --pull never gateway caddy validate --config /etc/caddy/Caddyfile
if ! compose up -d --no-build --pull never --wait --wait-timeout 90; then
  compose ps --all >&2
  fail '容器启动失败，请用 logs 检查日志，必要时按文档回滚。'
fi

echo '正在检查证书、HTTPS 和 WSS，首次签发可能需要几分钟。'
for attempt in {1..24}; do
  if compose exec -T game node deploy/probe.mjs "https://$GAME_DOMAIN" --gateway; then
    echo "容器内经网关验证通过。请从外部网络打开 https://$GAME_DOMAIN/ 做四端验收。"
    exit 0
  fi
  sleep 5
done
fail '网关巡检超时，容器保留运行。请检查 DNS、80/443 和证书日志，再按文档验收。'
