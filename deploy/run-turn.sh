#!/usr/bin/env bash
# 在 Linux Docker 主机的私有目录执行，详见 docs/deployment-voice.md。
set -euo pipefail
export LC_ALL=C
fail() { echo "$*" >&2; exit 1; }
case "$(uname -m)" in
  x86_64|amd64) arch=amd64 id=1d5c9cef245974029bf10d77df9be42960274b024dc3890bb1fe2af639285af0 ;;
  aarch64|arm64) arch=arm64 id=551d22a8521b01e9284f8ac2743b3bd7a4b145d7fc5625bb496631f640c36e1b ;;
  *) fail '仅支持 Linux amd64 或 arm64' ;;
esac
version=4.19.2
image=mahjong-turn:$version
archive=mahjong-turn-$version-$arch.tar.gz
[[ -f $archive && -f $archive.sha256 ]] || fail "请准备 $archive 和对应的 .sha256 文件"
read -r expected name < "$archive.sha256"
[[ $name == "$archive" && $expected =~ ^[0-9a-f]{64}$ ]] || fail '校验文件格式错误'
[[ $(sha256sum < "$archive" | cut -d ' ' -f 1) == "$expected" ]] || fail '中转镜像校验失败'
[[ -r turnserver.conf && -f turnserver.conf && ! -L turnserver.conf ]] || fail '请准备本机私有的 turnserver.conf'
grep -Eq '^static-auth-secret=[A-Za-z0-9+/=_-]{32,256}[[:space:]]*$' turnserver.conf ||
  fail '请为中转单独配置共享密钥'
if ! grep -Eq '^use-auth-secret[[:space:]]*$' turnserver.conf ||
   grep -Eqi '^[[:space:]]*((listening-ip|relay-ip)=192\.0\.2\.10[[:space:]]*$|realm=turn\.example\.com[[:space:]]*$|no-auth)' turnserver.conf; then
  fail '请替换样例地址与域名，并保持中转认证开启'
fi
# 主机网络模式下，Coturn 默认的指标地址会暴露给外部。只允许固定回环配置。
awk '
  { sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, "") }
  tolower($0) ~ /^-*(prometheus|no-prometheus)/ {
    if ($0=="prometheus") enabled++
    else if ($0=="prometheus-address=127.0.0.1") address++
    else if ($0=="prometheus-port=9641") port++
    else bad=1
  }
  END { if(bad || ((enabled || address || port) && (enabled!=1 || address!=1 || port!=1))) exit 1 }
' turnserver.conf || fail '中转计量只允许使用示例的三项本机设置，禁止其他指标选项。'

docker load -i "$archive"
expected="linux/$arch sha256:$id"
[[ $(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' "$image") == "$expected" ]] ||
  fail '导入的中转镜像架构或 ID 不符'
# The upstream executable is marked cap_net_bind_service=ep. Removing it
# from the bounding set can make execve fail even on port 3478.
docker run -d --pull=never --name mahjong-turn --network host --restart unless-stopped \
  --user 65534:65534 --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m \
  -v "$PWD/turnserver.conf:/etc/turnserver.conf:ro,Z" \
  --entrypoint /usr/bin/turnserver "sha256:$id" -c /etc/turnserver.conf
