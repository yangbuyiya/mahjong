#!/usr/bin/env bash
# mahjong-monitor v1
# 单次采集由 systemd 定时调度。只保留一份差分基线和一份只读快照。
set -euo pipefail
export LC_ALL=C
umask 077
cd /var/lib/mahjong-monitor
exec 9<.
flock -n 9 || exit 0
sample=$(mktemp .sample.XXXXXXXX)
trap 'rm -f -- "$sample" "$sample.state"' EXIT
trap 'exit 1' INT TERM HUP

turn_counters() {
  # 禁止读取 curlrc、代理、重定向。老版 curl 对无 Content-Length 的响应不能单靠 --max-filesize 限制。
  curl -q --silent --fail --noproxy '*' --proto '=http' --max-redirs 0 \
    --connect-timeout 1 --max-time 2 --max-filesize 262144 --write-out '\n%{http_code}\n' \
    http://127.0.0.1:9641/metrics | head -c 262145 | awk '
    function bytes(s) { return s ~ /^[0-9]+([.]0+)?$/ && s+0 <= 9007199254740991 }
    { size += length($0)+1 }
    $1=="turn_total_traffic_rcvb" { nr++; if(NF==2 && bytes($2)) rx=$2 }
    $1=="turn_total_traffic_sentb" { nt++; if(NF==2 && bytes($2)) tx=$2 }
    END {
      if(size>262144 || $0!="200" || nr!=1 || nt!=1 || rx=="" || tx=="") exit 1
      printf "ok %.0f %.0f\n", rx, tx
    }'
}

# 所有可选项独立降级。原始指标和接口名均不写入快照。
turn=off
if [[ ${MONITOR_COTURN:-0} == 1 ]]; then
  turn=$(turn_counters) || turn=error
fi
nic=${MONITOR_INTERFACE:-}
net=unset
if [[ -n $nic ]]; then
  net=error
  if [[ $nic =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$ && ! $nic =~ ^(lo$|docker|veth|br-) &&
        ! -e /sys/class/net/$nic/bridge ]]; then
    base=/sys/class/net/$nic/statistics
    if read -r rx < "$base/rx_bytes" && read -r tx < "$base/tx_bytes"; then
      net="$(printf '%s' "$nic" | cksum | cut -d ' ' -f1) $rx $tx"
    fi
  fi
fi
{
  printf 'turn %s\nnet %s\n' "$turn" "$net"
  if [[ -f .baseline && ! -L .baseline ]]; then head -c 1024 .baseline; fi
  awk 'NR==1 { print "uptime", $1 }' /proc/uptime || :
  awk 'NR==1 { print "load", $1, $2, $3 }' /proc/loadavg || :
  awk '/^cpu / || /^cpu[0-9]+ / || /^btime /' /proc/stat || :
  awk '/^Mem(Total|Available):/' /proc/meminfo || :
  df -Pk / | awk 'NR==2 {print "disk", $2, $4}' || :
} 2>/dev/null | awk -v stamp="$(date +%s%3N)" -v state="$sample.state" '
  function valid(n) {return n ~ /^[0-9]+([.][0-9]+)?$/ && n+0<=9007199254740991}
  function integer(n) {return valid(n) ? sprintf("%.0f",n) : "null"}
  function decimal(n) {return valid(n) ? sprintf("%.2f",n) : "null"}
  function kib(n) {return valid(n) ? sprintf("%.0f",n*1024) : "null"}
  $1=="turn" {turn=$2; received=$3; sent=$4}
  $1=="net" {nic=$2; rx=$3; tx=$4}
  $1=="btime" {boot=$2}
  $1=="uptime" {up=$2}
  $1=="load" {l1=$2; l5=$3; l15=$4}
  $1=="MemTotal:" && $3=="kB" {mem=$2}
  $1=="MemAvailable:" && $3=="kB" {avail=$2}
  $1=="disk" {disk=$2; free=$3}
  $1~/^cpu[0-9]+$/ {cores++}
  $1=="cpu" && NF>=9 {for(i=1;i<=8;i++) cpu[i]=$(i+1)}
  $1=="prev" && NF==18 {
    pboot=$2; pup=$3; pnic=$4; prx=$5; ptx=$6; prec=$7; psent=$8; pcores=$9
    for(i=1;i<=8;i++) prev[i]=$(i+9)
    pstamp=$18
  }
  END {
    if(!valid(stamp)) exit 1
    dt=up-pup
    same=valid(up) && valid(pup) && dt>0 && dt<=30 && valid(boot) && boot==pboot &&
      valid(pstamp) && stamp>pstamp && stamp-pstamp<=30000
    cpuPct="null"; ok=same && cores>0 && cores==pcores
    for(i=1;i<=8;i++) {
      if(!valid(cpu[i]) || !valid(prev[i]) || cpu[i]<prev[i]) ok=0
      d=cpu[i]-prev[i]; total+=d
      if(i!=4 && i!=5) busy+=d
    }
    if(ok && total>0) cpuPct=sprintf("%.2f",100*busy/total)
    network=(nic=="unset" ? "unset" : "error"); rb=tb="null"
    if(valid(nic) && valid(rx) && valid(tx)) {
      network="waiting"
      if(same && nic==pnic && valid(prx) && valid(ptx) && rx>=prx && tx>=ptx) {
        network="ok"; rb=sprintf("%.2f",(rx-prx)/dt); tb=sprintf("%.2f",(tx-ptx)/dt)
      }
    }
    if(turn=="ok" && valid(prec) && valid(psent) && (received<prec || sent<psent)) turn="reset"
    if(turn=="error") {lastRx=prec;lastTx=psent} else {lastRx=received;lastTx=sent}
    printf "prev %s %s %s %s %s %s %s %s",integer(boot),decimal(up),integer(nic),integer(rx),integer(tx),integer(lastRx),integer(lastTx),integer(cores) >state
    for(i=1;i<=8;i++) printf " %s",integer(cpu[i]) >state
    print " " stamp >state
    if(valid(mem) && avail>mem) avail=""
    if(valid(disk) && free>disk) free=""
    printf "{\"version\":1,\"sampledAt\":%s,\"host\":{\"cpuPercent\":%s,\"cores\":%s,",stamp,cpuPct,integer(cores)
    printf "\"memoryTotal\":%s,\"memoryAvailable\":%s,\"load1\":%s,\"load5\":%s,\"load15\":%s,",kib(mem),kib(avail),decimal(l1),decimal(l5),decimal(l15)
    printf "\"diskTotal\":%s,\"diskAvailable\":%s,\"rxBps\":%s,\"txBps\":%s,",kib(disk),kib(free),rb,tb
    printf "\"uptimeSeconds\":%s,\"network\":\"%s\"},",integer(up),network
    printf "\"turn\":{\"status\":\"%s\",\"receivedBytes\":%s,\"sentBytes\":%s}}\n",turn,integer(received),integer(sent)
  }' > "$sample"
chmod 0644 "$sample"
mv -fT -- "$sample.state" .baseline
mv -fT -- "$sample" snapshot.json
