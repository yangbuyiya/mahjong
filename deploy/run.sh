#!/usr/bin/env bash
# bash run.sh [TAG] [--local] [--dry-run]
set -euo pipefail

local_image=0 dry=0 migrate=0 tag=
fail() { echo "$*" >&2; exit 1; }
for arg in "$@"; do
  case "$arg" in
    --local) local_image=1 ;;
    --dry-run) dry=1 ;;
    --migrate-data) migrate=1 ;;
    *)
      if [[ -n $tag || ! $arg =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]]; then
        echo '用法：bash run.sh [TAG] [--local] [--dry-run]' >&2
        exit 2
      fi
      tag=$arg ;;
  esac
done
tag=${tag:-${IMAGE_TAG:-2.0.5}}
image=${IMAGE_NAME:-mahjong}:$tag
if (( !local_image )); then
  image=${ALIYUN_REGISTRY:-registry.cn-hangzhou.aliyuncs.com}/${NAMESPACE:-yby6}/$image
fi
[[ $image =~ ^[a-zA-Z0-9][a-zA-Z0-9_./:-]*$ ]] || { echo '镜像地址无效' >&2; exit 2; }

echo "镜像 $image，容器 mahjong，端口 127.0.0.1:13000 -> 3000"
volume=${MAHJONG_DATA_VOLUME:-mahjong-data}
[[ $volume =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]] || { echo '数据卷名称无效' >&2; exit 2; }
data=
if [[ -n ${MAHJONG_PACKAGE_DIR:-} ]]; then data=$MAHJONG_PACKAGE_DIR/data; fi
if (( migrate )) && [[ $local_image != 1 || -z $data || $dry == 1 ]]; then
  fail '请在服务器上使用同版本的 .run --migrate-data 迁移。'
fi
env_file=${MAHJONG_ACCOUNT_ENV:-${MAHJONG_DEFAULT_ACCOUNT_ENV:-/etc/mahjong/account.env}}
# Keep the array nonempty for Bash 4.2 with set -u.
create_options=(--restart unless-stopped -p 127.0.0.1:13000:3000)
# 安装器在专属目录外维护 root 拥有的标记。只挂载该目录，不挂载宿主机管理接口。
monitor=/var/lib/mahjong-monitor
if [[ -f $monitor.owner && ! -L $monitor.owner && $(stat -c '%u:%a' "$monitor.owner") == 0:644 ]] &&
   read -r magic enabled uid gid origin manifest < "$monitor.owner" &&
   [[ $magic == mahjong-monitor-v1 && $enabled == enabled && $uid =~ ^[1-9][0-9]*$ &&
      $gid =~ ^[1-9][0-9]*$ && $origin =~ ^[0-9a-f]{64}$ && $manifest =~ ^[0-9a-f]{64}$ ]]; then
  if [[ -d $monitor && ! -L $monitor && $(stat -c '%u:%g:%a' "$monitor") == "$uid:$gid:755" ]]; then
    create_options+=(--mount "type=bind,src=$monitor,dst=/run/mahjong-monitor,readonly")
    echo '只读挂载主机采集目录。'
  else
    echo '主机采集目录异常，跳过监控挂载。' >&2
  fi
