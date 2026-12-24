# 川湘麻将管理后台 · 内部授权和登录

## v2.0.5 监控与设置权限

下列接口位于 `/api/admin/`。均使用独立后台会话及同源校验，自动读取不续期。游戏登录、游客身份与未完成初始化的账号均无权访问。

| 方法与路径 | 权限 | 用途 |
| --- | --- | --- |
| GET monitoring | 三种角色 | 整机、进程、连接及最近一小时异常汇总 |
| GET voice | 三种角色 | 部署能力、开关、策略、通话席位、房间和可选中转统计 |
| POST voice/toggle | 超级管理员 | 修改 `enabled` |
| GET settings | 超级管理员 | 读取完整设置、可选值及修订 |
| POST settings/save | 超级管理员 | 一次写入 `rounds, turnSeconds, matchEnabled, practiceEnabled, maintenanceMessage, maintenanceMinutes` |

两个写接口都要求 `X-Admin-Request: 1`、当前会话防伪令牌、对应的 `version` 和唯一 `requestId`。JSON 字段均为字符串，布尔值写成 0 或 1，维护预填可用空串清除。多余或缺失字段整单拒绝。版本独立递增。存储故障时仍须鉴权，只允许读取上述两份汇总。

成功操作分别记为 `voice_toggle`、`settings_save`。超级管理员可核对 `runtime.version`、变动字段和数值差异。分钟差异中 0 表示未设，维护说明只记是否变动。授权复核、修订、去重和日志在同一事务内完成。遇到 `runtime_conflict`、重复请求或未收到响应，先查询当前值与操作日志。出现 `voice_unavailable` 需检查部署配置。

## 首次启用

1. 用自己的游戏账号登录游戏，在好友页核对玩家编号。首次授权需由能操作服务器的维护人员本人完成。后台没有注册和权限申请入口。
2. 在运行游戏的服务器执行以下命令。仅在自己的终端查看临时码，勿截图、转发或写进配置文件。

   ```bash
   docker exec -it mahjong node server/admin/setup-code.js
   ```

3. 打开游戏同域名下的 `/admin/`，例如 `https://mj.yby6.com/admin/`。在向导中输入临时码和自己的游戏邮箱、密码。确认玩家编号、昵称、脱敏邮箱及超级管理员身份后提交。若身份不对，请取消。
4. 确认成功后重新登录后台。此后取码命令和网页向导都将关闭。超级管理员在“管理员授权”中按已有玩家的完整编号核对内部人员，选择角色和原因，复核后确认。离岗时及时撤权。

临时码为 32 位十六进制字符，有效期 10 分钟，连续 5 次验证错误后失效。验证成功后，确认期限为 2 分钟，且不超过原到期时间。取消、超时或服务重启后请重新执行取码命令。重新取码会作废之前的码和待确认资格。首次初始化完成后，重启仍保留名单。若授权记录异常，请先保护数据库并核查备份，不能再次取码覆盖原授权。

