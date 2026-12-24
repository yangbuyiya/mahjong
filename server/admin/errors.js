export const errors = {
  credentials: [401, '账号或凭据无效'],
  unauthorized: [401, '后台登录已失效，请重新登录'],
  expired: [401, '初始化凭据无效或已过期，请重新取码'],
  closed: [409, '后台初始化已关闭，请刷新页面'],
  conflict: [409, '管理员名单已变更，请刷新后重试'],
  last_super: [409, '请至少保留一位超级管理员'],
  forbidden: [403, '无权执行该操作'],
  origin: [403, '请从本站后台访问'],
  csrf: [403, '请求校验失败，请刷新后重试'],
  missing: [404, '未找到指定记录或接口'],
  player_changed: [409, '玩家状态已变化，请重新核对'],
  player_protected: [409, '不能对本人或管理员账号执行此操作'],
  player_banned: [409, '该玩家存在未解除的处罚，无法授权'],
  stale: [409, '房间状态已变化，请重新核对'],
  empty_room: [409, '该房间暂无在线玩家'],
  duplicate: [409, '该请求已经处理，请刷新后核对结果'],
  db_busy: [409, '数据库正在检查或备份，请稍后重试'],
  mode_conflict: [409, '维护状态已变化，请重新核对'],
  mode_busy: [409, '尚未清桌或正在恢复，请稍后核对'],
  mode_time: [400, '请输入未来的预计恢复时间'],
  mode_message: [400, '维护说明限 1 至 120 个字'],
  mode_job: [409, '维护前备份正在执行'],
  notice_conflict: [409, '公告已变化，请刷新后重新核对'],
  notice_time: [400, '请核对发布时间与下架时间，定时发布须晚于当前时间'],
  notice_content: [400, '标题限 1 至 40 字，正文限 1 至 300 字，请去除非法字符'],
  notice_channels: [400, '请至少选择一个展示渠道'],
  policy_conflict: [409, '备份计划已变更，请刷新后重新核对'],
  runtime_conflict: [409, '设置已变更，请刷新后重新核对'],
  voice_unavailable: [409, '当前部署不支持开启语音，请先检查语音配置'],
  mail_busy: [409, '已有巡检正在执行'],
  mail_confirmed: [409, '该测试无法确认收件，请刷新核对'],
  too_long: [400, '通知限 1 至 120 个字'],
  game_progress: [409, '战绩补录中，请稍后重试'],
  game_conflict: [409, '战绩范围已变化，请重新查询后确认'],
  export_limit: [400, '请选择 31 天内且不超过 5,000 局的非空范围'],
  invalid: [400, '请核对请求内容'],
  rate_limit: [429, '请求过于频繁，请稍后重试'],
  unavailable: [503, '后台服务暂不可用，请稍后重试'],
}

class AdminError extends Error {
  constructor(reason, status = errors[reason][0], retryAfter) {
    super(errors[reason][1])
    this.reason = reason
    this.status = status
    if (status===429 && Number.isFinite(retryAfter)) this.retryAfter=Math.max(1,Math.ceil(retryAfter))
  }
}

export function fail(reason, status, retryAfter) {
  throw new AdminError(reason, status, retryAfter)
}

export function safeError(error) {
  if (error instanceof AdminError) return error
  // Shared JSON/request and password helpers never pass arbitrary text through.
  if ([400, 413, 415].includes(error?.cause)) return new AdminError('invalid', error.cause)
  if (error?.cause === 429) return new AdminError('rate_limit')
  return new AdminError('unavailable')
}
