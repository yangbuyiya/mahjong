#!/usr/bin/env bash
#
# 您可以更改此项目但请不要删除作者署名谢谢，否则根据中华人民共和国版权法进行处理.
# You may change this item but please do not remove the author's signature,
#  otherwise it will be dealt with according to the Copyright Law of the People's Republic of China.
# yangbuyi Copyright (c) https://yby6.com 2024.
#
# 本项目按原发布流程改写。默认重新构建，--archive 明确使用已经打包的离线镜像。
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
fail() { printf '错误：%s\n' "$*" >&2; exit 1; }
archive=false
dry=false
tag=''
for arg in "$@"; do
  case "$arg" in
    --archive) archive=true ;;
    --dry-run) dry=true ;;
    -*) fail '用法：bash deploy/push.sh [版本] [--archive] [--dry-run]' ;;
    *) [[ -z "$tag" ]] || fail '只能指定一个版本号'; tag=$arg ;;
  esac
done

# 只读取本人在本机创建的 Bash 配置。没有配置时复用登录状态或交互输入。
if [[ -f deploy/.local-config ]]; then
  source <(sed 's/\r$//' deploy/.local-config)
fi
registry=${ALIYUN_REGISTRY:-registry.cn-hangzhou.aliyuncs.com}
namespace=${NAMESPACE:-yby6}
name=${IMAGE_NAME:-mahjong}
tag=${tag:-${IMAGE_TAG:-2.0.5}}
platform=${DOCKER_PLATFORM:-linux/amd64}
[[ "$registry" =~ ^[a-zA-Z0-9.-]+(:[0-9]+)?$ && "$namespace" =~ ^[a-z0-9][a-z0-9._-]*$ && "$name" =~ ^[a-z0-9][a-z0-9._-]*$ ]] || fail '仓库格式无效，域名不要带 https:// 或路径'
[[ "$tag" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || fail '版本号格式错误'
[[ "$platform" == linux/amd64 || "$platform" == linux/arm64 ]] || fail '仅支持 linux/amd64 或 linux/arm64'
image="$registry/$namespace/$name:$tag"
printf '发布目标  %s  (%s)\n' "$image" "$platform"
if "$archive"; then
  file="mahjong-${platform#linux/}.tar.gz"
  checklist=mahjong-images.sha256
  saved="mahjong-$tag-${platform#linux/}.tar.gz"
  if [[ -f release/$saved && release/$saved -nt release/$file ]]; then
    file=$saved
    checklist=$saved.sha256
  fi
  printf '使用已有镜像 release/%s，未包含打包后的源码修改。\n' "$file"
else
  printf '使用 Dockerfile 的 game 阶段重新构建。\n'
fi
if "$dry"; then
  printf '预览完成，未登录或推送。服务器命令  docker pull %s\n' "$image"
  exit 0
fi

umask 077
temp=$(mktemp -d)
cleanup() {
  rm -f -- "$temp/game.tar" "$temp/config.json"
  rmdir -- "$temp" 2>/dev/null || true
}
trap cleanup EXIT
if "$archive"; then
  crane=${CRANE_BIN:-crane}
  if ! command -v "$crane" >/dev/null && [[ -x .tmp/image-build/crane.exe ]]; then
    crane=.tmp/image-build/crane.exe
  fi
  command -v "$crane" >/dev/null || fail '请安装 crane，或不传 --archive 使用 Docker 构建'
  [[ -f release/$file && -f release/$checklist ]] || fail '找不到离线镜像或校验文件'
  (cd release && awk -v f="$file" '$2 == f {print}' "$checklist" | sha256sum -c -)
  gzip -dc -- "release/$file" > "$temp/game.tar"
  # pack.py writes one RepoTag. Avoid retagging an earlier release by mistake.
  tar -xOf "$temp/game.tar" manifest.json | grep -Fq '"RepoTags":["mahjong:'"$tag"'"]' ||
    fail '镜像内的版本与推送标签不符，请重新打包'
  "$crane" validate --tarball "$temp/game.tar"
  login=("$crane" auth login)
else
  command -v docker >/dev/null || fail '找不到 Docker。已有镜像时请改用 --archive'
  docker info >/dev/null || fail 'Docker 服务未运行'
  docker buildx build --platform "$platform" --target game --load --progress plain -t "$image" -f Dockerfile .
  login=(docker login)
fi

if [[ -n "${ALIYUN_USERNAME:-}" || -n "${ALIYUN_PASSWORD:-}" || "$archive" == true ]]; then
  if [[ -z "${ALIYUN_USERNAME:-}" ]]; then read -rp 'ACR 登录名：' ALIYUN_USERNAME; fi
  if [[ -z "${ALIYUN_PASSWORD:-}" ]]; then read -rsp 'ACR 访问密码：' ALIYUN_PASSWORD; printf '\n'; fi
  [[ -n "$ALIYUN_USERNAME" && -n "$ALIYUN_PASSWORD" ]] || fail 'ACR 凭证不能为空'
  # 使用临时凭证目录，不影响原有 Docker 登录。
  export DOCKER_CONFIG="$temp"
  if command -v cygpath >/dev/null; then DOCKER_CONFIG=$(cygpath -m "$temp"); fi
  printf '%s' "$ALIYUN_PASSWORD" | "${login[@]}" "$registry" -u "$ALIYUN_USERNAME" --password-stdin
  unset ALIYUN_PASSWORD
fi
if "$archive"; then
  "$crane" push "$temp/game.tar" "$image"
else
  docker push "$image"
fi
printf '已推送。服务器拉取命令\ndocker pull %s\n' "$image"
