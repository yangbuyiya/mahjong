# v2.0.3 与 v2.0.4 隔离恢复

**版本边界**　v2.0.3 及之前的版本不识别服务维护状态。对 v2.0.4 的数据库和「维护前」副本，使用 v2.0.4 的工具与镜像。首次升级旧库或回退旧版时，在代理层先隔离玩家流量，直到核查完毕。旧库没有维护记录时，v2.0.4 会按正常开放启动。

维护前在线副本记录的是准备阶段，包含备份任务自身。工具在隔离目标中取消未完成任务、废止旧确认并保留周期和限制。已正式维护时另存的数据库仍保持正式维护。核对备份时点、最新结算、角色权限、公告时段和计划后，由超级管理员决定取消准备、重新确认备份或手动恢复开放。重启、到达预计时间或历史任务成功均不会自动开放。

恢复会把账号、好友、封禁、牌局和战绩退回所选备份的时间点。**全程保留原数据库、同批日志、原安装包及独立保存的配置。** 先决定要恢复的时间点，记录备份来源、任务号、大小、校验值及预计丢失的变更。优先使用空桌时的可信备份。网页没有上传、下载、执行 SQL 或恢复入口。

以下步骤由维护人员在 Linux 的 Docker 主机执行。准备副本只用已经加载的兼容镜像，禁止接入对外网络、发布端口、传入生产账号配置或启动游戏。命令使用 Bash，在同一终端依次执行。每个步骤失败都要停下核对，另选全新空目录或新卷重试。原库和当前生产挂载均不能用作这里的输入或输出。

## 一、确定来源并隔离解包

