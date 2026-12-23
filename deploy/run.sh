#!/usr/bin/env bash
# bash run.sh [TAG] [--local] [--dry-run]
set -euo pipefail

local_image=0 dry=0 tag=
for arg in "$@"; do
  case "$arg" in
    --local) local_image=1 ;;
    --dry-run) dry=1 ;;
    *)
      if [[ -n $tag || ! $arg =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]]; then
        echo '用法：bash run.sh [TAG] [--local] [--dry-run]' >&2
        exit 2
      fi
      tag=$arg ;;
  esac
done
tag=${tag:-${IMAGE_TAG:-1.9.4}}
image=${IMAGE_NAME:-mahjong}:$tag
if (( !local_image )); then
  image=${ALIYUN_REGISTRY:-registry.cn-hangzhou.aliyuncs.com}/${NAMESPACE:-yby6}/$image
fi
[[ $image =~ ^[a-zA-Z0-9][a-zA-Z0-9_./:-]*$ ]] || { echo '镜像地址无效' >&2; exit 2; }

echo "镜像 $image，容器 mahjong，端口 127.0.0.1:13000 -> 3000"
volume=${MAHJONG_DATA_VOLUME:-mahjong-data}
[[ $volume =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]] || { echo '数据卷名称无效' >&2; exit 2; }
echo "持久卷 $volume -> /data"
env_file=${MAHJONG_ACCOUNT_ENV:-${MAHJONG_DEFAULT_ACCOUNT_ENV:-/etc/mahjong/account.env}}
# Bash before 4.4 treats an empty array as unset under set -u. Every container needs this mount.
create_options=(--mount "type=volume,src=$volume,dst=/data")
if [[ -n ${MAHJONG_ACCOUNT_ENV:-} || -e $env_file || -L $env_file ]]; then
  [[ $env_file == /* && -f $env_file && -r $env_file ]] || {
    echo '请为 MAHJONG_ACCOUNT_ENV 指定服务器上可读的绝对文件路径' >&2; exit 2;
  }
  # Reject unrelated process settings and malformed lines without echoing them.
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    case "$line" in
      ''|'#'*|GAME_ORIGIN=*|MAHJONG_DATA_DIR=*|SMTP_ENABLED=*|SMTP_HOST=*|SMTP_CONNECT_IP=*|SMTP_PORT=*|SMTP_USER=*|SMTP_FROM=*|SMTP_PASSWORD=*|SMTP_SSL=*|SMTP_TO=*) ;;
      *) echo '账号配置文件有未知项目，请按 deploy/account.env.example 填写' >&2; exit 2 ;;
    esac
  done < "$env_file"
  create_options+=(--env-file "$env_file")
  if [[ -n ${MAHJONG_ACCOUNT_ENV:-} ]]; then
    echo '使用 MAHJONG_ACCOUNT_ENV 指定的账号配置文件。'
  elif [[ -n ${MAHJONG_DEFAULT_ACCOUNT_ENV:-} ]]; then
    echo '使用安装包同目录的 account.env。'
  else
    echo '使用 /etc/mahjong/account.env。'
  fi
else
  echo '未指定账号配置文件，使用游客模式。'
fi
if (( dry )); then
  if (( local_image )); then echo '仅检查本地镜像'; else echo "docker pull $image"; fi
  echo '预览结束，未执行 Docker 操作。'
  exit 0
fi

# 通过标签确认归属，后续操作只用检查过的容器 ID。
info=$(docker container ls -a --no-trunc --filter 'name=^/mahjong$' \
  --format '{{.ID}} {{.State}} {{.Label "com.yby6.mahjong.owner"}}')
read -r old state owner <<< "$info"
if [[ -n $old && $owner != run.sh ]]; then
  echo '已有非本脚本管理的 mahjong 容器，已退出，未改动该容器。' >&2
  exit 1
fi
if (( !local_image )); then docker pull "$image"; fi
new=$(docker create --pull=never --name mahjong.next --label com.yby6.mahjong.owner=run.sh \
  "${create_options[@]}" \
  -e NODE_ENV=production -e MAHJONG_DATA_DIR=/data/account \
  --restart unless-stopped -p 127.0.0.1:13000:3000 "$image")

renamed=0
rollback() {
  echo '启动失败，正在恢复部署前状态。' >&2
  docker rm -f "$new" >/dev/null
  if (( renamed )); then docker rename "$old" mahjong; fi
  if [[ $state == running || $state == restarting ]]; then docker start "$old" >/dev/null; fi
}
trap rollback EXIT
trap 'exit 1' INT TERM
if [[ -n $old ]]; then
  docker stop "$old" >/dev/null
  docker rename "$old" mahjong.previous
  renamed=1
fi
docker start "$new" >/dev/null
for attempt in {1..10}; do
  if docker exec "$new" node deploy/probe.mjs http://127.0.0.1:3000; then
    docker rename "$new" mahjong
    trap - EXIT INT TERM
    if [[ -n $old ]]; then docker rm "$old" >/dev/null; fi
    echo '启动成功，Nginx 请反代至 http://127.0.0.1:13000'
    exit 0
  fi
  sleep 1
done
docker logs --tail 30 "$new" >&2
exit 1
