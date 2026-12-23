#!/usr/bin/env bash
# bash scripts/test-migrate-data.sh [release/mahjong-2.0.0-amd64-data.run]
# 仅模拟 Docker，归档与 SQLite WAL 均使用真实文件。
set -euo pipefail
umask 077
cd -P -- "$(dirname -- "$0")/.."
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/migrate.XXXXXXXX")
cleanup() {
  [[ $(cd -P -- "$work" && pwd) == "$PWD/.tmp/migrate."???????? ]] && rm -rf -- "$work"
}
trap cleanup EXIT
export work MAHJONG_PACKAGE_DIR="$work/package with spaces"
dir=$MAHJONG_PACKAGE_DIR
unset DOCKER_CONTEXT IMAGE_NAME MAHJONG_ACCOUNT_ENV MAHJONG_VOICE_ENV MAHJONG_DATA_VOLUME
export MAHJONG_DEFAULT_ACCOUNT_ENV="$dir/account.env" MAHJONG_DEFAULT_VOICE_ENV="$dir/voice.env"
export PATH="$work:$PATH" DOCKER_HOST="unix://$work/no-docker.sock"
mkdir -p "$dir" "$work/volume/account" "$work/backup"
installer=(bash deploy/run.sh --local 2.0.0)
if [[ -n ${1:-} ]]; then
  cp -- "$1" "$dir/test.run"
  installer=(bash "$dir/test.run")
  printf '#!/usr/bin/env bash\necho x86_64\n' > "$work/uname"
  chmod +x "$work/uname"
fi
echo 'SMTP_ENABLED=true' > "$dir/account.env"
echo 'VOICE_ENABLED=true' > "$dir/voice.env"
echo '{}' > "$work/volume/account/smtp-address.json"

