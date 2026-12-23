import { reasons, type AuditRecord } from './contracts'

export const purposes = {register:'注册验证码', reset:'找回密码', check:'连接巡检', test:'测试邮件', alert:'备份失败提醒'}
export const states = {queued:'等待中', running:'进行中', verified:'连接认证通过', accepted:'SMTP 已接受', failed:'明确失败', unknown:'结果未知', interrupted:'已中断'}
export const modes = {normal:'普通巡检', fresh:'无缓存巡检', self:'本人注册邮箱', custom:'自定义邮箱'}
export const addresses = {auto:'自动选址', system:'系统解析', fixed:'固定地址', doh:'DoH 解析', fallback:'备用地址'}
export interface MailEvent {
  id:string; jobId:string|null; at:number; actor:number|null; purpose:keyof typeof purposes; mode:keyof typeof modes|null
  target:string|null; status:keyof typeof states; source:keyof typeof addresses|null; reason:AuditRecord['reason']|null
  duration:number|null; confirmedBy:number|null; confirmedAt:number|null; canConfirm:boolean
}
interface Stat {
  total:number|null; accepted:number|null; failed:number|null; pending:number|null; unknown:number|null; duration:number|null
}
export interface Mail {
  config:{host:string;port:number;tls:string;from:string;mode:keyof typeof addresses}|null
  self:string; latest:Record<'normal'|'fresh'|'test',MailEvent|null>
  limits:{check:number;test:number}; days:number
  stats:{register:Stat;reset:Stat}; hits:{cooldown:number|null;mail:number|null;outbox:number|null}
  coverage:{start:number;last:number;complete:boolean;gaps:{from:number;to:number}[]}
}
export function outcome(event:MailEvent) {
  if (event.status === 'accepted' && event.purpose === 'test') {
    return event.confirmedAt ? 'SMTP 已接受，人工确认收到' : 'SMTP 已接受，待核对收件箱'
  }
  const state = states[event.status]
  const detail = event.reason && reasons[event.reason]
  return detail && detail !== state && event.status !== 'interrupted' ? state + ' · ' + detail : state
}
export function tone(event:MailEvent) {
  if (['verified','accepted'].includes(event.status)) return 'positive'
  return ['failed','interrupted','unknown'].includes(event.status) ? 'negative' : ''
}