**仅游客模式**　未启用游戏账号服务时后台关闭，服务器无法取码。请按[账号配置](deployment.md#开启邮箱登录和战绩)启用并重启游戏服务，再按上述步骤操作。已有授权不会因切换游客模式被清除。

## 会话与权限

游戏和后台使用相同的邮箱密码，各自独立登录和退出。后台不接管游戏座位。后台空闲 30 分钟或登录满 12 小时需要重新登录，定时刷新不延长有效期。服务重启、重置账号密码会使旧后台会话失效。变更角色或撤权后，当事人的全部后台会话失效，重新授权仍需重新登录。系统禁止撤销或降级最后一位超级管理员。

| 后台操作 | 超级管理员 super | 普通管理员 admin | 只读管理员 viewer |
| --- | --- | --- | --- |
| 本人信息、概览、趋势、退出 | 允许 | 允许 | 允许 |
| 系统监控、语音汇总 | 允许 | 允许 | 允许 |
| 全服语音开关、查看和修改系统设置 | 允许 | 禁止 | 禁止 |
| 操作日志 | 全部 | 仅本人操作 | 禁止 |
| 名单、按编号核对、授权、改权、撤权 | 允许 | 禁止 | 禁止 |
| 脱敏玩家资料、房间公开状态、战绩与四家结算 | 允许 | 允许 | 允许 |
| 备注、处罚历史、纠正昵称、强制下线 | 允许 | 允许 | 禁止 |
| 限期封禁或解除、房间通知和解散 | 允许 | 允许 | 禁止 |
| 永久封禁或解除、导出脱敏 CSV | 允许 | 禁止 | 禁止 |
| 数据库检查、备份、计划、告警和历史 | 允许 | 禁止 | 禁止 |
| 邮件状态、巡检、测试、实收确认与统计 | 允许 | 禁止 | 禁止 |
| 已公开的全服公告、当前维护状态和清桌数量 | 允许 | 允许 | 允许 |
| 公告草稿、排期、历史、更正、撤回及发布 | 允许 | 允许 | 禁止 |
| 准备、改期、确认维护前备份、取消与重新开放 | 允许 | 禁止 | 禁止 |

取消待生效封禁与解除已生效封禁所需权限相同。本人和现任管理员仅可被备注。待生效或已封禁的玩家不可被授权。详见[玩家管理](admin-players.md)和[后台使用说明](admin-ui.md)。

## 公告与全服维护

公告和维护共用原后台会话。操作前核对当前版本，写入须带唯一 `requestId`，冲突后重新读取再确认。普通管理员可以发布维护预告，只有超级管理员能改变游戏准入。操作日志以公告编号和发布版号关联变更，普通管理员只能查看本人的操作，维护周期和备份详情仅超级管理员可查。

| `/api/admin/` 下的接口 | 内容 |
| --- | --- |
| `GET announcements`、`GET announcements/detail` | 可按 `kind`、`status` 和页码筛选，详情用 `id`。只读角色只能获得仍在展示的版本，不能获取草稿、未到时间的公告及其数量 |
| `POST announcements/save` | 提交 `id`、`version`、`title`、`body`、`kind` 和 `lobby`、`popup`、`table` 三个 0/1 标志。新建用空编号、版本 0 |
| `POST announcements/publish` | 指定编号与当前修订，`startAt`、`endAt` 为毫秒时间戳字符串。留空分别表示立即、无固定下架时间 |
| `POST announcements/unschedule`、`POST announcements/withdraw` | 按编号与修订取消排期或提前下架。已公开的旧版保留历史 |
| `GET serviceMode` | 查看当前状态、预计时间、清桌计数和可用操作。仅超级管理员可查关联的维护前备份 |
| `POST serviceMode/prepare`、`POST serviceMode/update` | 以当前版本、公开说明和预计恢复时间发起准备或更新提示。预计时间不自动开服 |
| `POST serviceMode/confirm`、`POST serviceMode/cancel`、`POST serviceMode/reopen` | 按版本确认本次备份、取消准备或手动恢复。首次确认和重试均要先清桌 |

## 接口核对

路径以 `/api/admin/` 为前缀。所有 POST 使用同源 JSON 请求，带 `X-Admin-Request: 1`。确认、取消、退出、授权还需要当前流程的 Cookie 和 `X-CSRF-Token`。仅用户主动刷新时可在 GET 同时传 `X-Admin-Activity: 1` 和防伪令牌。不要在地址栏、日志或浏览器持久存储中保存凭据。

| 请求 | 输入与返回要点 |
| --- | --- |
| `GET status` | `state` 为 `disabled`、`setup` 或 `login` |
| `POST setup/verify` | 提交字符串 `code`、`email`、`password`，返回核对用的 `user`、`csrf` 和毫秒时间戳 `expires` |
| `POST setup/confirm`、`POST setup/cancel` | 提交空对象，目标来自已验证的临时资格 |
| `POST login`、`GET me` | 登录提交 `email` 和 `password`，二者均返回带角色的 `user`、`csrf` 与当前过期时间 |
| `POST logout` | 提交空对象，只退出本次后台会话 |
| `GET overview`、`GET trends?days=7` | 实时概览与包含今天的 7 天或 30 天统计 |
| `GET admins?page=1`、`GET admins/lookup?uid=2` | 分页名单或单个匹配账号，均返回名单版本 `version`。未授权账号的角色为空 |
| `POST admins/change` | 字符串字段示例 `{"uid":"2","role":"viewer","version":"1","reason":"appointment"}`。撤权使用 `remove`。版本冲突须刷新后重新核对 |
| `GET audit?page=1&uid=2&action=change&result=success` | 可按人员、动作、结果和北京时间起止日期 `from`、`to`（含当日，格式 YYYY-MM-DD）过滤。翻页传入第一页的 `snapshot`，防止新记录挤占页首 |
| `GET players`、`GET players/detail` | 列表支持 `uid,name,status,ban,page`。详情传 `uid`，备注和处罚记录另查 `players/notes`、`players/bans` |
| `POST players/note`、`rename`、`disconnect`、`ban`、`unban` | 在 `players/` 下提交 `uid,version`。备注传 `text`，其余需 `reason`，改名另传 `name`，封禁传 `duration`，取消或解封传 `banId` |
| `GET rooms`、`GET rooms/detail` | 列表按 `code,mode,variant,status,abnormal,page` 筛选。打开详情带上房号 `code` 和实例 `instance` |
| `POST rooms/notify`、`POST rooms/dissolve` | 提交 `code,instance,version`，通知另传 `text`，解散另传 `reason` |
| `GET games`、`GET games/detail` | 用 `uid,from,to,variant,mode` 筛选。翻页保留 `snapshot`，详情另传 `id`。有补录进度时等待完成 |
| `POST games/export` | 保留原筛选、快照和 `total`，未用条件填空字符串。起止日期必填，最多 31 天、5,000 局，成功返回 CSV 文件 |

二期写操作及导出还需要有效后台会话、`X-CSRF-Token` 和唯一 `requestId`（建议 UUID）。请求体字段均用字符串。同一操作人的请求编号只能成功一次，断线后先查当前状态与日志。遇到版本冲突需重新核对，不能自动覆盖。

成功响应含 `ok:true`，分页使用 `items`、`total`、`page` 和 `pageSize`，每页 20 条。失败只返回 `error`。401 需重新验证，403 检查请求来源、权限及防伪令牌，409 核对当前状态或名单，429 等待限流解除，503 检查服务配置与数据库。

## v2.0.3 维护接口

仅在完成首次授权后启用。访问下表所有接口都需当前超级管理员会话。POST 复用二期的同源、防伪与请求编号约定。同一请求即使更换目标或重启也不得重复执行。任务已受理时，使用返回的编号查询最终结果。邮件操作限频时按 `Retry-After` 秒数等待。

| 接口 | 要点 |
| --- | --- |
| GET `database`、`database/jobs` | 状态与记录。记录按 `id,type,status,page,snapshot` 筛选，普通管理员概览没有备份提醒 |
| POST `database/check`、`database/backup` | 仅提交 `requestId`，异步检查或备份。无文件下载、路径或 SQL 参数 |
| POST `database/schedule` | 输入 `enabled`（1 或 0）、`time`、`retentionDays`、`version` 和请求编号，冲突后重新核对 |
| GET `mail`、`mail/events` | 汇总参数 `days` 为 1、7 或 30，事件支持 `id,from,to,purpose,status,page,snapshot` |
| POST `mail/check` | `mode` 为 normal 或 fresh，巡检不发信 |
| POST `mail/test` | `target` 为 self 时 `email` 传空字符串，custom 时填一个邮箱。只在请求体传入，严禁记录请求正文 |
| POST `mail/confirm` | 提交 `eventId`，仅测试发起者可以登记实收反馈 |

## 操作日志

人员字段 `actor` 和 `target` 是编号。超级管理员按编号查操作人或对象，普通管理员仅查自己作为操作人的事件。`actorType` 区分已验证账号 `account`、服务器命令 `system` 和未验证请求 `anonymous`。登录失败不归到被填写邮箱的账号。示例中的编号和时间仅用于演示。

```json
{"id":5,"at":1797820200000,"actorType":"account","actor":1,"target":2,"action":"change","result":"success","reason":"appointment","before":null,"after":"viewer","count":1}
```

| 字段 | 字典 |
| --- | --- |
| 动作 | `issue` 取码，`verify` 验证，`confirm` 确认，`cancel` 取消，`login` 登录，`logout` 退出，`change` 变更授权，`access` 其他受限访问 |
| 玩家操作 | `note` 备注，`rename` 改名，`disconnect` 强制下线，`ban` 封禁，`activate` 系统执行延后封禁，`unban` 取消或解除 |
| 房间与战绩 | `notify` 通知，`dissolve` 解散，`export` 导出 |
| 数据库维护 | `db_check` 检查，`db_backup` 备份，`db_schedule` 保存计划，`db_cleanup` 清理，`backup_alert` 备份告警 |
| 邮件管理 | `mail_check` 巡检，`mail_test` 测试发信，`mail_confirm` 人工确认收到 |
| 处置原因 | `inappropriate` 违规昵称，`security` 账号安全，`cheating` 作弊，`abuse` 辱骂，`disruption` 扰乱秩序，`appeal` 申诉，`stuck` 房间异常，`violation` 违规，`requested` 玩家请求，`other` 其他 |
| 封禁生效原因 | `settled` 结算，`dissolved` 房间解散，`recovered` 重启恢复 |
| 玩家与房间校验 | `player_changed` 玩家变化，`player_protected` 受保护账号，`player_banned` 受限账号，`stale` 房间变化，`empty_room` 无在线玩家，`too_long` 通知长度不符，`duplicate` 请求已处理 |
| 战绩校验 | `game_progress` 补录中，`game_conflict` 查询范围已变化，`export_limit` 导出范围不符 |
| 结果 | `success` 成功，`failure` 失败，`denied` 拒绝 |
| 成功原因 | `ok` 操作成功，`appointment` 任命，`transfer` 调岗，`departure` 离岗，`correction` 纠正 |
| 认证与权限 | `credentials` 验证失败，`expired` 临时资格失效，`unauthorized` 未登录或会话失效，`forbidden` 无权限，`origin` 来源不符，`csrf` 请求校验失败 |
| 其他原因 | `closed` 初始化关闭，`conflict` 版本冲突，`last_super` 需保留超管，`invalid` 参数或格式错误，`missing` 未找到，`rate_limit` 超限，`unavailable` 服务异常 |

同一时间窗口内的重复限流拒绝合并计数，`count` 表示该行涵盖的次数。审计不记录原始请求、完整邮箱、密码、验证码、临时码、会话凭据、配置密钥、牌局内容或通话内容。授权和成功审计在同一事务保存，记录失败时授权操作整体回滚。

超级管理员可用 `jobId` 关联维护事件，`phase` 区分受理（accepted）和完成（completed）。受理成功只表示已登记。系统调度使用 system 身份，人工操作记录账号编号。已降级的普通管理员只能看到本人事件的基本信息。投递结果未知时先核对收件箱，系统不会自动重投。

二期处置与成功日志一并提交。按动作展示 `duration`（天，0 为永久）、`roomCode` 和 `round`，或导出日期 `from,to` 和数量 `rows`。通知正文、备注内容和新昵称不进入日志。`delivered` 记录服务端发送的连接数或导出交付量，空值表示未知，无法证明对方已阅读或保存。
