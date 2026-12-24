export const roles = {super: '超级管理员', admin: '普通管理员', viewer: '只读管理员'}
export type Role = keyof typeof roles
export const changes = {appointment: '岗位任命', transfer: '岗位调整', departure: '离岗交接', correction: '权限纠正'}
export const causes = {
  inappropriate:'昵称违规', security:'账号安全', disruption:'扰乱秩序', cheating:'违规作弊',
  abuse:'不当言行', appeal:'申诉通过', correction:'处置纠正', stuck:'房间卡住',
  violation:'违规行为', requested:'应玩家请求', other:'其他原因',
}
export const actions = {
  issue: '生成初始化码', verify: '验证初始化身份', confirm: '完成初始化', cancel: '取消初始化',
  login: '登录后台', logout: '退出后台', change: '变更授权', access: '访问后台',
  note:'添加备注', rename:'纠正昵称', disconnect:'强制下线', ban:'封禁账号', unban:'解除封禁',
  activate:'封禁生效', notify:'发送通知', dissolve:'解散房间', export:'导出战绩',
  db_check:'完整性检查', db_backup:'数据库备份', db_schedule:'保存备份计划', db_cleanup:'清理到期备份',
  mail_check:'邮件巡检', mail_test:'发送测试邮件', mail_confirm:'确认实收', backup_alert:'发送备份失败提醒',
  notice_save:'保存公告草稿', notice_publish:'发布公告', notice_unschedule:'取消公告排期',
  notice_withdraw:'撤回公告', notice_start:'公告定时生效', notice_expire:'公告到期下架',
  mode_prepare:'开始准备维护', mode_update:'更新维护提示', mode_confirm:'确认维护前备份',
  mode_cancel:'取消准备维护', mode_reopen:'恢复开放', mode_enter:'进入正式维护',
  settings_save:'保存系统设置', voice_toggle:'切换全服语音',
}
export const outcomes = {success: '成功', failure: '失败', denied: '拒绝'}
export const reasons = {
  ...changes, ...causes, ok:'操作成功', credentials:'身份验证失败', expired:'已过期', invalid:'参数无效',
  closed:'初始化已关闭', forbidden:'没有权限', conflict:'名单已更新', last_super:'须保留超级管理员',
  rate_limit:'请求过于频繁', unavailable:'服务不可用', unauthorized:'未登录', origin:'来源校验失败',
  csrf:'请求校验失败', missing:'未找到指定记录',
  player_protected:'受保护账号', player_banned:'账号受限', player_changed:'玩家状态已变化',
  stale:'房间状态已变化', duplicate:'重复请求', empty_room:'无在线玩家', too_long:'内容过长',
  game_conflict:'战绩范围已变化', export_limit:'超过导出上限', game_progress:'战绩补录中',
  settled:'本局已结算', dissolved:'牌桌已解散', recovered:'恢复后生效',
  db_busy:'已有维护任务', policy_conflict:'备份计划已更新', interrupted:'执行中断', unknown:'结果未知',
  memory:'内存库不可用', unsupported:'运行环境不支持', path:'存储目录异常', space:'空间不足',
  integrity:'完整性异常', foreign_key:'外键异常', schema:'表结构异常', io:'读写失败', replaced:'文件身份不符',
  cleanup:'清理失败', timeout:'执行超时', mail_busy:'正在巡检', mail_confirmed:'已登记实收',
  dns:'解析失败', tls:'加密连接或证书异常', auth:'认证失败', connect:'连接失败', connection:'连接失败',
  rejected:'SMTP 拒收', smtp:'邮件服务异常', revoked:'权限已撤销',
  notice_conflict:'公告已变化', notice_time:'公告时间无效', notice_content:'公告内容无效', notice_channels:'未选择展示渠道',
  mode_conflict:'维护状态已变化', mode_busy:'尚未清桌或正在恢复', mode_time:'预计恢复时间无效',
  mode_message:'维护说明无效', mode_job:'维护前备份正在执行',
  runtime_conflict:'设置已更新', voice_unavailable:'语音部署不可用',
}
export const servicePhases = {open:'正常开放', preparing:'准备维护', maintenance:'正式维护'}
export type ServicePhase = keyof typeof servicePhases
export type State = 'disabled' | 'setup' | 'login'
export interface User { uid: number; name: string; email: string }
export interface Member extends User { role: Role }
export interface Session { user: Member; csrf: string; expires: number }
export interface Verification { user: User; csrf: string; expires: number }
export interface Lookup { user: User & { role: Role | null }; version: number }
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
export interface Members extends Page<Member> { version: number }
export interface AuditRecord {
  count: number
  id: number; at: number; actor: number | null; actorType: 'account' | 'system' | 'anonymous'
  target: number | null; action: keyof typeof actions; result: keyof typeof outcomes
  reason: keyof typeof reasons; before: Role | null; after: Role | null
  roomCode?: string; round?: number; duration?: number; rows?: number; from?: string; to?: string; delivered?: number
  jobId?: string | null; phase?: 'accepted' | 'completed' | null
  noticeId?: string | null; edition?: number | null; cycle?: string | null
  fromPhase?: ServicePhase | null; toPhase?: ServicePhase | null
  runtime?:{version:number;fields:import('./runtime').Field[];differences:Record<string,[number,number]>}
}
export interface AuditPage extends Page<AuditRecord> { snapshot?: number }
interface Stats {
  generatedAt: number; timezone: string; startedAt: number; totalGames: number
  hasGaps?: boolean; todayBaseline?: number
}
export interface Overview extends Stats {
  version: string; service: 'ok' | 'unavailable'; database: 'ok' | 'unavailable'
  registered: number; onlineAccounts: number; onlineGuests: number; queued: number
  activeRooms: number; gameConnections: number; voiceConnections: number; todayGames: number
  backupAlert?: import('./database').BackupAlert | null
}
export interface Day {
  date: string; coverage: 'missing' | 'partial' | 'complete'
  registered: number | null; logins: number | null; active: number | null
  peak: number | null; games: number | null; avgDurationMs: number | null
}
export interface Trends extends Stats {
  days: 7 | 30; from: string; to: string; series: Day[]
  variants: { sichuan: number; changsha: number; hongzhong: number }
  classifiedGames: number; durationSamples: number; avgDurationMs: number | null
}

const numbers = new Intl.NumberFormat('zh-CN')
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
export function time(at: number) { return clock.format(at).replaceAll('/', '-') }
export function count(n: number | null | undefined) { return n == null ? '暂无数据' : numbers.format(n) }
export function duration(ms: number | null | undefined) {
  if (ms == null) return '暂无数据'
  const seconds = Math.round(ms / 1000)
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒'
}
