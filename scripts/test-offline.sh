#!/usr/bin/env bash
# 在项目根目录执行 bash scripts/test-offline.sh release/mahjong-1.3.0-amd64.run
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
package=$(cd -- "$(dirname -- "$1")" && pwd)/${1##*/}
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/offline.XXXXXXXX")
damaged=$work/${1##*/}
export TEST_LOG=$work/docker.log TEST_ARCH=$host
trap 'rm -f -- "$work/docker" "$work/uname" "$TEST_LOG" "$work/output" "$damaged"; rmdir -- "$work"' EXIT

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
          echo mock-id ;;
  start) [[ $2 == mock-id ]] ;;
  exec) [[ $* == 'exec mock-id node deploy/probe.mjs http://127.0.0.1:3000' ]] ;;
  rename) [[ $* == 'rename mock-id mahjong' ]] ;;
  *) echo "不应调用 docker $*" >&2; exit 1 ;;
esac
MOCK
chmod +x "$work/docker" "$work/uname"
unset DOCKER_CONTEXT IMAGE_NAME IMAGE_TAG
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
check_case '首次安装，使用本地镜像并通过健康检查' 成功 'load container create start exec rename' "$package"
TEST_ARCH=$other check_case '架构不匹配，拒绝导入' 失败 '' "$package"
head -c -1 "$package" > "$damaged"
check_case '损坏包无法通过校验' 失败 '' "$damaged" --check
check_case '损坏包无法安装' 失败 '' "$damaged"
