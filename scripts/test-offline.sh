#!/usr/bin/env bash
# 在项目根目录执行 bash scripts/test-offline.sh release/mahjong-1.9.3-amd64.run
set -euo pipefail

if [[ $# != 1 || ! -f $1 || ! ${1##*/} =~ ^mahjong-(.+)-(amd64|arm64)\.run$ ]]; then
  echo '用法：bash scripts/test-offline.sh release/mahjong-<版本>-<amd64|arm64>.run' >&2
  exit 2
fi
export TEST_IMAGE="mahjong:${BASH_REMATCH[1]}"
case ${BASH_REMATCH[2]} in
  amd64) host=x86_64 other=aarch64 ;;
  arm64) host=aarch64 other=x86_64 ;;
esac
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/offline.XXXXXXXX")
dir="$work/package with spaces"
package="$dir/${1##*/}"
damaged=$work/${1##*/}
export TEST_LOG=$work/docker.log TEST_ARCH=$host
cleanup() {
  rm -f -- "$work/docker" "$work/uname" "$TEST_LOG" "$work/output" "$damaged" "$package" \
    "$dir/account.env" "$work/account.env" "$work/explicit config.env"
  rmdir -- "$dir" "$work"
}
mkdir "$dir"
trap cleanup EXIT
# Do not load the operator's actual account.env from the release directory.
cp -- "$1" "$package"

cat > "$work/uname" <<'MOCK'
#!/usr/bin/env bash
case ${1:-} in
  -m) echo "$TEST_ARCH" ;;
  *) echo Linux ;;
esac
MOCK
cat > "$work/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
echo "$*" >> "$TEST_LOG"
case "$1" in
  load) [[ $# == 3 && $2 == -i && -s $3 ]] && gzip -t "$3" || exit 1
        echo "Loaded image: $TEST_IMAGE" ;;
  container) [[ $2 == ls ]] ;; # 首次部署，没有旧容器
  create) [[ " $* " == *' --pull=never '* && " $* " == *' -p 127.0.0.1:13000:3000 '* && ${!#} == "$TEST_IMAGE" ]]
          [[ " $* " == *' --mount type=volume,src=mahjong-data,dst=/data '* ]]
          [[ " $* " == *' -e MAHJONG_DATA_DIR=/data/account '* ]]
          expected=${TEST_ENV_FILE:-}
          while (( $# )); do
            if [[ $1 == --env-file ]]; then
              [[ -n $expected && $2 == "$expected" ]]
              expected=
              shift
            fi
            shift
          done
          [[ -z $expected ]]
          echo mock-id ;;
  start) [[ $2 == mock-id ]] ;;
  exec) [[ $* == 'exec mock-id node deploy/probe.mjs http://127.0.0.1:3000' ]] ;;
  rename) [[ $* == 'rename mock-id mahjong' ]] ;;
  *) echo "不应调用 docker $*" >&2; exit 1 ;;
esac
MOCK
chmod +x "$work/docker" "$work/uname"
unset DOCKER_CONTEXT IMAGE_NAME IMAGE_TAG
unset MAHJONG_ACCOUNT_ENV MAHJONG_DEFAULT_ACCOUNT_ENV MAHJONG_DATA_VOLUME TEST_ENV_FILE
export PATH="$work:$PATH" DOCKER_HOST="unix://$work/no-docker.sock"
[[ $(command -v docker) == "$work/docker" && $(uname -m) == "$host" ]]

check_case() {
  local name=$1 expected=$2 commands=$3 result=成功
  shift 3
  : > "$TEST_LOG"
  (cd "$work" && bash "$@") > "$work/output" 2>&1 || result=失败
  if [[ $result != "$expected" || $(cut -d ' ' -f 1 "$TEST_LOG" | paste -sd ' ' -) != "$commands" ]]; then
    echo "未通过：$name，预期$expected，实际$result。以下为安装输出和 Docker 调用。" >&2
    cat "$work/output" "$TEST_LOG" >&2
    exit 1
  fi
  echo "通过：$name"
}

check_case '只校验，不调用 Docker' 成功 '' "$package" --check
install='load container create start exec rename'
echo 'INVALID=caller' > "$work/account.env"
check_case '游客模式不读取调用目录的配置，保留数据卷并通过健康检查' 成功 "$install" "$package"
printf 'SMTP_ENABLED=true\r\nSMTP_HOST=mail.linux.do\r\nSMTP_CONNECT_IP=auto\r\n' > "$dir/account.env"
TEST_ENV_FILE="$dir/account.env" check_case '从含空格的安装目录自动读取配置' 成功 "$install" "$package"
echo 'INVALID=package' > "$dir/account.env"
printf 'SMTP_ENABLED=false' > "$work/explicit config.env"
MAHJONG_ACCOUNT_ENV="$work/explicit config.env" TEST_ENV_FILE="$work/explicit config.env" \
  check_case '显式指定的配置优先' 成功 "$install" "$package"
check_case '同目录配置有误时不替换容器' 失败 'load' "$package"
echo 'SMTP_ENABLED=true' > "$dir/account.env"
MAHJONG_ACCOUNT_ENV="$work/missing.env" check_case '指定的配置不存在时不回退' 失败 'load' "$package"
TEST_ARCH=$other check_case '架构不匹配，拒绝导入' 失败 '' "$package"
head -c -1 "$package" > "$damaged"
check_case '损坏包无法通过校验' 失败 '' "$damaged" --check
check_case '损坏包无法安装' 失败 '' "$damaged"
