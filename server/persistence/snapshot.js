import { FriendSeries } from '../series.js'
import { createWinWindow } from '../win-window.js'

const version = 1
const remaining = (deadline,now) => deadline == null ? null : Math.max(0,deadline-now)
const resume = (duration,now) => duration == null ? null : now+duration

// Older snapshots have no start time. Never give them a partial duration.
export function playedTime(room,now) {
  if (room.playedMs == null) return undefined
  return room.playedMs + Math.max(0,now-(room.playingSince ?? now))
}

// The game engine consists of JSON values. Room and seat objects also carry
// live sockets, timers, bearer tokens and cycles; never stringify those objects.
export function snapshot(room,now) {
  const {mode,variant,round,players,game,series} = room
  const info = JSON.stringify({
    version,mode,variant,round,createdAt:room.createdAt,waitFriends:room.waitFriends,hasHand:!!game,
    host:players.indexOf(room.host),
    successors:room.successors ? [...room.successors].map(p=>players.indexOf(p)) : null,
  })
  const seats = JSON.stringify(players.map(p=>{
    const {name,memberId,bot,filler} = p
    if (bot) return {name,memberId,bot,filler}
    if (!p.tokenHash) throw new Error('缺少座位凭据摘要')
    return {
      name,memberId,bot:false,uid:p.uid,tokenHash:p.tokenHash,controller:p.controller,
      nextReady:!!p.nextReady,trustee:!!p.trustee,
      trusteeDelay:p.trustee ? remaining(p.trusteeAt,now) : null,
    }
  }))
  const hand = game ? JSON.stringify({
    game,handId:room.handId,id:room.id,roster:room.roster,
    playedMs:playedTime(room,now),
    duration:remaining(room.deadline,now), botDelay:remaining(room.botAt,now),
    winDelay:remaining(room.winWindow?.endsAt,now),
  }) : null
  return {info,seats,hand,series:series ? JSON.stringify(series.snapshot()) : null}
}

export function restoreRoom({code,info,seats,hand,series},now) {
  const {version:saved,mode,variant,round,createdAt,host,successors,waitFriends,hasHand} = JSON.parse(info)
  if (saved !== version) throw new Error('不支持的牌局版本')
  const players = JSON.parse(seats)
  if (!Array.isArray(players) || !players.length || players.length > 4 ||
      !['private','practice','match'].includes(mode) || (mode==='private') !== !!series ||
      hasHand !== !!hand || host >= players.length || host < -1 ||
      successors?.some(i=>!players[i]) ||
      !['sichuan','changsha','hongzhong'].includes(variant) || !Number.isInteger(round)) {
    throw new Error('房间记录不完整')
  }
  const room = {code,mode,variant,round,players}
  if (Number.isSafeInteger(createdAt) && createdAt>0) room.createdAt=createdAt
  if (series) {
    room.series = FriendSeries.restore(JSON.parse(series))
    room.waitFriends = waitFriends
    room.host = players[host] ?? null
    room.successors = successors && new Set(successors.map(i=>players[i]))
  }
  for (const p of players) {
    if (p.bot) continue
    if (!p.tokenHash) throw new Error('无法恢复座位')
    p.room = room
    p.trusteeAt = resume(p.trusteeDelay,now)
    delete p.trusteeDelay
  }
  if (hand) {
    const {game,handId,id,roster,duration,botDelay,winDelay,playedMs} = JSON.parse(hand)
    if (!handId || !id || players.length !== 4 || game.players.length !== 4 ||
        !Array.isArray(game.wall) || !Number.isInteger(game.step) ||
        (game.phase==='win' && (!game.win || !Number.isFinite(winDelay))) ||
        (!['win','over'].includes(game.phase) && !Number.isFinite(duration)) ||
        !['exchange','lack','turn','claim','win','over'].includes(game.phase)) {
      throw new Error('牌局记录不完整')
    }
    if (Number.isSafeInteger(playedMs) && playedMs>=0) {
      room.playedMs = playedMs
      if (game.phase!=='over') room.playingSince = now
    }
    Object.assign(room,{game,handId,id,roster,step:game.step,
      deadline:resume(duration,now),botAt:resume(botDelay,now),
      winWindow:game.phase==='win' ? createWinWindow(round,game.step,now,winDelay) : null,
    })
  } else if (!series) {
    throw new Error('缺少对局数据')
  }
  return room
}
