#!/usr/bin/env bash
# 在项目根目录执行。把构建输入复制至临时目录并显式改写路径，不给生产安装器增加路径覆盖开关。
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
root=$PWD
mkdir -p .tmp
work=$(mktemp -d "$root/.tmp/monitor.XXXXXXXX")
export testroot=$work
[[ $work == "$root"/.tmp/monitor.???????? && -d $work && ! -L $work ]]
trap 'cd "$root"; find "$work" -depth -delete' EXIT
export bin=$work/bin
package="$work/package with spaces"
export data=$work/var/lib/mahjong-monitor
export unit=$work/etc/systemd/system/mahjong-monitor
export program=$work/usr/local/bin/mahjong-monitor
mkdir -p "$bin" "$work"/{var/lib,etc/systemd/system,run/systemd/system,usr/local/bin,sbin,proc,sys/class/net/{eth0,br-1,docker0,eth1}/statistics} "$package"
printf '#!/bin/sh\nexit 1\n' > "$work/sbin/nologin"
chmod +x "$work/sbin/nologin"
for file in install.sh.in monitor-install.sh.in monitor.sh run.sh; do
  sed -E "s@/(var/lib|etc/systemd|run/systemd|usr/local/bin|sbin/nologin|proc/|sys/class)@$work/\1@g" \
    "deploy/$file" > "$work/$file"
done
py=python3
if ! python3 -V >/dev/null 2>&1; then py=python; fi
"$py" -X utf8 - "$work" <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, "deploy")
import pack
d=pack.DEPLOY=Path(sys.argv[1])
(d/"image").write_bytes(b"tiny")
package=d/"package with spaces"
pack.write_installer(d/"image",package/"test.run","2.0.5","amd64")
# CentOS 7 Bash 4.2 在 $(cat <<'EOF' ...) 里会合并反斜杠续行。
# 新版 Bash 的兼容选项不复现该解析差异，在小包上模拟这个读入步骤。
source=(package/"test.run").read_bytes()
prefix,body=source.split(b"<<'MAHJONG_MONITOR_EOF'\n",1)
payload,suffix=body.split(b"\nMAHJONG_MONITOR_EOF\n",1)
continued=b"\\\n"
assert continued in payload
if b"$(" in prefix.splitlines()[-1]:
    body=payload.replace(continued,b"")+b"\nMAHJONG_MONITOR_EOF\n"+suffix