[停服备份和完整迁移](deployment.md#备份和恢复)的目录层级不同。先核对来源及已有的可信校验值，确认归档内没有绝对路径、上级目录跳转、软硬链接或设备文件。只处理自己生成并确认可信的备份。备份含会话、账号及隐藏牌面，工作目录要限制权限。预留解包、副本和 WAL 合并空间。以下命令在部署目录下建立独立工作区，避开现有 `data/`。

```bash
set -euo pipefail
umask 077
image=mahjong:2.0.4
docker image inspect "$image" --format '{{.Id}}'
work=$(mktemp -d "$(pwd -P)/.restore-XXXXXXXX")
mkdir "$work/input"
source_dir="$work/input/account"
printf '隔离工作目录 %s\n' "$work"
```

下列三种来源**只选一种**。替换示例文件名。用同一批文件，绝不从正在写入的生产库直接抽取主文件。

### 后台在线单文件

只使用后台已通过校验且确认可用的独立 `.sqlite`。从受保护的备份存放位置取该文件，核对任务编号和已有指纹。放进空目录并改名为 `mahjong.sqlite`，不添加任何 WAL 或共享内存文件。

```bash
snapshot=/secure/任务编号.sqlite
test -f "$snapshot" && test ! -L "$snapshot" || exit 1
sha256sum -- "$snapshot"
install -d -o 1000 -g 1000 -m 0700 "$source_dir"
install -o 1000 -g 1000 -m 0600 "$snapshot" "$source_dir/mahjong.sqlite"
```

### 日常停服目录包

归档根为 `./mahjong.sqlite`，包括停服时存在的同批 `-wal`、`-shm`。v2.0.3 的日常归档排除 `./backups/`，既有在线副本需另存。

```bash
archive=/secure/mahjong-停服时间.tar.gz
tar -tzf "$archive"
mkdir "$source_dir"
tar --numeric-owner -xzpf "$archive" -C "$source_dir"
```

### 完整迁移包

`before-data-*.tar.gz` 归档整个 `/data`，根下有 `./account/mahjong.sqlite`。解到隔离根，保留旧 `account/backups/`、网络缓存和其他文件以备独立核查。不要把旧备份目录连同临时产物重新挂入新库。一次性同版本迁移继续使用[迁移流程](deployment.md#将现有命名卷迁到主机目录)，这里针对历史副本恢复。

```bash
archive=/secure/before-data-迁移时间.tar.gz
tar -tzf "$archive"
tar --numeric-owner -xzpf "$archive" -C "$work/input"
```

三种来源都应满足下列检查。容器内的运行用户为 `1000:1000`，应能读取源目录和主库。出现命名、属主或权限异常时，只在隔离解包区核对原因，勿改动原备份或生产目录。

```bash
test -d "$source_dir"
test ! -L "$source_dir"
test -s "$source_dir/mahjong.sqlite"
test -z "$(find "$source_dir" -type l -print -quit)"
```

## 二、为副本选择全新目标

下列两种挂载**只选一种**，与正式部署的挂载方式一致。目标必须为空，不能预建 `account/`。

**同目录挂载**在工作区建立全新的数据根，正式切换前不占用安装包旁的 `data/`。

```bash
install -d -o 1000 -g 1000 -m 0700 "$work/new-data"
destination="type=bind,src=$work/new-data,dst=/restore"
```

**命名卷**由 Docker 创建独立新卷，记录新卷名。仅在空白新卷上设置属主与权限。

```bash
new_volume=$(docker volume create)
test -n "$new_volume"
printf '验证用新卷 %s\n' "$new_volume"
destination="type=volume,src=$new_volume,dst=/restore,volume-nocopy"
docker run --rm --pull=never --network none --read-only --user 0:0 \
  --mount "$destination" "$image" sh -ec '
    test -z "$(ls -A /restore)"
    chown 1000:1000 /restore
    chmod 0700 /restore'
```

## 三、停用旧任务并验证

[离线副本工具](../server/admin/restore-copy.js)仅接受 `--prepare-copy`。下列命令将解包区的 `account/` 只读挂到 `/source`，新数据根挂到 `/restore`。使用镜像默认的非 root 用户，不启动应用，不连接 SMTP。

```bash
docker run --rm --pull=never --network none --read-only \
  --mount "type=bind,src=$source_dir,dst=/source,readonly" \
  --mount "$destination" "$image" node server/admin/restore-copy.js --prepare-copy
```

只有通过结构、完整性、外键和事务检查并完成 WAL 合并后，工具才发布 `/restore/account/mahjong.sqlite`。只读取主文件和同批 WAL，SQLite 在临时目标重建共享内存索引。旧网络缓存、备份文件、配置及其他内容留在隔离源。目标中的历史文件记录不再表示本机有可用副本。

| 影响范围 | 副本处理 |
| --- | --- |
| 账号与授权 | 保留账号密码校验数据、管理员角色、封禁、好友、战绩及原有审计。清除账号会话、后台会话和初始化码，解除旧进程绑定。已初始化的后台仍需原有超级管理员登录。 |
| 牌局 | 保留快照和结算标记，为真人座位更换凭据摘要。登录玩家可重新登录同一账号接手。游客的旧浏览器凭据失效，无法接回旧座位。启动应用后可能恢复倒计时和电脑代打。 |
| 备份与提醒 | 停用计划，保留原时间和保留天数。取消副本中的未完成任务，包括在线备份捕获到的自身任务。封存历史失败的待通知状态，避免恢复触发旧提醒。历史告警仍可能显示，封存不代表已投递。 |
| 服务维护 | v2.0.4 保留阶段、周期及操作历史，废止尚未完成的确认。不会重用旧任务开启维护。 |
| 邮件 | 未开始的操作和中断巡检记为中断，可能已提交的发送记为未知，不自动重发。模板、邮箱凭据和站点配置仍由运维独立管理。 |

再用隔离容器核对汇总，分别与备份时间点的账号、角色、处罚、好友、牌局、战绩数对照。以下命令只列数量。旧版没有计划或邮件表时跳过该类核对。禁止把业务内容或邮箱明文贴到验收记录。

```bash
docker run --rm --pull=never --network none --read-only -i \
  --mount "$destination" "$image" node --input-type=module <<'NODE'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
const db = new DatabaseSync('/restore/account/mahjong.sqlite', {readOnly:true})
try {
  db.exec('PRAGMA trusted_schema=OFF')
  assert.equal(db.prepare('PRAGMA integrity_check(1)').get().integrity_check, 'ok')
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
  for (const table of ['accounts','admin_roles','admin_player_bans','friend_pairs',
    'game_rooms','game_seats','game_snapshots','game_settlements','history']) {
    console.log(table, db.prepare('SELECT COUNT(*) n FROM '+table).get().n)
  }
  for (const table of ['account_sessions','admin_sessions','admin_setup']) {
    assert.equal(db.prepare('SELECT 1 FROM '+table+' LIMIT 1').get(), undefined)
  }
  for (const [table, condition] of [
    ['admin_backup_policy', 'enabled<>0'],
    ['admin_db_jobs', "status IN ('pending','running')"],
    ['admin_db_alerts', 'registered=0'],
    ['admin_service_attempts', 'ended_at IS NULL'],
    ['admin_mail_events', "status IN ('queued','running')"]
  ]) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      assert.equal(db.prepare('SELECT 1 FROM '+table+' WHERE '+condition+' LIMIT 1').get(), undefined)
    }
  }
  console.log('副本检查通过')
} finally { db.close() }
NODE
```

## 四、切换、业务核对与回退

1. **先隔离流量。** 关闭入口，等待当前玩家离桌和维护任务结束。记录原容器、镜像、挂载和配置位置，另存切换前的停服备份。按[停服命令](deployment.md#备份和恢复)备份时注意示例会自动重启原容器，正式切换前必须重新停服并确认原实例不会自动重启。原挂载单独保留。
2. **复核时间差。** 逐项核查备份后发生的密码变更、角色授予或撤销、封禁、重置与战绩。还原旧快照可能重新启用旧密码和旧角色。不能由清除会话代替账号安全核查。依照业务授权处理差异、轮换受影响的密码及外部密钥，再开放对应访问。恢复演练不接入正式发信、域名或转发服务。若要启动游戏演练，另制一次性副本，保持离线，避免代打和结算改变待切换数据。
3. **只挂载已验证的目标。** 同目录方式先将原 `data/` 完整另存到同盘独立路径，确认原位置空出，再将已通过检查的 `new-data/` 放到安装包旁并命名为 `data/`。保持 `MAHJONG_DATA_VOLUME` 未设置。命名卷方式保留旧卷，确认没有会冲突的同目录 `data/`，设置 `export MAHJONG_DATA_VOLUME="$new_volume"`，后续升级沿用并持久记录此卷名。使用兼容的原部署流程和单独核准的账号、语音配置启动。切换期间保持入口与出站邮件隔离。切勿同时开放原库和恢复库。
4. **先核查，再开放。** 核对实际挂载、健康检查、授权、处罚、旧会话失效、牌局及结算标记。确认自动计划关闭、没有旧邮件待发。通过后再恢复流量和出站网络。在获授权的测试收件箱核对[巡检与投递](admin-mail.md)，创建并核实一份新的在线备份，再由超级管理员决定是否重新开启计划。
5. **异常时退回原挂载。** 保持隔离，先停新实例，保留失败副本和日志。恢复此前记录的原目录或原卷名、原镜像及对应配置，检查实际挂载后只启动原实例。若新库已产生业务写入，先核对切换后的差异并取得处理决定，不能直接混合两份数据库、拼接 WAL 或把整库切回当作无损操作。

隔离工具和数据库检查不能证明真实 Docker 权限、反向代理、手机接回及收件箱送达。实机结果需在授权环境单独记录。
