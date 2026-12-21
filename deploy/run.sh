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
tag=${tag:-${IMAGE_TAG:-1.2.0}}
image=${IMAGE_NAME:-mahjong}:$tag
if (( !local_image )); then
  image=${ALIYUN_REGISTRY:-registry.cn-hangzhou.aliyuncs.com}/${NAMESPACE:-yby6}/$image
fi
[[ $image =~ ^[a-zA-Z0-9][a-zA-Z0-9_./:-]*$ ]] || { echo '镜像地址无效' >&2; exit 2; }

echo "镜像 $image，容器 mahjong，端口 127.0.0.1:13000 -> 3000"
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
