# 对局通信约定

同源 /ws，JSON，座位 0..3，牌值 0..26 依次为一到九万、筒、条，花色 0..2。牌值 27 为红中。所有时间为毫秒。

## 管理员操作提示

后台使用独立的 [HTTP 接口](admin-access.md)。游戏端通过已有连接接收以下服务端消息，均以纯文本展示，无须客户端确认。

| 消息 | 游戏端处理 |
| --- | --- |
| `{type:"playerNotice",status,message}` | `pending` 只允许继续当前局，`cancelled` 取消待生效封禁，均保留牌桌和语音。`active` 封禁已生效，`disconnected` 强制下线，清除本地座位凭据、退出语音并回大厅 |
| `{type:"roomNotice",code,round,text}` | 本房本局在线玩家收到最多 120 字的通知，同房每 10 秒至多一条。显示提示，不打断操作 |
| `{type:"roomDissolved",code,round}` | 退出通话、关闭局内操作并跟随后续大厅状态。未结算局作废，已结算成绩保留。原席不能再接回 |

房间提示只对当前房号和局次有效。待生效处罚允许有资格的原席重连或换端，禁止加入新局。结算或销房时生效，到期或解除后需重新登录。强制下线保留正常掉线保座规则。游戏心跳的往返延迟独立于语音链路，未知时显示未测。

## 全服公告与维护同步

v2.0.4 的 `welcome.site` 在首次牌桌状态前到达。公告变化及维护切换单独推送 `{type:"siteUpdate",site}`，不重发牌局状态。回前台或丢失分批消息时，游戏端发送 `{type:"siteSync"}` 重新获取当前完整集合。无需逐人已读确认。

| 字段 | 含义 |
| --- | --- |
| `seq`、`now` | 当前连接递增的快照序号和服务器毫秒时间。切换连接后重新取基准，丢弃旧套接字的迟到消息 |
| `mode` | `phase` 为 `open`、`preparing` 或 `maintenance`，附 `version`、纯文本 `message` 与预计时间 `expectedAt`。准备和正式维护的限制在首批即生效，预计时间不触发开放 |
| `entries` | v2.0.5 正常游戏连接收到设置修订 `version` 和 `createEnabled`、`matchEnabled`、`practiceEnabled`。部署有效且来源合规时附 `voice:{version,enabled,policy,turn}`，语音使用独立修订。正式维护及其受限连接不下发该字段 |
| `announcements` | 仅含有效公告的 `id`、`edition`、`kind`、`title`、`body`、`startAt`、`endAt` 及 `lobby`、`popup`、`table` 三个渠道标志。到期隐藏，空集合移除全部 |
| `part`、`parts` | 较大集合才分批，从 0 开始，同一序号收齐后整体替换。更高序号到达即放弃旧批次 |

正式维护时仅保留无身份与座位凭据的 `welcome`、最小 `state(lobby)`、心跳及维护状态同步。客户端只显示维护页。受限操作收到 `siteNotice`，不会获得业务数据。恢复后按当前有效身份重新握手一次，不能重放旧邀请和匹配。账号业务接口在正式维护期间返回 503，管理接口保持原授权规则。

入口状态同样在新序号首批生效，维护阶段不变也须处理。优先检查维护和玩家限制。停止匹配会先清空未成桌队列，再发 `siteNotice` 和 `state(lobby)`，拒绝 `match` 与 `rematch`。匹配桌的 `again` 仍可用于全员原桌续局。练习暂停时拒绝 `practice` 与练习桌的 `again`。拒绝重开在离桌之前执行。恢复入口不重放旧请求。

## 账号和历史查询

账号开启后，客户端在同一站点用 HTTP 接口管理登录状态，生产使用 HTTPS。路径前缀为 `/api/account/`，POST 只收 JSON，出错返回非 2xx 和 `{error}`。禁用时接口返回 503，游客对局保持开放。

| 接口 | 参数和结果 |
| --- | --- |
| POST code | `{email,purpose}`，用途为 `register` 或 `reset`。只向相应的目标邮箱发送，响应中不含验证码。 |
| POST register | `{email,name,password,code}`，验证成功后创建会话，返回 `{ok:true,user}`。 |
| POST login | `{email,password}`，成功返回 `{ok:true,user}`。 |
| POST reset | `{email,password,code}`，验证后重置密码并撤销旧会话，需重新登录。 |
| POST logout | `{}`，退出当前浏览器。 |
| GET me | `{ok:true,user}`，用户包含 `uid,name,email`，未登录时为 `null`。 |
| GET history | 仅当前用户，`mode=all/private/match/practice`，`page` 从 1 起。返回 `{page,pageSize,stats,items}`，统计含 `count,wins,score,zimo`，每页最多 10 局。 |

