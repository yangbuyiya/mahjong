import { reasons, type AuditRecord } from './contracts'
import { stamp } from './operations'

export const jobTypes = {backup:'备份', check:'完整性检查', cleanup:'清理'}
export const jobSources = {manual:'手动', auto:'定时', maintenance:'维护前'}
export const jobStates = {pending:'等待中', running:'进行中', success:'成功', failed:'失败', interrupted:'已中断', cancelled:'已取消'}
export const files = {available:'可用', missing:'文件缺失', unverified:'待核实', removed:'已清理'}
type Reason = AuditRecord['reason']
type Delivery = {total:number;accepted:number;failed:number;unknown:number;pending:number}
export interface Job {
  id:string; type:keyof typeof jobTypes; source:keyof typeof jobSources; actor:number|null; day:string|null
  createdAt:number; startedAt:number|null; endedAt:number|null; durationMs:number|null
  status:keyof typeof jobStates; reason:Reason|null; bytes:number|null; verified:boolean|null
  file:keyof typeof files|null; removed:number|null; delivery:Delivery|null
}
export interface BackupAlert {
  jobId:string; at:number; reason:Reason; lastBackup:Job|null; delivery:Delivery|null
}
export interface Policy {
  version:number; enabled:boolean; time:string; retentionDays:number; nextAt:number|null
  ranToday:boolean; missedDays:number; automaticDays:string[]
}
export interface Database {
  now:number; policy:Policy; active:Job|null; lastCheck:Job|null; lastBackup:Job|null; alert:BackupAlert|null
  recovering:boolean
  sample:{
    at:number|null; mainBytes:number|null; walBytes:number|null; backupBytes:number|null; freeBytes:number|null
    tables:{name:string;count:number|null}[]; checkError:Reason|null; backupError:Reason|null
  }
}
export function bytes(value:number|null) {
  if (value == null) return '未知'
  const units = ['B','KiB','MiB','GiB','TiB']
  let i = 0
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++ }
  return Number(value.toFixed(2)) + ' ' + units[i]
}
export function reason(key:Reason) {
  return key === 'missing' ? '文件缺失' : reasons[key] || '原因未确认'
}
export function result(job:Job) {
  const detail = job.reason && job.reason !== 'ok' ? ' · ' + reason(job.reason) : ''
  if (job.type === 'check') {
    if (job.status === 'success') return '检查正常'
    if (job.status === 'failed') return (['integrity','foreign_key','schema'].includes(job.reason || '') ? '检查异常' : '检查未完成') + detail
  }
  return jobStates[job.status] + detail
}
export function latest(job:Job|null) {
  return job ? stamp(job.endedAt) + ' · ' + bytes(job.bytes) : '暂无可用备份'
}
export function delivery(d:Delivery|null) {
  if (!d) return '提醒状态未确认'
  if (!d.total) return '提醒未发出'
  return '邮件提醒 · SMTP 已接受 ' + d.accepted + '，失败 ' + d.failed + '，未知 ' + d.unknown + '，待处理 ' + d.pending
}