(package/"bash42.run").write_bytes(prefix+b"<<'MAHJONG_MONITOR_EOF'\n"+body)
(package/"changed.run").write_bytes(source.replace(payload,b"!"+payload[1:],1))
template=d/"monitor-install.sh.in"
template.write_bytes(template.read_bytes().replace(b"required curl",b"required missing_test_dependency"))
pack.write_installer(d/"image",d/"package with spaces"/"missing.run","2.0.5","amd64")
PY
run="$package/test.run"
config="$package/monitor/monitor.env"
snapshot="$data/snapshot.json"
cat > "$bin/mock" <<'MOCK'
#!/usr/bin/env bash
set -eu
work=$testroot
case ${0##*/} in
  uname) echo x86_64 ;;
  flock) [[ -z ${LOCKED:-} ]] ;;
  getent)
    [[ -f $work/user ]] || exit 2
    if [[ $1 == group ]]; then echo 'mahjong-monitor:x:932:'; exit 0; fi
    echo "mahjong-monitor:x:932:932::$data:$work/sbin/nologin" ;;
  id)
    if [[ $# == 1 ]]; then echo 0
    elif [[ $1 == -G && -n ${BAD_GROUP:-} ]]; then echo '932 120'
    else echo 932; fi ;;
  useradd)
    [[ $* == "--system --user-group --no-create-home --home-dir $data --shell $work/sbin/nologin mahjong-monitor" ]]
    touch "$work/user" ;;
  userdel) [[ $1 == mahjong-monitor ]]; rm "$work/user" ;;
  groupdel) exit 1 ;;
  systemctl)
    echo "$*" >> "$work/events"
    case "$1" in
      show) echo LoadState=not-found ;;
      start) if [[ $2 == *.service ]]; then
        # 从经过检查的 unit 取两项设置，不执行配置文件。
        line=$(grep '^Environment=' "$unit.service")
        left=${line%% *}; export "${left#Environment=}" "${line#* }"
        bash "$program"
      fi ;;
      enable|stop|disable|daemon-reload|is-active|is-enabled) ;;
      *) exit 1 ;;
    esac ;;
  install)
    if [[ $1 == -d ]]; then
      [[ $* == "-d -m 0755 -o 932 -g 932 $data" ]]
      mkdir "$data"
    else /usr/bin/install "$@"; fi ;;
  stat)
    case "$2:$3" in
      "%u:%a:$data/snapshot.json") echo 932:644 ;;
      "%u:%a:"*/monitor) echo 0:700 ;;
      "%u:%a:"*) echo 0:644 ;;
      "%a:"*/monitor.env) echo 600 ;;
      "%u:%g:%a:$data") echo 932:932:755 ;;
      "%u:$data"/*) echo 932 ;;
      *) /usr/bin/stat "$@" ;;
    esac ;;
  docker)
    case $1 in
      ps) echo fake-id ;;
      inspect) [[ $* == *".Source "* && $* == *"$data"* ]]; echo "${IN_USE:-}" ;;
      *) echo "unexpected docker $*" >&2; exit 1 ;;
    esac ;;
  df)
    [[ $* == '-Pk /' ]]
    if [[ -n ${SLOW_DF:-} ]]; then sleep 4; fi
    printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/private 2000 100 1800 5%% /\n' ;;
  curl)
    [[ $1 == -q && $* == *"--noproxy * --proto =http --max-redirs 0 --connect-timeout 1 --max-time 2 --max-filesize 262144"* &&
       $* != *--location* && ${!#} == http://127.0.0.1:9641/metrics ]] || exit 42
    echo called >> "$work/curl.events"
    cat "$work/metrics"
    printf '\n%s\n' "${HTTP:-200}"
    exit "${CURL_RESULT:-0}" ;;
  mv)
    if [[ -n ${NO_WRITE:-} && ${!#} == snapshot.json ]]; then exit 1; fi
    /usr/bin/mv "$@" ;;
esac
MOCK
for command in uname flock id getent useradd userdel groupdel systemctl install stat docker df curl mv; do
  cp "$bin/mock" "$bin/$command"
  chmod +x "$bin/$command"
done
export PATH="$bin:$PATH"
for command in systemctl useradd userdel groupdel docker curl; do [[ $(command -v "$command") == "$bin/$command" ]]; done
cd "$work"
no() {
  if "$@" > "$work/refusal" 2>&1; then echo "本应拒绝 $*" >&2; exit 1; fi
}
assert() {
  node --input-type=module -e "import fs from 'node:fs';import assert from 'node:assert/strict';
    const json=fs.readFileSync('var/lib/mahjong-monitor/snapshot.json','utf8');
    const {version,sampledAt,host:h,turn:t}=JSON.parse(json);
    assert.equal(version,1); assert(Math.abs(sampledAt-Date.now())<30000);
    assert(!/private|eth[0-9]|127\\.0|username|secret|\\/var|\\/proc|\\/dev/.test(json));$1"
}
write_counters() {
  echo "$1.00 100" > proc/uptime
  echo "0.00 1.50 0.81 1/100 2034" > proc/loadavg
  echo "cpu  $2 20 30 $3 $4 10 20 0 11 20" > proc/stat
  printf 'cpu0  120\ncpu1  12\nbtime %s\n' "${7:-1700000000}" >> proc/stat
  printf 'MemTotal: 1024 kB\nMemFree: 60 kB\nMemAvailable: 80 kB\n' > proc/meminfo
  for nic in eth0 eth1 docker0 br-1; do
    echo "$5" > "sys/class/net/$nic/statistics/rx_bytes"
    echo "$6" > "sys/class/net/$nic/statistics/tx_bytes"
  done
}
sample() { MONITOR_INTERFACE=${NIC-eth0} MONITOR_COTURN=${TURN:-0} bash "$program"; }
write_counters 100 10 100 10 1000 1000
bash "$package/bash42.run" --check
no bash "$package/changed.run" --check
grep -q '主机采集组件校验失败' "$work/refusal"
echo '通过：模拟 Bash 4.2 续行解析，完好组件通过，改动一个字节时拒绝'
bash "$run" --check
no bash "$run" --install-monitor --check-monitor
no bash "$run" --check-monitor
echo unrelated > "$program"
no bash "$run" --install-monitor
[[ $(cat "$program") == unrelated ]]
rm "$program"
bash "$run" --install-monitor
[[ ! -f curl.events ]]
grep -Fxq 'User=mahjong-monitor' "$unit.service"
grep -Fxq 'TimeoutStartSec=8s' "$unit.service"
grep -Fxq 'OnUnitActiveSec=10s' "$unit.timer"
assert 'assert(h.cpuPercent===null && h.network==="waiting" && h.rxBps===null && t.status==="off")'
write_counters 110 35 160 25 1700 1400
sample
assert 'assert.deepEqual(h,{cpuPercent:25,cores:2,memoryTotal:1048576,memoryAvailable:81920,load1:0,load5:1.5,load15:0.81,diskTotal:2048000,diskAvailable:1843200,rxBps:70,txBps:40,uptimeSeconds:110,network:"ok"})'
write_counters 120 50 160 25 100 100
sed -i '/MemAvailable/d' proc/meminfo
sample
assert 'assert(h.network==="waiting" && h.memoryAvailable===null && h.cpuPercent===100)'
write_counters 130 55 165 25 100 100
NIC=eth1 sample
assert 'assert(h.rxBps===null && h.cpuPercent===50)'
write_counters 140 55 175 25 100 100
NIC=eth1 sample
assert 'assert(h.rxBps===0 && h.txBps===0 && h.cpuPercent===0)'
write_counters 150 55 185 25 200 200 1700000130
NIC=eth1 sample
assert 'assert(h.cpuPercent===null && h.network==="waiting")'
write_counters 250 95 185 25 300 300 1700000130
NIC=eth1 sample
assert 'assert(h.cpuPercent===null && h.network==="waiting")'
NIC='' sample
assert 'assert(h.network==="unset")'
before=$(sha256sum "$snapshot")
LOCKED=1 sample
NO_WRITE=1 no sample
SLOW_DF=1 no timeout 1 bash "$program"
[[ $(sha256sum "$snapshot") == "$before" ]]
echo '通过：首样本、整机 CPU、两核、单位、网卡差分、倒退、过期、重启、并发与写入失败'
bash "$run" --check-monitor
cp "$config" original
for val in docker0 br-1 'test$(touch injected)' 'eth0;echo'; do
  printf 'MONITOR_INTERFACE=%s\nMONITOR_COTURN=0\n' "$val" > "$config"
  no bash "$run" --install-monitor
done
[[ ! -e injected ]]
cp original "$config"
echo 'MONITOR_COTURN=1' >> "$config"
no bash "$run" --install-monitor
sed 's/COTURN=0/COTURN=1/' original > "$config"
no bash "$run" --check-monitor
no bash "$package/missing.run" --install-monitor
grep -q missing_test_dependency "$work/refusal"
cp "$config" expected
cat > metrics <<'EOF'
# TYPE turn_total_traffic_rcvb counter
turn_total_traffic_rcvb 1000
turn_total_traffic_sentb 2000
turn_total_traffic_peer_rcvb 1200
turn_traffic_sentb{realm="private"} 800
turn_total_traffic_rcvb{username="secret"} 900
EOF
bash "$run" --install-monitor
cmp "$config" expected
assert 'assert(t.status==="ok" && t.receivedBytes===1000 && t.sentBytes===2000)'
export TURN=1
printf 'turn_total_traffic_rcvb 0\nturn_total_traffic_sentb 0\n' > metrics
sample
assert 'assert(t.status==="reset" && t.receivedBytes===0 && t.sentBytes===0)'
sample
assert 'assert(t.status==="ok" && t.receivedBytes===0 && t.sentBytes===0)'
HTTP=302 sample
assert 'assert(t.status==="error" && t.receivedBytes===null)'
CURL_RESULT=28 sample
assert 'assert(t.status==="error" && h.memoryTotal===1048576)'
echo 'turn_total_traffic_rcvb 99' >> metrics
sample
assert 'assert(t.status==="error")'
for bad in '-2' '3.2' 'NaN' 'inf' '1e999' '9007199254740992' ''; do
  printf 'turn_total_traffic_rcvb 42\nturn_total_traffic_sentb %s\n' "$bad" > metrics
  sample
  assert 'assert(t.status==="error" && t.sentBytes===null)'
done
head -c 300000 /dev/zero | tr '\000' Y > metrics
sample
assert 'assert(t.status==="error" && h.cores===2)'
echo '通过：中转只读固定端点，已结束会话收发、计数重置、零值、重复、非法、超限、重定向、超时及主机独立性'
bash "$run" --check-monitor
BAD_GROUP=1 no bash "$run" --install-monitor
echo extra >> "$unit.timer"
no bash "$run" --remove-monitor
sed -i '$d' "$unit.timer"
bash "$run" --disable-monitor
no bash "$run" --check-monitor
IN_USE=used no bash "$run" --remove-monitor
[[ -f $program ]]
touch "$data/unrelated"
no bash "$run" --remove-monitor
rm "$data/unrelated"
bash "$run" --remove-monitor
bash "$run" --remove-monitor
cmp "$config" expected
[[ ! -e $program && ! -e $unit.service && ! -e $data && ! -e $data.owner && ! -e user ]]
echo '通过：重复安装、保留配置、拒绝接管、停用、占用拒绝卸载、解除挂载后清理'