fi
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
voice_file=${MAHJONG_VOICE_ENV:-${MAHJONG_DEFAULT_VOICE_ENV:-/etc/mahjong/voice.env}}
if [[ -n ${MAHJONG_VOICE_ENV:-} || -e $voice_file || -L $voice_file ]]; then
  [[ $voice_file == /* && -f $voice_file && -r $voice_file ]] || {
    echo '请为 MAHJONG_VOICE_ENV 指定服务器上可读的绝对文件路径' >&2; exit 2;
  }
  seen=' '
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    case "$line" in
      ''|'#'*) continue ;;
      VOICE_ENABLED=true|VOICE_ENABLED=false|VOICE_POLICY=auto|VOICE_POLICY=relay|VOICE_ORIGIN=*|VOICE_STUN_URLS=*|VOICE_TURN_URLS=*|VOICE_TURN_SECRET=*) ;;
      *) echo '语音配置文件格式错误，请按 deploy/voice.env.example 填写' >&2; exit 2 ;;
    esac
    key=${line%%=*}
    [[ $seen != *" $key "* ]] || { echo '语音配置文件含重复项目' >&2; exit 2; }
    seen+="$key "
  done < "$voice_file"
  create_options+=(--env-file "$voice_file")
  echo '已读取独立语音配置。'
fi
if (( dry )); then
  echo "默认持久卷 $volume -> /data，部署时核对已有挂载。"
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
get_mount() {
  docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{if eq .Type "bind"}}{{.Source}}{{else}}{{.Name}}{{end}}{{end}}{{end}}' "$1"
}
check_data() {
  local root=$1 db=$1/account/mahjong.sqlite
  [[ -d $root && ! -L $root && -d $root/account && ! -L $root/account &&
     -f $db && -s $db && ! -L $db && ! -L $db-wal && ! -L $db-shm ]] ||
    fail "未找到有效的 $db 或路径包含软链接，拒绝创建空库。"
}
current=
if [[ -n $old ]]; then
  current=$(get_mount "$old")
  case "$current" in
    'bind '*)
      if [[ -z $data ]]; then data=${current#bind }; fi
      [[ $current == "bind $data" ]] || fail "原挂载为 $current，请在原部署目录升级。"
      check_data "$data" ;;
    'volume '*)
      if [[ -z ${MAHJONG_DATA_VOLUME:-} ]]; then volume=${current#volume }; fi
      [[ -n $volume ]] || fail '无法确定原卷名，已退出。' ;;
    *) fail '无法识别原容器的 /data 挂载，已退出。' ;;
  esac
fi
mount="type=volume,src=$volume,dst=/data"
if (( migrate )) || [[ -e $data || -L $data ]]; then
  [[ $data == /* && $data != *,* && $data != *'"'* && -z ${MAHJONG_DATA_VOLUME:-} ]] ||
    fail '请检查安装路径，并取消 MAHJONG_DATA_VOLUME，避免两种挂载冲突。'
  if (( migrate )); then
    [[ ! -e $data && ! -L $data ]] || fail "$data 已存在，拒绝覆盖或重复迁移。"
    [[ $state == running && $current == "volume $volume" ]] || fail '迁移需要正在运行的原命名卷容器。'
    original=$(docker inspect -f '{{.Image}}' "$old")
    target=$(docker image inspect -f '{{.Id}}' "$image")
    [[ -n $original && $original == "$target" ]] || fail '请使用与当前容器相同版本的安装包，迁移和升级请分开执行。'
    active=$(docker ps -q --no-trunc --filter "volume=$volume")
    [[ $active == "$old" ]] || fail '原数据卷有其他容器在用或无法确认，已退出。'
    enabled=$(docker inspect -f '{{range .Config.Env}}{{if eq . "SMTP_ENABLED=true"}}account{{end}}{{if eq . "VOICE_ENABLED=true"}}voice{{end}}{{end}}' "$old")
    if [[ $enabled == *account* ]]; then grep -Eq '^SMTP_ENABLED=true[[:space:]]*$' "$env_file" || fail '请保留原 account.env。'; fi
    if [[ $enabled == *voice* ]]; then grep -Eq '^VOICE_ENABLED=true[[:space:]]*$' "$voice_file" || fail '请保留原 voice.env。'; fi
  else
    [[ -z $current || $current == "bind $data" ]] || fail '原容器仍使用命名卷，同目录已有 data，拒绝自动切换。'
    check_data "$data"
  fi
  mount="type=bind,src=$data,dst=/data"
  echo "主机目录 $data -> /data"
else
  echo "持久卷 $volume -> /data"
fi

migrate_data() {
  umask 077
  stage=$(mktemp -d "$MAHJONG_PACKAGE_DIR/.data-migrate.XXXXXXXX")
  backup=$(mktemp "$MAHJONG_PACKAGE_DIR/before-data-$(date +%Y%m%d-%H%M%S)-XXXXXXXX.tar.gz")
  echo '正在暂停游戏并备份整个 /data，保留原命名卷。'
  stopped=1
  docker stop "$old" >/dev/null
  active=$(docker ps -q --no-trunc --filter "volume=$volume")
  [[ -z $active ]] || fail '数据卷仍有容器在用，已取消迁移。'
  docker run --rm --pull=never --network none --volumes-from "${old}:ro" \
    "$image" tar -C /data -czf - . > "$backup"
  tar --numeric-owner -xzpf "$backup" -C "$stage"
  check_data "$stage"
  # Only the copy is opened. Use the same unprivileged user as the game.
  docker run --rm --pull=never --network none --mount "type=bind,src=$stage,dst=/data" \
    "$image" node -e '
      const fs = require("node:fs"), dir = "/data/account", file = dir + "/mahjong.sqlite"
      for (const path of [dir, file]) fs.accessSync(path, fs.constants.R_OK | fs.constants.W_OK)
      const db = new (require("node:sqlite").DatabaseSync)(file, {readOnly:true})
      if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
          db.prepare("PRAGMA foreign_key_check").get()) throw Error("SQLite 完整性检查失败")
      db.prepare("SELECT 1 FROM game_rooms LIMIT 1").get()
      db.close()'
  echo "数据库检查通过，完整备份 $backup"
  mv -Tn -- "$stage" "$data"
  [[ ! -e $stage ]] || fail '目标目录已存在，未覆盖。'
  published=1
}

if (( !local_image )); then docker pull "$image"; fi
renamed=0 stopped=0 published=0 new=
rollback() {
  trap - EXIT INT TERM HUP
  set +e
  echo '启动失败，正在恢复部署前状态。' >&2
  if [[ -n $new ]] && ! docker rm -f "$new" >/dev/null; then
    if [[ $(docker inspect -f '{{.State.Running}}' "$new") != false ]]; then
      echo "无法确认新容器 $new 已停止，请手动检查，避免同时运行两个实例。" >&2
      return 1
    fi
  fi
  if (( published )); then
    mv -Tn -- "$data" "$stage"
    if [[ -e $data ]]; then echo "请检查未启用的副本 $data，重试前请另存。" >&2; fi
  fi
  if (( renamed )); then docker rename "$old" mahjong || echo "请检查原容器 $old 的名称。" >&2; fi
  if (( stopped )) && [[ $state == running || $state == restarting ]]; then
    docker start "$old" >/dev/null || echo "原容器 $old 未能启动，请手动检查。" >&2
  fi
}
trap rollback EXIT
trap 'exit 1' INT TERM HUP
if (( migrate )); then migrate_data; fi
new=$(docker create --pull=never --name mahjong.next --label com.yby6.mahjong.owner=run.sh \
  --mount "$mount" "${create_options[@]}" \
  -e NODE_ENV=production -e MAHJONG_DATA_DIR=/data/account "$image")
if [[ $mount == type=bind,* ]]; then
  actual=$(get_mount "$new")
  [[ $actual == "bind $data" ]] || fail '新容器的数据挂载校验失败。'
fi
if [[ -n $old ]]; then
  if (( !stopped )); then stopped=1; docker stop "$old" >/dev/null; fi
  docker rename "$old" mahjong.previous
  renamed=1
fi
docker start "$new" >/dev/null
for attempt in {1..10}; do
  if docker exec "$new" node deploy/probe.mjs http://127.0.0.1:3000; then
    docker rename "$new" mahjong
    trap - EXIT INT TERM HUP
    if [[ -n $old ]]; then docker rm "$old" >/dev/null; fi
    if (( migrate )); then echo "迁移成功，原卷 $volume 已保留。以后请用支持目录挂载的新版 .run 升级。"; fi
    echo '启动成功，Nginx 请反代至 http://127.0.0.1:13000'
    exit 0
  fi
  sleep 1
done
docker logs --tail 30 "$new" >&2
exit 1
