import { count } from './contracts'
import { bytes } from './database'

type Sample = number | null
export const sources = {off:'未接入',ok:'正常',error:'不可用',stale:'已过期',reset:'计数已重置'}
export const categories = {
  gameConnection:'游戏连接异常', voiceConnection:'语音信令异常',
  game:'游戏处理异常', storage:'存储故障', affected:'存储故障影响的连接',
}
export interface Monitoring {
  now:number; version:string; service:'ok'|'unavailable'
  process:{sampledAt:number; cpuPercent:Sample; rssBytes:number; uptimeSeconds:number}
  gameConnections:number; voiceConnections:number; onlineAccounts:Sample; onlineGuests:Sample
  host:{
    status:Exclude<keyof typeof sources,'reset'>; sampledAt:Sample
    cpuPercent:Sample; cores:Sample; memoryTotal:Sample; memoryAvailable:Sample
    load1:Sample; load5:Sample; load15:Sample; diskTotal:Sample; diskAvailable:Sample
    rxBps:Sample; txBps:Sample; uptimeSeconds:Sample; network:'unset'|'waiting'|'ok'|'error'
  }
  since:number; faults:Record<keyof typeof categories,{count:number;lastAt:Sample}>
}
export const deployments = {ok:'已启用',off:'部署已停用',missing:'未配置',invalid:'配置无效',relay_missing:'缺少有效中转配置'}
export const admission = {ok:'允许加入',maintenance:'正式维护中',unavailable:'服务不可用',disabled:'运营已关闭',deployment:'部署受限'}
export interface Voice {
  now:number; version:number; available:boolean; enabled:boolean
  deployment:keyof typeof deployments; policy:'auto'|'relay'|null; turnConfigured:boolean
  reason:keyof typeof admission; participants:number; rooms:number; voiceConnections:number
  turn:{status:keyof typeof sources; sampledAt:Sample; receivedBytes:Sample; sentBytes:Sample}
}
export interface Settings {
  version:number; available:boolean; rounds:number; turnSeconds:number
  matchEnabled:boolean; practiceEnabled:boolean; maintenanceMessage:string; maintenanceMinutes:Sample
  roundOptions:number[]; turnOptions:number[]
}
export const labels = {
  rounds:'默认局数',turnSeconds:'出牌秒数',matchEnabled:'全球匹配',practiceEnabled:'人机练习',
  maintenanceMessage:'维护说明',maintenanceMinutes:'预计时长',enabled:'全服语音',
}
export type Field = keyof typeof labels
export function settingValue(field:Field,value:string|number) {
  switch(field) {
    case 'rounds': return value+' 局'
    case 'turnSeconds': return value+' 秒'
    case 'maintenanceMinutes': return Number(value) ? value+' 分钟' : '不预填'
    case 'maintenanceMessage': return String(value || '不预填')
    default: return Number(value) ? '开启' : '关闭'
  }
}
export function changeText(field:Field,before:string|number,after:string|number) {
  return settingValue(field,before)+' → '+settingValue(field,after)
}
export function uptime(seconds:Sample) {
  if (seconds == null) return '不可用'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  if (days) return count(days)+' 天 '+hours+' 小时'
  if (hours) return hours+' 小时 '+minutes+' 分'
  return minutes+' 分 '+Math.floor(seconds % 60)+' 秒'
}
export const percent = (cpu:Sample) => cpu == null ? '等待采样' : count(cpu)+'%'
export const capacity = (size:Sample) => size == null ? '不可用' : bytes(size)
export function speed(host:Monitoring['host'],value:Sample) {
  if (host.network==='unset') return '未指定网卡'
  if (host.network==='waiting') return '等待采样'
  if (host.network==='error' || value == null) return '不可用'
  return bytes(value)+'/s'
}