# 截断 WAL 后再提交一条记录，关闭连接前复制，确保只复制主文件会丢失这条记录。
node - "$work" <<'JS'
const fs = require('node:fs')
const {DatabaseSync} = require('node:sqlite')
process.chdir(process.argv[2])
const db = new DatabaseSync('source.sqlite')
db.exec("PRAGMA journal_mode=WAL; CREATE TABLE accounts(id); CREATE TABLE history(event); CREATE TABLE game_rooms(code); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO accounts VALUES(42)")
for (const suffix of ['', '-wal', '-shm']) {
  fs.copyFileSync('source.sqlite' + suffix, 'volume/account/mahjong.sqlite' + suffix)
}
db.close()
JS
(cd "$work/volume" && sha256sum account/* > "$work/original")

cat > "$work/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
dir=$MAHJONG_PACKAGE_DIR
echo "$1 $2" >> "$work/events"
case "$1" in
  load) [[ $scenario == upgrade && $2 == -i && -s $3 ]] ;;
  container) [[ $2 == ls ]]; echo 'old-id running run.sh' ;;
  image) [[ $2 == inspect ]]; if [[ $scenario == mismatch ]]; then echo sha256:other; else echo sha256:game; fi ;;
  inspect)
    if [[ $3 == '{{.Image}}' ]]; then echo sha256:game
    elif [[ $3 == *'.Config.Env'* ]]; then echo accountvoice
    elif [[ $3 == *'.Mounts'* ]]; then
      if [[ ${!#} == new-id || $scenario == upgrade ]]; then echo "bind $dir/data"
      else echo 'volume mahjong-data'; fi
    else exit 1; fi ;;
  ps)
    [[ $* == *'volume=mahjong-data'* ]]
    if [[ ! -f $work/stopped ]]; then echo old-id; fi
    if [[ $scenario == busy ]]; then echo another-id; fi ;;
  stop) [[ $2 == old-id ]]; touch "$work/stopped" ;;
  run)
    [[ $* == *'--network none'* ]]
    if [[ $* == *' tar -C /data -czf - .'* ]]; then
      [[ -f $work/stopped && $* == *'--volumes-from old-id:ro'* ]]
      tar -C "$work/volume" -czf - .
    else
      [[ $* == *' node -e '* ]]
      while [[ $1 != --mount ]]; do shift; done
      src=${2#type=bind,src=}
      src=${src%,dst=/data*}
      [[ $src == "$dir/"* ]]
      cd "$src"
      if [[ $scenario == corrupt ]]; then printf 'bad database' > account/mahjong.sqlite; fi
      code=${!#}
      node -e "${code//\/data\//.\/}"
    fi ;;
  create)
    [[ " $* " == *" --mount type=bind,src=$dir/data,dst=/data "* ]]
    [[ $* == *"--env-file $dir/account.env"* && $* == *"--env-file $dir/voice.env"* ]]
    echo new-id ;;
  start)
    if [[ $2 == old-id ]]; then rm -f -- "$work/stopped"
    else [[ $2 == new-id && $scenario != fail ]]; fi ;;
  exec) [[ $2 == new-id && $* == *deploy/probe.mjs* ]] ;;
  rename|rm) ;;
  *) echo "未模拟 docker $1" >&2; exit 1 ;;
esac
MOCK
chmod +x "$work/docker"
[[ $(command -v docker) == "$work/docker" ]]

check_case() {
  export scenario=$1
  local expected=$2 actual=成功
  shift 2
  : > "$work/events"
  rm -f -- "$work/stopped"
  "${installer[@]}" "$@" > "$work/output" 2>&1 || actual=失败
  if [[ $actual != "$expected" ]]; then
    echo "未通过 $scenario" >&2
    cat "$work/output" "$work/events" >&2
    exit 1
  fi
  (cd "$work/volume" && sha256sum -c "$work/original" >/dev/null)
}

no_stop() {
  if grep -q '^stop ' "$work/events"; then echo '预检失败时不应停服' >&2; exit 1; fi
}
mkdir "$dir/data"
check_case existing 失败 --migrate-data
[[ -d $dir/data ]]
no_stop
rmdir "$dir/data"
check_case busy 失败 --migrate-data
no_stop
check_case mismatch 失败 --migrate-data
no_stop
echo '通过：拒绝覆盖现有目录、多容器共用卷及版本不一致'

check_case corrupt 失败 --migrate-data
grep -q '^start old-id$' "$work/events"
[[ ! -e $dir/data && -z $(grep '^create ' "$work/events") ]]
echo '通过：损坏的数据库副本未启用，旧容器已恢复'

check_case fail 失败 --migrate-data
grep -q '^start new-id$' "$work/events" || { cat "$work/output" "$work/events" >&2; exit 1; }
grep -q '^start old-id$' "$work/events"
[[ ! -f $work/stopped && ! -e $dir/data ]]
echo '通过：启动失败时恢复旧实例，原卷未改变'

check_case migrate 成功 --migrate-data
grep -q '^rename new-id$' "$work/events"
backup=("$dir"/before-data-*.tar.gz)
[[ ${#backup[@]} == 3 ]]
tar -xzf "${backup[-1]}" -C "$work/backup"
(cd "$work/backup" && sha256sum -c "$work/original" >/dev/null)
cmp "$work/volume/account/smtp-address.json" "$dir/data/account/smtp-address.json"
node - "$dir/data/account/mahjong.sqlite" <<'JS'
const db = new (require('node:sqlite').DatabaseSync)(process.argv[2], {readOnly:true})
require('node:assert/strict').equal(db.prepare('SELECT id FROM accounts').get().id, 42)
db.close()
JS
echo '通过：完整备份、WAL 中的账号数据和 SMTP 缓存均保留'

check_case upgrade 成功
grep -q '^rename new-id$' "$work/events"
mv "$dir/data" "$dir/missing"
check_case upgrade 失败
no_stop
echo '通过：升级复用原主机目录，目录缺失时拒绝回退到旧卷'