历史按结算时间倒序，包含 `endedAt,mode,variant,round,seat,reason,players` 和好友组进度。各座位只含当时昵称、电脑标记、净分、胡法、胡牌、牌型和成功杠数。开局固定参赛者，按终局事件和座位去重。查询不接受客户端指定的用户编号。

登录会话有效期 30 天，通过 HttpOnly Cookie 建立。WebSocket 握手校验来源与会话，开启账号时仅本人收到的 `welcome` 附带 `accounts:true,user`。`hello.token` 仍仅用于临时座位重连，必须与原身份匹配。退出、过期或重置撤销的连接以 4003 关闭。牌局广播不带账号编号或邮箱。

## 好友与在线邀请

从 1.9.4 起，登录后使用同一个 `/ws` 连接。以经验证的会话确定操作人。客户端发送 `{type:"friend",action,...}`，下表列出每个操作唯一允许的额外字段。只有提交端收到 `{type:"friendResult",action,ok,message,player?}`。失败不向其他玩家披露原因。

| action | 字段 | 行为 |
| --- | --- | --- |
| find | target | 完整玩家编号，正整数。成功时返回 `player:{uid,name,relation}`，关系为 self、none、friend、incoming、outgoing 或 blocked。对方拉黑本人时与查无此人相同 |
| request | target | 发送申请，重复或反向申请不能自动成为好友 |
| approve、reject | id | 接收人按申请标识处理，重新申请会更换标识 |
| remove、block、unblock | target | 删除好友、拉黑、解除拉黑。解除后仍需重新申请 |
| addSeat | id | 用本人结算页收到的操作标识添加该局原座位玩家，不能直接指定座号或账号 |
| settings | enabled | 布尔值，控制接收邀请。关闭后撤下待处理邀请，仍可主动邀请 |
| invite | target | 当前好友房等待室的已登录真人可邀请自己的空闲好友，服务器从会话取得当前房间 |
| accept、decline | id | 受邀账号按邀请标识接受或婉拒，最多处理一次 |

**服务端推送**　下列消息与牌桌 `state` 分开发送。列表消息全量替换，首次连接或内容变化时推送。掉线、退出和换号后清除旧缓存。申请和编号查找各自按账号限制为每 60 秒最多 30 次。

| type | 内容与可见范围 |
| --- | --- |
| friends | 仅本人。包含 `friends:[{uid,name,status,available}]`、`incoming` 和 `outgoing` 的 `{uid,name,id}`、`blocked:[{uid,name}]` 和接收偏好 `enabled` |
| friendSeats | 仅本局本人。结算时 `items:[{seat,id}]` 仅列可申请的原座位。跨局、换人或离桌后不可用，分享战报不携带此信息 |
| invitations | 仅受邀账号。含服务器时间 `now` 与 `items:[{id,name,variant,length,seconds,count,expiresAt}]`。时间均为毫秒，人数包含保座者，消息不含具体房号 |
| roomInvites | 仅当前等待室成员。只包含正在邀请的昵称列表 `names`，不给出好友编号、令牌或拒绝原因 |
| friendNotice | 相关账号收到的短提示 `message`，例如房间已满、邀请过期 |

**状态优先级**　没有有效连接显示离线，包括重启后未回桌的存档玩家。有连接时依次判断游戏中（含托管、已胡等待和胡牌展示）、房间中（含等待与结算）、匹配中、在线。另一端停在大厅不会覆盖正在进行的牌局。只有在线且接收邀请、未触发冷却的好友可邀。陌生人不可订阅，解除关系时清理双方状态。

**邀请时限与竞争**　发出后 30 秒内有效。到达截止毫秒即使定时器尚未执行也拒绝接受。一个房间对同一人、同一邀请人对同一人均从成功发出起冷却 30 秒。婉拒只影响这一份，刷新和短暂断线不续期，重启清理临时邀请与冷却。不同房间分别计时。

邀请不占座。服务器收到接受请求时重新检查资格，与扫码、链接和房号共用入房逻辑。按有效入座先后决定最后一席，保存成功后才通知加入。先补电脑或先坐满则不再接受邀请，断线保座仍有效。切换玩法、修改约定、离桌、销房、开局、删除好友、拉黑或受邀者变忙等会使相关邀请失效。任何设备成功入座后撤销其他待处理邀约。

