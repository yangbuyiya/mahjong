#!/usr/bin/env bash
# bash scripts/test-turn.sh [--docker] [release/mahjong-turn-4.19.2-amd64.tar.gz]
# 默认仅用模拟 Docker。--docker 使用本机已导入的相同镜像 ID，禁网且不挂载任何配置。
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
root=$PWD
real=false
if [[ ${1:-} == --docker ]]; then real=true; shift; fi
if [[ $# == 0 ]]; then
  if "$real"; then
    case $(uname -m) in
      x86_64|amd64) arch=amd64 ;;
      aarch64|arm64) arch=arm64 ;;
      *) echo '仅支持 amd64 或 arm64' >&2; exit 2 ;;
    esac
    set -- "release/mahjong-turn-4.19.2-$arch.tar.gz"
  else
    set -- release/mahjong-turn-4.19.2-*.tar.gz
  fi
fi
py=python3
if ! python3 -V >/dev/null 2>&1; then py=python; fi
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/turn-test.XXXXXXXX")
cleanup() {
  rm -f -- "$work/docker" "$work/uname" "$work/events" "$work/turnserver.conf" \
    "$work"/mahjong-turn-4.19.2-{amd64,arm64}.tar.gz{,.sha256}
  rmdir -- "$work"
}
trap cleanup EXIT

cat > "$work/uname" <<'MOCK'
#!/usr/bin/env bash
echo "$TEST_ARCH"
MOCK
cat > "$work/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
echo "$1" >> events
case $1 in
  load) [[ $* == "load -i mahjong-turn-4.19.2-$TEST_ARCH.tar.gz" ]] ;;
  image) [[ $2 == inspect && ${!#} == mahjong-turn:4.19.2 ]]
         echo "linux/$TEST_ARCH sha256:$TEST_ID" ;;
  run)
    # Check exactly what the launcher passed. Reject extra capabilities,
    # privileged mode, root, and disabling no-new-privileges.
    expected=(run -d --pull=never --name mahjong-turn --network host --restart unless-stopped
      --user 65534:65534 --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges
      --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m
      -v "$PWD/turnserver.conf:/etc/turnserver.conf:ro,Z"
      --entrypoint /usr/bin/turnserver "sha256:$TEST_ID" -c /etc/turnserver.conf)
    index=1
    for arg in "${expected[@]}"; do
      if [[ ${1:-} != "$arg" ]]; then
        echo "失败：启动权限或参数不匹配（第 $index 项），必须仅补回 NET_BIND_SERVICE" >&2
        exit 1
      fi
      shift
      index=$((index + 1))
    done
    [[ $# == 0 ]] || { echo '失败：出现额外的容器启动参数' >&2; exit 1; } ;;
  *) exit 1 ;;
esac
MOCK
chmod +x "$work/docker" "$work/uname"
sed -e 's/192\.0\.2\.10/192.0.2.11/g' -e 's/turn\.example\.com/turn.example.test/g' \
  deploy/turnserver.conf.example > "$work/turnserver.conf"
printf '\nstatic-auth-secret=%032d\n' 0 >> "$work/turnserver.conf"
if grep -Eqi '^[[:space:]]*prometheus' "$work/turnserver.conf"; then exit 1; fi

for archive in "$@"; do
  name=${archive##*/}
  if [[ ! -f $archive || ! -f $archive.sha256 || ! $name =~ ^mahjong-turn-4\.19\.2-(amd64|arm64)\.tar\.gz$ ]]; then
    echo "请先用 deploy/pack-turn.py 准备中转镜像及校验文件：$archive" >&2; exit 2
  fi
  arch=${BASH_REMATCH[1]}
  id=$("$py" -X utf8 - "$archive" "$arch" <<'PY'
import hashlib, io, json, struct, sys, tarfile

with tarfile.open(sys.argv[1], 'r:gz') as archive:
    manifest, = json.load(archive.extractfile('manifest.json'))
    config = archive.extractfile(manifest['Config']).read()
    info = json.loads(config)
    if (info['os'], info['architecture']) != ('linux', sys.argv[2]):
        sys.exit('镜像实际架构不符')
    # This pinned image installs turnserver with a file capability in the top layer.
    data = archive.extractfile(manifest['Layers'][-1]).read()
    if 'sha256:' + hashlib.sha256(data).hexdigest() != info['rootfs']['diff_ids'][-1]:
        sys.exit('Coturn 最终层摘要不符')
    with tarfile.open(fileobj=io.BytesIO(data)) as layer:
        binary = layer.getmember('usr/bin/turnserver')
        xattr = binary.pax_headers.get('SCHILY.xattr.security.capability', '').encode('utf-8', 'surrogateescape')
        # VFS_CAP_REVISION_2, effective flag, permitted bit 10 only, no inheritable bits.
        if not binary.isfile() or xattr != struct.pack('<5I', 0x02000001, 1 << 10, 0, 0, 0):
            sys.exit('turnserver 的真实镜像权限与 CAP_NET_BIND_SERVICE=ep 不符')
        program = layer.extractfile(binary).read()
        for token in (b'prometheus-address', b'prometheus-port', b'turn_total_traffic_rcvb', b'turn_total_traffic_sentb'):
            if token not in program:
                sys.exit('镜像缺少预期的指标选项或计数名称')
    print(hashlib.sha256(config).hexdigest())
PY
  )
  id=${id%$'\r'}
  cp -- "$archive" "$archive.sha256" "$work/"
  (
    cd "$work"
    unset DOCKER_CONTEXT
    export PATH="$work:$PATH" TEST_ARCH="$arch" TEST_ID="$id" DOCKER_HOST="unix://$work/no-docker.sock"
    [[ $(command -v docker) == "$work/docker" && $(uname -m) == "$arch" ]]
    : > events
    bash "$root/deploy/run-turn.sh"
    [[ $(paste -sd ' ' events) == 'load image run' ]]
    original=$(sha256sum turnserver.conf)
    sed -i 's/^#prometheus/prometheus/' turnserver.conf
    : > events
    bash "$root/deploy/run-turn.sh"
    [[ $(paste -sd ' ' events) == 'load image run' ]]
    : > events
    for bad in 'prometheus-address=0.0.0.0' 'prometheus-username-labels' 'prometheus-port=9641'; do
      echo "$bad" >> turnserver.conf
      if bash "$root/deploy/run-turn.sh" 2>/dev/null; then exit 1; fi
      sed -i '$d' turnserver.conf
    done
    sed -i 's/^prometheus-address/#prometheus-address/' turnserver.conf
    if bash "$root/deploy/run-turn.sh" 2>/dev/null; then exit 1; fi
    [[ ! -s events ]]
    sed -i 's/^prometheus/#prometheus/' turnserver.conf
    [[ $original == "$(sha256sum turnserver.conf)" ]]
  )
  echo "通过：linux/$arch 默认关闭计量、显式启用仅限回环、停用后原配置和密钥不变"
  echo "通过：linux/$arch 镜像文件能力、镜像 ID 和模拟启动参数，仅补回 NET_BIND_SERVICE"
  if "$real"; then
    docker image inspect "sha256:$id" >/dev/null
    docker run --rm --pull=never --network none --user 65534:65534 --read-only \
      --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
      --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m \
      --entrypoint /usr/bin/turnserver "sha256:$id" --version
    echo "通过：linux/$arch 真实 Docker 隔离执行 turnserver --version"
  fi
done
