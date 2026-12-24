import { inject, type InjectionKey } from 'vue'
import type { Member, Page } from './contracts'
import { time } from './contracts'

export const variants = {sichuan:'四川麻将', changsha:'长沙麻将', hongzhong:'红中麻将'}
export const modes = {private:'好友房', match:'全球匹配', practice:'人机练习'}
export const statuses = {online:'在线', offline:'离线', playing:'游戏中', room:'房间内', matching:'匹配中'}
export const penalties = {none:'正常', pending:'待生效', active:'已封禁'}
export const terms = {'1':'1 天','7':'7 天','30':'30 天',permanent:'永久'}
export const roomStates = {waiting:'候场', playing:'游戏中', win:'胡牌展示', over:'结算'}
export const phases = {exchange:'换三张', lack:'定缺', turn:'出牌', claim:'多人响应', win:'胡牌展示', over:'结算'}
export const winds = ['东家','南家','西家','北家']
export const stamp = (at: number | null, fallback = '暂无记录') => at == null ? fallback : time(at)
export const score = (n: number | null) => n == null ? '未记录' : (n > 0 ? '+' : '') + n
export const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('')
export const query = (fields: Record<string,string>) =>
  new URLSearchParams(Object.entries(fields).filter(([,v]) => v !== '')).toString()

export type Area = 'players' | 'rooms' | 'games'
export type Filters = Record<string,string>
export interface Field {
  key:string; label:string; options?:Filters; max?:number; hint?:string
}
export interface Operation {
  label:string; path:string; params:Filters; target:[string,string][]
  fields?:Field[]; warning:string; danger?:boolean
}
export interface Target { area: Area; detail?: Filters; filters?: Filters }
export interface Location extends Target {
  key: string
  draft?: Filters
  page?: number
  snapshot?: string
  back?: boolean
}
export interface Navigation {
  member: Member
  open(target: Target): void
  back(): void
}
export const navigationKey: InjectionKey<Navigation> = Symbol('navigation')
export function useNavigation() {
  const nav = inject(navigationKey)
  if (!nav) throw Error('缺少导航服务')
  return nav
}

interface Ban {
  id:number; status:'pending'|'active'; duration:keyof typeof terms
  startsAt:number|null; expiresAt:number|null
}
export interface BanRecord extends Omit<Ban,'status'> {
  status:Ban['status']|'expired'|'cancelled'|'lifted'
  at:number; actor:number; reason:string; endedAt:number|null; endedBy:number|null; endReason:string|null
}
export interface Note { id:number; at:number; actor:number; text:string }
export interface Player {
  uid:number; name:string; email:string; registeredAt:number|null; lastLoginAt:number|null
  status:keyof typeof statuses; reserved:boolean; protected:boolean; inGame:boolean; version:string
  ban:Ban|null; room:{code:string;instance:string;round:number}|null
}
export interface PlayerDetail { player: Player; stats:{count:number;wins:number;score:number;zimo:number} }

interface Series { number:number; index:number; length:number }
export interface Room {
  code:string; instance:string; version:string; mode:keyof typeof modes; variant:keyof typeof variants
  status:keyof typeof roomStates; round:number; series:Series|null; hostSeat:number|null
  humans:number; online:number; bots:number; active:boolean; createdAt:number|null
  abnormal:string[]; lastProgressAt:number|null
}
export interface RoomDetail {
  room:Room; generatedAt:number; phase:keyof typeof phases|null; turn:number|null; remaining:number|null
  deadline:number|null; coverageSince:number|null; events:{at:number;text:string}[]
  seats:{seat:number;uid:number|null;name:string;bot:boolean;filler:boolean;online:boolean;trustee:boolean;recovering:boolean;latency:number|null}[]
}
export interface Game {
  id:number; endedAt:number|null; mode:keyof typeof modes|null; variant:keyof typeof variants|null
  round:number|null; reason:string|null; anomaly:boolean
}
export interface GamesPage extends Page<Game> {
  snapshot:number; progress:null|{processed:number;total:number}
}
export interface GameDetail extends Game {
  players:{uid:number|null;name:string|null;bot:boolean|null;score:number|null;hu:string|null;won:boolean|null;gang:number|null}[]
  series:null|{
    number:number|null;index:number|null;length:number|null
    members:null|{id:number;name:string|null;bot:boolean|null;total:number|null;hu:number|null;zimo:number|null;gang:number|null}[]
  }
}