## 好友房实时通话

v2.0.0 将好友房通话与[公开语音播报](#公开语音播报)分开。游戏仍使用 `/ws`。只有玩家主动加入时才开启同源 `/ws/voice` 文本连接，用来确认成员和定向交换连接参数。声音走 WebRTC，不通过游戏服务转发。线上站点使用 HTTPS 和 WSS，本机回环可用 HTTP 测试。

### 验座与入场

1. 语音配置有效、运营允许且游戏连接来源符合 `VOICE_ORIGIN` 时，`welcome` 增加 `voiceChat:{policy,turn}`。策略为 `auto`（允许直连）或 `relay`（强制中转），布尔值 `turn` 表示已配置中转服务。v2.0.5 优先使用同一握手里的 `site.entries.voice` 和后续的同步值。
2. 好友房的 `state.voiceRoom` 标识当前内存中的房间实例。座次会变，显示和单人静音按本次房间实例与真人 `memberId` 关联。房号、姓名、好友关系或收到邀请都不授予权限。等待、游戏、胡牌、结算和续局均允许该桌在线真人加入。游客与账号玩家共用入场流程。
3. 告知连接策略并取得用户确认后，在当前游戏连接发送 `{type:"voiceTicket",code,round,request}`。房号、局号必须与当前好友桌一致，`request` 是 1 至 64 位字母、数字、下划线、冒号或短横线组成的请求标识。服务器仅回本人 `{type:"voiceTicket",request,ticket}` 或专用的 `error` 字段。每条连接只留最后一张未消费票据，15 秒到期。未入座、电脑、匹配、练习、同账号大厅副端及已有有效通话的设备无法领票。
4. 新建 `/ws/voice`，仅允许与配置站点和 Host 匹配的 Origin。路径不带查询串。握手成功后 5 秒内发送首帧 `{type:"join",ticket}`。票据只可消费一次，服务器复核游戏连接、原玩家对象、房间实例及当前会话。登录玩家须携带与游戏连接一致的有效会话 Cookie。成功后只听，首次主动发言时才请求麦克风。失败不自动退桌。

### 独立语音连接

v2.0.5 客户端在 `voiceTicket` 请求附当前语音修订 `version`，不接受过期修订。老版无修订请求只在本次游戏握手后语音修订未变时有效，开关变更后须刷新页面。停用立即撤销未消费票据、待接和活动信令，关闭码 4410。客户端收到停用或该关闭码时取消重试、释放音轨和麦克风。重新允许时在座玩家收到新的房间通话标识，须手动加入且默认只听。即使错过中间通知，跨修订也会清除旧加入意图。前台失联保护仍为最后有效授权后 10 秒，外部已签发的 10 分钟中转凭据不能保证即刻失效。

下表中的 `members` 是 `[{id,memberId,mic}]`，最多四人。只有当前通话成员可见。每次加入都分配新的临时端点 `id`，`mic` 表示发言开关，是否正在说话由本机检测。昵称和座次从牌桌状态取得。只接受各行指定的字段。

| 方向 | 消息 | 说明 |
| --- | --- | --- |
| 服务端 → 本人 | `{type:"joined",id,version,members,iceServers}` | 当前端点、名单版本、全量成员和适用于本站策略的连接配置。不会下发长期密钥 |
| 服务端 → 通话成员 | `{type:"members",version,members}` | 加入、离开或状态变化后更新。按版本替换名单，关闭已移除端点的收发。普通出牌不触发 |
| 客户端 → 服务端 | `{type:"mic",mic:true}` 或 `{type:"mic",mic:false}` | 只能变更本人状态。关闭时客户端同时停止发送实际音频 |
| 双向 | `{type:"renew",seq}` | 每 3 秒发送严格递增的正整数。服务端复核游戏与通话连接，回 `{type:"renew",seq,version,members,iceServers?}`。中转临时凭据有效期约 10 分钟，使用满 8 分钟后在有效续期中换发 |
| 客户端 → 服务端 | `{type:"leave"}` | 只退出通话，保留游戏座位、游戏时钟及操作权 |
| 定向转发 | `{type:"offer",to,gen,sdp,rebuild?}`、`{type:"answer",to,gen,sdp}` | 每对端点按字符串顺序由较小端发起单路音频协商。代次 `gen` 从 1 递增，另一端在本代次应答一次。续期时保持正常连接并重启 ICE，只有需要双方重建该连接时才带 `rebuild:true` |
| 定向转发 | `{type:"ice",to,gen,candidate}` | 仅在本人已发出本代连接描述后提交对应的候选对象。强制中转时只允许中转候选，描述中的地址也要校验 |
| 定向转发 | `{type:"restart",to,gen}` | 较大端点引用当前代次请求重新协商，较小端发起下一代。其他对端保持连接 |

转发前检查双方仍在同一房间实例且拥有有效资格。下行把 `to` 替换为服务器确定的 `from`。不接受自发自收、伪造身份、跨房或过期协商。普通错误用 `{type:"error",error}` 通知发送方。无效来源或功能未启用时拒绝升级。非法首帧、资格失效或超时关闭码为 4403，非法 JSON 为 4400，二进制为 1003，超频为 4408。

语音单帧最多 32 KiB，单候选对象最多 2 KiB。突发预算 64 条，每秒恢复 16 条。发送积压超过 256 KiB 时断开该语音连接。游戏仍按 4096 字节单帧上限运行，语音协商不占用快捷语录和道具的互动冷却。

### 切端和失效处理

- **原桌续局**　同一真人在桌期间保留通话，房主变化、托管、换玩法或结算排序不会转移发言权。离桌或电脑接替时立即撤销旧端点，新玩家必须自愿加入。
- **接管和撤销**　游戏换端存档成功后，服务器先撤销旧端点和票据并通知其他参与者，再关闭旧游戏连接。即使旧端未响应，其他端也要关闭与它的媒体连接。账号注销、重置密码、过期和销房同样撤销。新设备默认未加入。
- **短断线**　检测到控制连接中断时停止媒体与采集。以本机单调时钟和最近有效续期请求的发出时刻计算 10 秒期限，不能以迟到回包延长过期授权。服务器另用游戏连接的心跳核实存活。游戏保座期仍是 90 秒。同页接回同一房间实例、同一在桌身份后可重新验座恢复只听，开麦需再次确认。
- **刷新、重启与故障**　刷新或主动退出后不自动加入。重启和存档故障重建牌桌时废弃旧标识和全部通话资格。票据、凭据、成员名单、媒体和原始协商内容不写入存档、个人战绩、战报、邀请或日志。

## 牌桌消息

create、practice、match 请求可带 variant。仅支持 sichuan（默认）、changsha 和 hongzhong。queue、room、game 状态都给出 variant。匹配按此值分队列。加入房间、刷新恢复、再来一局时采用服务端保存的桌面玩法。

客户端首条 {type:"hello", token?, name, seatConfirm:true}。服务端返回 {type:"welcome",token,lanUrl?}，其中 lanUrl 为本机回环访问时可用的局域网站点根地址，之后推送 state。客户端会话令牌存 sessionStorage，刷新可用。同标签页使用有效凭据重连时，旧连接以 4001 关闭。

**前台同步**　返回前台或网络恢复时合并发送 `ping {sync:true}` 和 `siteSync`。游戏连接按当前座位返回最新 `state` 和 `pong`，维护连接只同步站点信息并响应心跳。普通心跳间隔 15 秒，8 秒未响应按断线处理，重连只发送握手，不重放玩家操作。

**v2.0.6 回桌与接管**　同一账号只可占一桌或排一个队列。游客只认原标签页令牌。原控制会话重开且原座离线时可以自动回桌。兼容旧存档缺少控制会话标识的情况，须有原凭据或新登录资格。新登录时已无人控制的座位可在 60 秒内自动接回。登录时有人控制的座位，即使随后断开，也要先确认。

| 时机 | 消息及效果 |
| --- | --- |
| 另一端控制中 | 返回大厅的 `welcome.seatHeld=true`。新登录且声明 `seatConfirm:true` 时附 `seatOffer:{id,remainingMs}`，有效期不超过 60 秒。确认前只收大厅视图。旧客户端留在大厅并提示更新 |
| 已登录端主动申请 | 发送 `{type:"takeover",action:"request"}`，成功返回 `{type:"seatOffer",id,remainingMs}`，取代本连接旧请求。被动重连不发起申请 |
| 留在大厅或关闭确认 | 发送 `{type:"takeover",action:"cancel",id}`。标识在取消、超时、连接失效或控制权变更后无效，原端继续打牌 |
| 确认接管 | 发送 `{type:"takeover",action:"confirm",id}`。服务端复核会话、连接、维护与处罚状态、原座、控制代次及房间局次。只允许一次成功。无效时只返回错误，不发送原桌数据 |
| 交接成功 | 保存新凭据后撤销原端语音并以 4002 关闭原连接。旧端清除座位与手牌，保持登录回大厅。新端收到带新令牌和 `handoff:true` 的第二次 `welcome`，随后收到当前牌桌状态。保存故障走 1011 重建流程，原持久凭据仍有效 |

原标签页重连沿用 4001 处理，账号会话撤销用 4003。控制会话摘要只存在服务端，不进入牌桌广播、邀请和客户端资源缓存。

**重启恢复**　原房号和局号不变，进行中的牌局重新分配操作 `id`，拒绝旧操作。按上次成功保存的剩余时长重建时钟，正常停服额外保存一次。首次接回存档座位时 `welcome.restored=true`。未回来的真人显示 `bot:false,trustee:true,recovering:true`，本局结束前可接回。回来只取消临时代打，手动托管保留。之后再次普通断网仍按 90 秒保座。恢复的牌局结算时若全桌无人在线，记分后散桌。未成桌的排队和临时互动不重放。

客户端 {type:"name",name}、{type:"create"}、{type:"join",code}、{type:"match"}、{type:"cancel"}、{type:"practice"}、{type:"act",id,action}。code 为六位字符串。cancel 只取消排队。失败 {type:"error",message}。可选心跳 {type:"ping"} → {type:"pong"}。

- 离桌 `{type:"leave",code,round,screen}`。房号、局号和页面必须一致。好友等待室用 `room`，开局及结算用 `game`。进行中主动离开由电脑完成当局，原玩家不能再接管该局。
- 托管 `{type:"trustee",code,round,enabled:true|false}`。服务端只允许切换本人的操作权。按电脑行动间隔代打，保留原时限。玩家仍能看自己的手牌，托管时返回 `game.options=null` 并拒绝手动 `act`。取消后恢复本人尚未提交的操作，断线重连保留托管，到结算或离开时清除。
- 补齐开局 `{type:"fillBots",code,round}`。仅好友房等待阶段的房主可用。两三位真人全在线时，服务器按收到命令时的空位数补齐并立即发牌。确认前四人已到齐则四人局优先。不得附加席位或人数。
- 原桌准备 `{type:"again",code,round,ready:true|false}`。仅结算后有效。准备期间保留结算。匹配桌需四名真人，好友桌默认保留主动补齐的电脑，只需所有在桌真人在线并准备。原桌续局时房间局号加一，本局积分和准备清零。好友房的组内累计保留至新组开始。练习桌直接进入一局新的同玩法练习。
- 等朋友 `{type:"waitFriends",code,round}`。仅有主动补齐电脑且无人离桌的好友房房主能在结算时发起。该操作同时准备，其他真人全部在线并准备后移除电脑，原号回到等待室。房主取消准备时撤销此选择。两条房主命令都严格要求当前房号、显式局号且只接收这三个字段。
- 匹配换桌 `{type:"rematch",code,round}`。仅匹配桌结算后有效，退出原桌并进入同玩法队列。旧桌有人离开，其他人可各自重新匹配。

服务端 {type:"state",name,screen:"lobby"|"queue"|"room"|"game",count?,mode?:"private"|"match"|"practice",code?,round?,seat?,players?,game?,id?,deadline?,winEndsAt?,now}。队列有 count。房间和游戏有 mode,code,round,seat,players，players 为按座位连续的 {name,bot,online,trustee,nextReady} 数组。游戏有 game（下文 view 结果）、id（当前轮次标识，阶段变化或轮到新手牌时更新，并行选择时保持不变）、deadline（操作截止时间，展示或结算时为 null）、winEndsAt（胡牌展示截止时间，其他阶段为 null）、now（服务器当前时间）。三种时间均为服务器绝对时间。

`round` 是同一房间内从 1 开始的局号。操作 `act` 仍由每次决策的随机 `id` 防重。其余与房间关联的在桌命令按房号、局号检查。托管始终要求显式局号，旧客户端未传局号的离桌、互动或续局请求最多只对首局有效。

好友房额外返回 `hostSeat`（房主座号，等待原成员重连接任时为 -1）和 `waitFriends`（结算期间是否已选择等朋友）。主动补齐的电脑座位带 `bot:true,filler:true`，临时代打只有 `bot:true`，真人托管保持 `bot:false`。客户端不会收到其他人的会话令牌。

好友房断线保座 90 秒。房主主动离开或重连超时，按座次移交给仍在线的真人。若剩余成员都离线，优先等他们重连，全部超时后再从新成员中选。有人离桌时临时代打只打完当局，其他真人全员在线准备后移除所有电脑，房间恢复 `room` 状态，保留房号并递增局号，可用原链接邀请补位。没有真人时回收房间。

## 好友房约局与战报

仅好友房接受 `{type:"configureSeries",code,round,length,seconds}`，严格按这五个字段发送。房主可以在每组第一局尚未开局的等待页配置本组，或在已打满整组且无人准备的结算页设置下一组。新房在创建时复制当前默认值，初始每组 4 局、出牌 20 秒。旧桌、恢复和续组沿用原桌约定。局数可选 1、4、8、16，秒数可选 10、15、20、30，均传整数。进行中、组内后续局的等待页、局号错误、非房主或有人已准备时拒绝修改，不影响当前时钟。

好友房的 `room` 和 `game` 状态在顶层返回 `series`，并在顶层 `players` 每个座位附带数字 `memberId`。匹配和练习均不返回这些字段。

```ts
type Series = {
  number: number, length: number, seconds: number, index: number, finished: boolean,
  members: { id:number, name:string, bot:boolean, total:number, hu:number, zimo:number, gang:number, active:boolean }[],
  history?: { round:number, variant:string, scores:{ id:number, score:number }[] }[],
  next?: { length:number, seconds:number }
}
```

- `number` 是从 1 开始的组号，`index` 是本组当前局次，范围为 1 至 `length`。所有请求依然使用整个房间递增的 `round`。新组首局的 `index` 回到 1，`round` 继续递增。
- `seconds` 只作用于本房每次 `turn` 的服务端时限。换三张、定缺、响应、托管、电脑行动和胡牌展示继续使用原时限。切换玩法不重置累计，历史中记录的是实际打完的玩法。
- `memberId` 与 `members[].id` 对应。房间内按每次入座分配，重连、换座、保留的补位电脑和整组续开沿用编号，同名或重新入座分配不同编号。主动离开或重连超时的成员由电脑代打至终局，代打座位保留该编号，成绩仍归原成员。成员的 `bot` 记录入座时身份，`active` 表示本人或原补位电脑是否仍在桌，短暂断线保座仍为真。
- 每局首次进入 `over` 时入账一次，流局也计入局数。`total` 为本组已结算净分，`hu` 含自摸，`zimo` 只计自摸，`gang` 按成功杠牌的动作序号去重。多人同时胡牌各计一次，抢杠成功不计补杠。当前局得分仍读取 `game.players[].score`。
- 结算时返回本组所有已参赛成员及完整 `history`，每局 `scores` 按当时的东南西北排序，使用成员编号关联姓名。组内换人后新成员从零分开始，离开成员的成绩仍在战报中，合计为零。其他阶段只返回在座成员，省略历史。战报不含手牌、令牌或邀请链接。
- 打满后 `finished=true`，此时才有 `next`，默认沿用本组约定。修改 `next` 不覆盖当前战报。全体在桌真人在线且准备后，沿用房号开启下一组、累计清零；选择「等朋友」或有人离桌时先回到等待页。房间解散后清理组内记录，保留独立的个人战绩。

## 快捷语录和道具

客户端在进行中的牌局发送 `{type:"interact",code,round,kind,key,target?}`。房号和局号须与当前桌一致，无需出牌轮次 `id`。只接受下表的固定选项，不允许客户端指定发送人、自由文本或附加字段。

| kind | key | target |
| --- | --- | --- |
| `phrase` 原声语录 | `faster`、`great`、`badHand`、`dawn`、`hello`、`away`、`offline`、`focus` | 不传 |
| `phrase` 趣味语录 | `q01` 至 `q42`，对应 QIPAI 固定原声编号 | 不传 |
| `phrase` 经典语录 | `wait`、`hurry`、`nice`、`luck`、`thanks`、`again` | 不传 |
| `prop` 道具 | `egg`、`tomato`、`flower` | 必传，其他在线座位的整数编号 0 至 3，可选电脑玩家 |

同一会话的两类互动共用 3 秒间隔，重连不重置。服务器按当前会话确定 `from` 座位，向同桌所有在线玩家（包括发送者）各发送一次 `{type:"interact",code,kind,key,from,target?}`。仅道具带 `target`。互动不改变牌局、积分或操作时限，不触发 `state`，不写入牌局记录，重连不补发。无效请求仅向发送者返回 `error`。

## 服务端内部引擎 server/game.js

导出 createGame() 返回可变对象 g、view(g,seat) 返回局面、act(g,seat,action) 原地更新且非法时抛中文 Error、autoAction(g,seat) 返回合法 action 或 null。g.phase 和 g.step 公开给服务端，step 在一个动作轮次结束时递增（同时选择的最后一人交齐时、摸打后、响应结算后），用于刷新时限。服务端通过 view(g,seat).options 非空判定待操作。以下为 view 返回值。

```
{
 variant:string, birds:number[], phase:"exchange"|"lack"|"turn"|"claim"|"win"|"over", turn:number, remaining:number,
 hand:number[], drawn:number|null, // 已含在手牌中，摸牌放最后
 players:[{ count:number, lack:number|null, discards:number[], melds:[{type:"chi"|"peng"|"gang"|"anGang"|"buGang",tile:number}], won:boolean,score:number,ready:boolean,selfDraw?:number }],
 last:{seat:number,tile:number}|null, // 最近弃牌或待响应的牌
 call:null|{seq:number,type:"discard",tile:number}|{seq:number,type:"chi"|"peng"|"gang"|"anGang"|"hu"|"zimo"|"qiangganghu"},
 win:null|{seq:number,type:"hu"|"zimo"|"qiangganghu",tile:number|null,from:number|null,winners:number[],deltas:number[]},
 options:null|{exchange?:true,lack?:true,discard?:number[],chi?:number[],peng?:true,gang?:number[],hu?:true,pass?:true},
 logs:string[], // 最新在最后，座位按东南西北
 reason?:string,
 statement?:{winners:Winner[],transfers:Transfer[]} // 仅 over
}
```

action 为 {type:"exchange",tiles:number[]}、{type:"lack",suit:number}、{type:"discard",tile:number}、{type:"gang",tile:number}、{type:"chi",tile:number}、{type:"peng"|"hu"|"pass"}。吃牌的 tile 表示顺子最小牌。界面根据 options 展示。引擎用 createGame(variant) 选定玩法。

## 选牌预览

客户端调用 `waitHints(game,seat,index)`，使用本人收到的局面、本人绝对座号和本次选中的手牌索引。只在 `turn`、本人有合法弃牌且有余牌时计算，返回 `[{tile,remaining}]` 或空数组。局面顶层的 `game.remaining` 是剩余牌墙总数，听口中的 `remaining` 是该牌最多还未见的张数。预选没有对应的 WebSocket 消息，最终出牌仍由服务器校验。

本人 `hand` 已含 `drawn` 和待弃牌。四家 `discards`、`melds` 按实际张数计算，`last` 不另计。已经公开明确自摸牌的座位保留 `selfDraw`，用于血战后续听口计算及重连恢复。起手自摸和其他胡法省略该字段。不会返回对手未公开的手牌或牌墙内容。

## 胡牌展示

所有响应收齐并结清分数后，服务器进入 `game.phase="win"`，只在这一阶段返回非空的 `game.win`。例如东家打五万，南家平胡、西家七对，四人收到的快照都包含以下信息。

```json
{
  "now": 1800000000000,
  "winEndsAt": 1800000002000,
  "deadline": null,
  "game": {
    "phase": "win",
    "options": null,
    "call": { "seq": 18, "type": "hu" },
    "win": {
      "seq": 18, "type": "hu", "tile": 4, "from": 0,
      "winners": [1, 2], "deltas": [-5, 1, 4, 0]
    }
  }
}
```

- `seq` 和 `type` 对应同一批的 `game.call`。`hu` 的 `from` 是点炮者，`qiangganghu` 的 `from` 是被抢杠者，`zimo` 的 `from` 为 `null`。`tile` 是实际胡牌，`0` 为一万，只有缺少唯一摸入牌的起手自摸才用 `null`。
- `winners` 列出本批所有胡家，多响只占一个窗口。`deltas` 按东南西北列出本批净分变化，包括本批鸟分，不包含之前的杠分。座号均为绝对座位。同桌其他玩家的手牌、未决选择和剩余牌墙内容保持隐藏。
- 以 `code + round + seq` 去重。所有人共用一个 2000 毫秒窗口，重连、刷新或切换托管时沿用截止时间。剩余时间最多为 `max(0, winEndsAt - now)`。本地到期后等待新快照，不发送确认或恢复指令。
- 展示期间 `deadline` 与 `game.options` 都为 `null`。服务器拒绝手动操作、互动、提前准备、换玩法和换桌，暂停托管及电脑行动，仍允许切换本人托管、离开及重连。
- 房间定时器到期后校验房间、局号、步号与阶段，调用仅供服务端使用的 `resumeWin(g)`。下一阶段重新分配 `id`，清空 `game.win` 和 `winEndsAt`，保留 `game.call`、日志及座位 `won`。若继续摸打，操作时限与电脑行动间隔从此时重新计算。否则进入 `over`，再开放结算和续局。没有新胡牌的流局直接进入 `over`。

## 终局明细

只有 `game.phase="over"` 时才返回 `game.statement`。所有座位收到同一份明细。血战尚未结束、胡牌暂停和下一局均省略该字段。无胡牌的流局返回空的 `winners`，已实际发生的杠分仍列在 `transfers` 中。

```ts
type WinType = "hu" | "zimo" | "qiangganghu"
type Meld = { type: "chi" | "peng" | "gang" | "anGang" | "buGang", tile: number }
type Winner = {
  seq: number, seat: number, hand: number[], melds: Meld[],
  tile: number | null, type: WinType, label: string, base: number, multiplier: number
}
type Transfer = {
  seq: number, from: number, to: number, amount: number,
  type: WinType | "gang" | "anGang" | "buGang", tile: number | null,
  base: number, multiplier: number, hits: number, bonus: number
}
```

- `seq` 对应该批公开动作的 `call.seq`，多响共用一个序号。明细里的 `gang` 仅指明杠，补杠单列为 `buGang`。所有座号都按东南西北排列。
- 每位胡家的 `hand` 只含成胡时的暗手和一张胡牌，末尾是实际胡牌。起手自摸时 `tile=null`。已亮组合单列在 `melds`，格式与座位相同。未胡者不在明细中公开暗手。
- 每笔 `from` 向 `to` 支付 `amount = base × multiplier + bonus`。赢家的 `multiplier` 表示牌型倍数，逐笔的 `multiplier` 含当笔鸟分倍数。四川清一色乘 4，自摸每笔另加 1。长沙的 `hits` 按收付双方计算，每命中一只鸟翻倍。红中玩法每笔 `bonus` 等于中鸟数。没有加成时倍数为 1，命中数和加分为 0。
- 旧版快照可能不含明细，客户端继续提供结算和续局操作。服务端从不接受客户端提交的胡家、手牌或支付金额。

## 公开语音播报

四个座位收到相同的 `game.call`，代表最近一次已生效的公开动作。新局初始值为 `null`，第一次播报的 `seq` 为 1，之后每次递增 1。同一张牌连续打出两次会得到两个序号。仅 `discard` 携带牌值，其他动作分别对应吃、碰、杠、暗杠、胡、自摸和抢杠胡。

换三张、定缺、摸牌、过牌和等待其他玩家响应都保留原值。响应全部收齐后只播报最终成立的动作。一炮多响只报一次胡，补杠被抢只报抢杠胡，明杠和补杠成功时报杠，暗杠报暗杠。

进入新局或重连后以首份状态的序号为基线，空值按 0 处理。只播报本局序号增加的事件。即使当前静音或页面在后台，也要更新序号，避免恢复后重复播报。

## 准备维护期间的清桌与结算

v2.0.4 从准备状态提交起拒绝开房、加入、接受和发起邀请、匹配、练习、补位及续局等新开局操作。等待中的房间与匹配队列先收到 `siteNotice`，随后收到 `state(lobby)`。旧邀请失效，取消准备后需要重新约局。已经开局的原座可以重连或换端，保留原桌语音、计时、托管和处罚规则。换牌、定缺、响应与胡牌展示均计入正在进行的单局。

当前单局完成时，先提交结算、战绩、概览和延后封禁，删除该桌快照。仍可查看结果的在线原座收到正常的个人 `state(game)` 投影，附带 `maintenanceEnd:true` 和 `game.phase="over"`。好友约局仍包含 `series` 累计。已结算的局间等待桌在清桌时也可收到这份摘要。随后释放座位及语音并下发 `state(lobby)`。客户端可在本地保留最后摘要，不发送续局请求，关闭摘要也无需回执。

正常重启可恢复等待桌与原座。准备维护期间重启仅接续进行中的单局，离线牌桌仍需完成结算，已释放的等待桌、队列与邀请不会恢复。存储错误导致内存暂空时仍禁止确认。重载只依据已提交快照和单局结算标记，不补发未提交的结果。
