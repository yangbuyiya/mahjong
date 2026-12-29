#!/usr/bin/env bash
# 单包检查内容、安装器、配置和故障回退。双包检查不同挂载方式的跨版升级。
# bash scripts/test-offline.sh release/mahjong-2.0.6-amd64.run
# bash scripts/test-offline.sh release/mahjong-2.0.6-amd64.run release/mahjong-2.0.5-amd64.run
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! -f $1 || ! ${1##*/} =~ ^mahjong-(.+)-(amd64|arm64)(-data)?\.run$ ]]; then
  echo '用法：bash scripts/test-offline.sh 新版.run [同架构旧版.run]' >&2
  exit 2
fi
export TEST_IMAGE="mahjong:${BASH_REMATCH[1]}"
arch=${BASH_REMATCH[2]}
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
project=$PWD
cleanup() {
  rm -f -- "$work/monitor-run.sh" "$work/monitor.owner"
  if [[ -d $work/monitor ]]; then rmdir -- "$work/monitor"; fi
  rm -f -- "$work/docker" "$work/uname" "$TEST_LOG" "$work/output" "$damaged" "$package" \
    "$dir/previous.run" \
    "$dir/account.env" "$work/account.env" "$work/explicit config.env" \
    "$dir/voice.env" "$work/voice.env" "$work/explicit voice.env" "$dir/data/account/mahjong.sqlite"
  if [[ -d $dir/data ]]; then rmdir -- "$dir/data/account" "$dir/data"; fi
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
  container) [[ $2 == ls ]]
             if [[ ${TEST_RECOVERY:-} == true || -n ${TEST_OLD_MOUNT:-} ]]; then echo 'old-id running run.sh'; fi ;;
  inspect) [[ $3 == *'.Mounts'* ]]
           if [[ $4 == old-id ]]; then echo "${TEST_OLD_MOUNT:-volume mahjong-data}"
           else echo "bind $TEST_BIND"; fi ;;
  create) [[ " $* " == *' --pull=never '* && " $* " == *' -p 127.0.0.1:13000:3000 '* && ${!#} == "$TEST_IMAGE" ]]
          case ${TEST_MONITOR:-} in
            '') ;;
            disabled) [[ " $* " != *'/run/mahjong-monitor'* ]] ;;
            *) [[ " $* " == *" --mount type=bind,src=$TEST_MONITOR,dst=/run/mahjong-monitor,readonly "* &&
                  " $* " != *'docker.sock'* && " $* " != *'src=/proc'* ]] ;;
          esac
          if [[ -n ${TEST_BIND:-} ]]; then
            [[ " $* " == *" --mount type=bind,src=$TEST_BIND,dst=/data "* ]]
          else
            [[ " $* " == *' --mount type=volume,src=mahjong-data,dst=/data '* ]]
          fi
          [[ " $* " == *' -e MAHJONG_DATA_DIR=/data/account '* ]]
          account=${TEST_ENV_FILE:-}
          voice=${TEST_VOICE_FILE:-}
          while (( $# )); do
            if [[ $1 == --env-file ]]; then
              if [[ -n $account && $2 == "$account" ]]; then account=
              elif [[ -n $voice && $2 == "$voice" ]]; then voice=
              else exit 1; fi
              shift
            fi
            shift
          done
          [[ -z $account && -z $voice ]]
          echo mock-id ;;
  start) if [[ ${TEST_RECOVERY:-} == true ]]; then [[ $2 == old-id ]]; else [[ $2 == mock-id ]]; fi ;;
  stop) [[ $2 == old-id ]] ;;
  rm) [[ $* == 'rm -f mock-id' || $* == 'rm old-id' ]] ;;
  exec) [[ $* == 'exec mock-id node deploy/probe.mjs http://127.0.0.1:3000' ]] ;;
  rename) [[ $* == 'rename mock-id mahjong' || $* == 'rename old-id mahjong.previous' || $* == 'rename old-id mahjong' ]] ;;
  compose) if [[ $2 != version ]]; then
             [[ $* == *' config --quiet' && $VOICE_ENABLED == true && $VOICE_POLICY == relay ]]
             [[ $VOICE_TURN_URLS == 'turn:turn.example.com:3478?transport=udp' && ${#VOICE_TURN_SECRET} -eq 32 ]]
           fi ;;
  *) echo "不应调用 docker $*" >&2; exit 1 ;;
esac
MOCK
chmod +x "$work/docker" "$work/uname"
unset DOCKER_CONTEXT IMAGE_NAME IMAGE_TAG
unset MAHJONG_ACCOUNT_ENV MAHJONG_DEFAULT_ACCOUNT_ENV MAHJONG_DATA_VOLUME TEST_ENV_FILE
unset MAHJONG_VOICE_ENV MAHJONG_DEFAULT_VOICE_ENV TEST_VOICE_FILE
unset TEST_RECOVERY TEST_BIND TEST_OLD_MOUNT MAHJONG_PACKAGE_DIR TEST_MONITOR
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

if [[ $# == 2 ]]; then
  # Optional round trip in isolation. Both installers must use the original mount.
  [[ -f $2 && ${2##*/} =~ ^mahjong-([0-9.]+)-$arch\.run$ ]]
  previous="mahjong:${BASH_REMATCH[1]}"
  current=$TEST_IMAGE
  cp -- "$2" "$dir/previous.run"
  for mode in volume bind; do
    if [[ $mode == bind ]]; then
      mkdir -p "$dir/data/account"
      echo sample > "$dir/data/account/mahjong.sqlite"
      export TEST_OLD_MOUNT="bind $dir/data" TEST_BIND="$dir/data"
      sequence='load container inspect create inspect stop rename start exec rename rm'
    else
      export TEST_OLD_MOUNT='volume mahjong-data'
      sequence='load container inspect create stop rename start exec rename rm'
    fi
    for target in "$package" "$dir/previous.run" "$package"; do
      export TEST_IMAGE=$current
      if [[ $target != "$package" ]]; then export TEST_IMAGE=$previous; fi
      check_case "$mode $TEST_IMAGE" 成功 "$sequence" "$target"
    done
  done
  exit 0
fi

check_case '只校验，不调用 Docker' 成功 '' "$package" --check
# Inspect only the app layer. The official base image may contain system files
# that share extensions with application data.
py=python3
if ! python3 -V >/dev/null 2>&1; then py=python; fi
"$py" -X utf8 - "$package" <<'PY'
import hashlib, io, json, os, re, sys, tarfile
with open(sys.argv[1], 'rb') as f:
    header = f.read(128 * 1024)
    start = header.index(b'\nMAHJONG_RUN_EOF\nexit 0\n') + len(b'\nMAHJONG_RUN_EOF\nexit 0\n')
    if os.environ['TEST_IMAGE'] in ('mahjong:2.0.5','mahjong:2.0.6'):
        script = header.split(b"<<'MAHJONG_MONITOR_EOF'\n",1)[1].split(b"MAHJONG_MONITOR_EOF\n",1)[0]
        if hashlib.sha256(script).hexdigest().encode() not in header[:start] or b'http://127.0.0.1:9641/metrics' not in script:
            sys.exit('主机采集组件不完整')
        print('通过：内嵌采集器和服务安装程序摘要')
    f.seek(start)
    # gzip seeks back to zero when the manifest follows the layer in the tar.
    with tarfile.open(fileobj=io.BytesIO(f.read()), mode='r:gz') as archive:
        layer = json.load(archive.extractfile('manifest.json'))[0]['Layers'][-1]
        with tarfile.open(fileobj=io.BytesIO(archive.extractfile(layer).read())) as app:
            names = app.getnames()
            if os.environ['TEST_IMAGE']=='mahjong:2.0.6':
                manifest = json.load(app.extractfile('app/public/manifest.webmanifest'))
                required = ['public/sw.js','public/updates.js','public/install.js','server/release.js',
                            'public/handoff.js','public/app.js','public/index.html','public/admin/index.html',
                            'node_modules/three/build/three.module.js','node_modules/three/build/three.core.js',
                            'node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js',
                            'node_modules/qrcode-generator/qrcode.js']
                required.extend('public'+icon['src'] for icon in manifest['icons'])
                for path in required:
                    if 'app/'+path not in names or not app.getmember('app/'+path).size:
                        sys.exit('缺少桌面应用资源或运行依赖 '+path)
                print('通过：桌面应用清单、图标、工作线程、发布与第三方模块')
            if os.environ['TEST_IMAGE'] != 'mahjong:2.0.0':
                index = 'app/public/admin/index.html'
                if index not in names or 'app/server/admin/setup-code.js' not in names:
                    sys.exit('后台页面或初始化工具缺失')
                assets = re.findall(r'(?:src|href)="(/admin/assets/[^"]+)"', app.extractfile(index).read().decode())
                if not assets or any('app/public' + path not in names for path in assets):
                    sys.exit('后台入口引用了不存在的文件')
                if any(name.startswith('app/admin-web/') or
                       (name.startswith('app/public/admin/') and name.endswith(('.map', '.ts', '.vue'))) for name in names):
                    sys.exit('后台工程源码或映射不应进入游戏镜像')
                if 'mahjong:' + json.load(app.extractfile('app/package.json'))['version'] != os.environ['TEST_IMAGE']:
                    sys.exit('安装包与游戏版本不符')
                print('通过：后台入口、打包资源、取码工具和版本')
            if not all(any(name.startswith(d) for name in names)
                       for d in ('app/server/voice/', 'app/public/voice-chat/', 'app/deploy/probe.mjs')):
                sys.exit('语音代码或巡检缺失')
            for name in names:
                leaf = name.rsplit('/',1)[-1].lower()
                if (leaf.endswith(('.env','.csv')) or leaf == 'turnserver.conf' or '.sqlite' in leaf or
                        leaf.startswith(('.env','.local-config','smtp-address.json'))):
                    sys.exit('镜像不应含有私密文件')
            if os.environ['TEST_IMAGE'] in ('mahjong:2.0.5','mahjong:2.0.6'):
                for name in ('runtime', 'runtime-store', 'host-snapshot', 'monitor'):
                    if 'app/server/admin/'+name+'.js' not in names:
                        sys.exit('监控、语音或系统设置缺失 '+name)
                if any(name.startswith('app/deploy/monitor') or name.endswith('/snapshot.json') for name in names):
                    sys.exit('采集器或主机样本不应进入游戏镜像')
            if os.environ['TEST_IMAGE'] in ('mahjong:2.0.4','mahjong:2.0.5','mahjong:2.0.6'):
                for module in ['site','admin/site-audit','admin/announcements','admin/service-mode']:
                    if 'app/server/'+module+'.js' not in names:
                        sys.exit('公告或维护模块缺失 '+module)
                if b'siteUpdate' not in b' '.join(app.extractfile(path).read() for path in names
                        if path.startswith('app/public/') and not path.startswith('app/public/admin/') and path.endswith('.js')):
                    sys.exit('缺少游戏端公告或维护消息处理')
            if os.environ['TEST_IMAGE'] in ('mahjong:2.0.3','mahjong:2.0.4','mahjong:2.0.5','mahjong:2.0.6'):
                for module in ['job-audit','database','database-worker','database-store','mail','mail-store']:
                    if 'app/server/admin/'+module+'.js' not in names:
                        sys.exit('维护模块缺失 '+module)
                if any('/backups/' in name or name.endswith(('.eml','.tar.gz')) for name in names):
                    sys.exit('应用层发现备份或邮件文件')
            if os.environ['TEST_IMAGE'] in ('mahjong:2.0.2','mahjong:2.0.3','mahjong:2.0.4','mahjong:2.0.5','mahjong:2.0.6'):
                for module in ['operations','players','room-operations','games','games-index']:
                    if 'app/server/admin/'+module+'.js' not in names:
                        sys.exit('后台模块缺失 '+module)
                if b'roomDissolved' not in app.extractfile('app/public/app.js').read():
                    sys.exit('游戏端未接入后台通知')
print('通过：游戏层包含语音模块和巡检，未包含私密文件或 CSV')
PY
install='load container create start exec rename'
echo 'INVALID=caller' > "$work/account.env"
echo 'INVALID=caller' > "$work/voice.env"
check_case '游客模式不读取调用目录的配置，保留数据卷并通过健康检查' 成功 "$install" "$package"
TEST_RECOVERY=true check_case '新容器启动失败，恢复旧容器' 失败 'load container inspect create stop rename start rm rename start' "$package"
check_case '迁移参数传入脚本且无运行中容器时拒绝，不加载或替换镜像' 失败 'container' "$package" --migrate-data
TEST_OLD_MOUNT="bind $dir/data" check_case '原挂载目录丢失时不切回旧卷' 失败 'load container inspect' "$package"
mkdir -p "$dir/data/account"
check_case '空目录不会创建新库' 失败 'load container' "$package"
echo sample > "$dir/data/account/mahjong.sqlite"
TEST_OLD_MOUNT='volume mahjong-data' check_case '目录与命名卷冲突时拒绝静默切换' 失败 'load container inspect' "$package"
TEST_OLD_MOUNT="bind $work/data" check_case '拒绝换目录升级' 失败 'load container inspect' "$package"
TEST_BIND="$dir/data" TEST_OLD_MOUNT="bind $dir/data" check_case '升级沿用包所在目录的绑定挂载' 成功 \
  'load container inspect create inspect stop rename start exec rename rm' "$package"
TEST_BIND="$dir/data" check_case '重新安装时识别已有数据库' 成功 'load container create inspect start exec rename' "$package"
rm -- "$dir/data/account/mahjong.sqlite"
rmdir -- "$dir/data/account" "$dir/data"
printf 'VOICE_ENABLED=true\r\nVOICE_ORIGIN=https://mj.example.com\r\nVOICE_POLICY=auto\r\n' > "$dir/voice.env"
TEST_VOICE_FILE="$dir/voice.env" check_case '游客可单独启用语音' 成功 "$install" "$package"
printf 'SMTP_ENABLED=true\r\nSMTP_HOST=mail.linux.do\r\nSMTP_CONNECT_IP=auto\r\n' > "$dir/account.env"
TEST_ENV_FILE="$dir/account.env" TEST_VOICE_FILE="$dir/voice.env" \
  check_case '同一私有目录的账号和语音文件均生效' 成功 "$install" "$package"
echo 'DEBUG=sensitive-example' > "$dir/voice.env"
printf 'VOICE_ENABLED=false' > "$work/explicit voice.env"
MAHJONG_VOICE_ENV="$work/explicit voice.env" TEST_VOICE_FILE="$work/explicit voice.env" TEST_ENV_FILE="$dir/account.env" \
  check_case '语音显式路径优先且支持空格' 成功 "$install" "$package"
check_case '语音未知字段不进入容器' 失败 'load' "$package"
if grep -q 'sensitive-example' "$work/output" "$TEST_LOG"; then exit 1; fi
printf 'VOICE_POLICY=relay\nVOICE_POLICY=auto\n' > "$dir/voice.env"
check_case '禁止重复语音策略' 失败 'load' "$package"
echo 'VOICE_POLICY=unknown' > "$dir/voice.env"
check_case '拒绝错误语音策略' 失败 'load' "$package"
MAHJONG_VOICE_ENV="$work/missing.env" check_case '语音显式文件不存在时不回退' 失败 'load' "$package"
rm -f -- "$dir/voice.env"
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

# 只在脚本临时副本内改写固定目录和 stat 返回值，不读取开发机的系统配置。
if [[ $TEST_IMAGE == mahjong:2.0.5 || $TEST_IMAGE == mahjong:2.0.6 ]]; then
  {
    cat <<'MOCK'
stat() {
  if [[ $2 == %u:%a ]]; then echo 0:644
  elif [[ $2 == %u:%g:%a ]]; then echo 932:932:755
  else return 1; fi
}
MOCK
    sed "s|^monitor=/var/lib/mahjong-monitor$|monitor=\"$work/monitor\"|" "$project/deploy/run.sh"
  } > "$work/monitor-run.sh"
  mkdir "$work/monitor"
  mkdir -p "$dir/data/account"
  echo sample > "$dir/data/account/mahjong.sqlite"
  for mode in volume bind; do
    if [[ $mode == bind ]]; then
      export MAHJONG_PACKAGE_DIR="$dir" TEST_OLD_MOUNT="bind $dir/data" TEST_BIND="$dir/data"
      sequence='container inspect create inspect stop rename start exec rename rm'
    else
      export TEST_OLD_MOUNT='volume mahjong-data'
      sequence='container inspect create stop rename start exec rename rm'
    fi
    for state in missing disabled enabled unknown; do
      export TEST_MONITOR=disabled
      if [[ $state == missing ]]; then rm -f -- "$work/monitor.owner"
      else printf 'mahjong-monitor-v1 %s 932 932 %064d %064d\n' "$state" 0 1 > "$work/monitor.owner"; fi
      if [[ $state == enabled ]]; then export TEST_MONITOR="$work/monitor"; fi
      MAHJONG_ACCOUNT_ENV="$work/explicit config.env" MAHJONG_VOICE_ENV="$work/explicit voice.env" \
        TEST_ENV_FILE="$work/explicit config.env" TEST_VOICE_FILE="$work/explicit voice.env" \
        check_case "$mode 采集挂载 $state" 成功 "$sequence" "$work/monitor-run.sh" --local "${TEST_IMAGE#mahjong:}"
    done
  done
  unset MAHJONG_PACKAGE_DIR TEST_MONITOR TEST_OLD_MOUNT TEST_BIND
fi

# Exercise the alternate entry point with no access to real Docker or /etc.
export MAHJONG_ACCOUNT_ENV="$work/explicit config.env" MAHJONG_VOICE_ENV="$work/explicit voice.env"
{
  printf 'VOICE_ENABLED=true\nVOICE_POLICY=relay\nVOICE_ORIGIN=https://mj.example.com\n'
  printf 'VOICE_TURN_URLS=turn:turn.example.com:3478?transport=udp\nVOICE_TURN_SECRET=%032d\n' 0
} > "$MAHJONG_VOICE_ENV"
check_case 'Compose 单独加载语音文件' 成功 'compose compose' "$project/deploy/deploy.sh" mj.example.com check
echo 'VOICE_ENABLED=false' >> "$MAHJONG_VOICE_ENV"
check_case 'Compose 拒绝重复字段' 失败 'compose' "$project/deploy/deploy.sh" mj.example.com check
