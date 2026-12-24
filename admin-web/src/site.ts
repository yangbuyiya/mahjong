import { time, type ServicePhase } from './contracts'
import type { Job } from './database'

// datetime-local gives wall time with no offset. Always interpret it as UTC+8.
export function beijing(input: string) {
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(input) ? Date.parse(input + '+08:00') : NaN
}
export function localInput(at: number) {
  return new Date(at + 8 * 3600000).toISOString().slice(0,16)
}
export const invalidText = (value:string) => /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
export const length = (value:string) => Array.from(value.trim()).length
export const kinds = {general:'普通公告',update:'版本更新'}
export const channels = {lobby:'大厅滚动',popup:'入厅弹窗',table:'局内通知'}
export const states = {draft:'草稿',scheduled:'待发布',live:'展示中',expired:'已下架',withdrawn:'已撤回'}
export interface Content {
  title:string; body:string; kind:keyof typeof kinds; lobby:boolean; popup:boolean; table:boolean
}
export interface Notice extends Content {
  id:string; version:number; edition:number; startAt:number|null; endAt:number|null
  status:keyof typeof states; updatedAt:number; hasDraft:boolean
}
export interface NoticeDetail {item:Notice; draft:Notice|null; history:Notice[]; now:number}
export function channelNames(content: Content) {
  return (Object.keys(channels) as (keyof typeof channels)[]).filter(k=>content[k]).map(k=>channels[k]).join('、')
}
export function windowLabel({startAt,endAt}:Pick<Notice,'startAt'|'endAt'>) {
  return (startAt ? time(startAt) : '立即') + ' 至 ' + (endAt ? time(endAt) : '手动撤回')
}

export const blockers = {
  storage:'存储异常，请联系维护人员检查数据库。',
  recovering:'正在恢复数据，请等待恢复完成。',
  rooms:'等待现有牌局结算。长时间未结束时，请到房间管理排查。',
  db_busy:'其他数据库任务正在执行，请稍后重新确认。',
  mode_job:'本次维护前备份正在执行，校验通过后将自动进入正式维护。',
  unavailable:'服务暂不可用，请联系维护人员检查服务状态。',
}
export interface ServiceState {
  defaults?:{message:string; expectedAt:number|null}
  now:number; phase:ServicePhase; version:number; message:string; expectedAt:number|null
  queued:number; waiting:number; playing:number
  cycle?:number; clear?:boolean; blocker?:keyof typeof blockers|null
  attempt?:Pick<Job,'status'|'verified'|'file'|'reason'> & {
    jobId:string; startedAt:number; error:string|null
  } | null
}
export function progress(state:ServiceState) {
  return '匹配 ' + state.queued + ' 人 · 等待 ' + state.waiting + ' 桌 · 在局 ' + state.playing + ' 桌'
}
