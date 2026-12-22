import { randomInt } from 'node:crypto'
import { createWinEvent } from './win-event.js'

const seats = [0, 1, 2, 3]
const wind = '东南西北'
const suits = '万筒条'
const dragon = 27
const suitOf = t => Math.floor(t / 9)
const nameOf = t => t === dragon ? '红中' : '一二三四五六七八九'[t % 9] + suits[suitOf(t)]
const isJiang = t => [1, 4, 7].includes(t % 9)
const birdSeat = t => (t % 9) % 4
const redHit = t => t === dragon || birdSeat(t) === 0
const sort = hand => hand.sort((a, b) => a - b)
const active = g => seats.filter(i => !g.players[i].won)
const remove = (hand, tile) => hand.splice(hand.indexOf(tile), 1)

export function createGame(variant = 'sichuan') {
  if (!['sichuan', 'changsha', 'hongzhong'].includes(variant)) throw new Error('未知玩法')
  const exchange = variant === 'sichuan'
  const types = variant === 'hongzhong' ? 28 : 27
  const wall = Array.from({ length: types * 4 }, (_, i) => i % types)
  for (let i = wall.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[wall[i], wall[j]] = [wall[j], wall[i]]
  }
  const players = seats.map(i => ({
    hand: sort(wall.splice(0, i === 0 ? 14 : 13)),
    lack: null, choice: null, discards: [], melds: [], won: false, score: 0,
  }))
  return {
    variant, wall, players, birds: [], step: 1, phase: exchange ? 'exchange' : 'turn',
    turn: 0, drawn: null, last: null, direction: exchange ? randomInt(1, 4) : null,
    robKong: false, afterCall: false, call: null, win: null,
    logs: [exchange ? '东家坐庄，请选三张同花色的牌' : '东家坐庄，先出牌'],
  }
}

function counts(tiles) {
  const bins = Array(28).fill(0)
  for (const tile of tiles) bins[tile]++
  return bins
}

function runs(t) {
  const starts = []
  for (let s = t - 2; s <= t; s++) {
    if (suitOf(s) === suitOf(t) && s % 9 <= 6) starts.push(s)
  }
  return starts
}

// Resolve the first remaining natural tile. A wildcard may fill the beginning,
// middle or end of a run, but a run must stay in one suit.
function sets(bins, wild) {
  const t = bins.findIndex(n => n > 0)
  if (t === -1) return wild % 3 === 0
  const n = Math.min(3, bins[t])
  if (n + wild >= 3) {
    const rest = bins.slice()
    rest[t] -= n
    if (sets(rest, wild - (3 - n))) return true
  }
  for (const start of runs(t)) {
    if (t !== start && !wild) continue
    const rest = bins.slice()
    let left = wild
    for (let j = start; j < start + 3; j++) {
      if (rest[j]) rest[j]--
      else left--
    }
    if (left >= 0 && sets(rest, left)) return true
  }
  return false
}

function normalHand(bins, wild, requireJiang) {
  if (wild >= 2 && sets(bins, wild - 2)) return true
  for (let t = 0; t < bins.length; t++) {
    if (!bins[t] || bins[t] + wild < 2 || (requireJiang && !isJiang(t))) continue
    const rest = bins.slice()
    const n = Math.min(2, bins[t])
    rest[t] -= n
    if (sets(rest, wild - (2 - n))) return true
  }
  return false
}

function winningHand(variant, player, tiles) {
  if (tiles.length !== 14 - 3 * player.melds.length ||
      tiles.some(t => suitOf(t) === player.lack)) return null
  const bins = counts(tiles)
  const wild = bins.pop()
  const pairs = !player.melds.length && bins.filter(n => n % 2).length <= wild
  if (variant === 'hongzhong') {
    if (!pairs && !normalHand(bins, wild, false)) return null
    return { points: 2, label: pairs ? '七对' : '平胡' }
  }
  const suit = suitOf(tiles[0])
  const pure = tiles.every(t => suitOf(t) === suit) && player.melds.every(m => suitOf(m.tile) === suit)
  const pungs = !player.melds.some(m => m.type === 'chi') &&
    bins.every(n => [0, 2, 3].includes(n)) && bins.filter(n => n === 2).length === 1
  if (variant === 'changsha') {
    const jiang = tiles.every(isJiang) && player.melds.every(m => m.type !== 'chi' && isJiang(m.tile))
    if (!jiang && !pairs && !normalHand(bins, 0, !pure && !pungs)) return null
    const big = jiang ? '将将胡' : pairs ? '七对' : pure ? '清一色' : pungs ? '碰碰胡' : ''
    return big ? { points: 6, label: '大胡 · ' + big } : { points: 1, label: '小胡' }
  }
  if (!pairs && !normalHand(bins, 0, false)) return null
  let points = pairs ? 4 : pungs ? 2 : 1
  let label = pairs ? '七对' : pungs ? '碰碰胡' : '平胡'
  if (pure) {
    points *= 4
    label = label === '平胡' ? '清一色' : '清一色' + label
  }
  return { points, label }
}

function options(g, i) {
  const p = g.players[i]
  if (!p || p.won || p.choice || g.phase === 'over' || g.phase === 'win') return null
  if (g.phase === 'exchange') return { exchange: true }
  if (g.phase === 'lack') return { lack: true }
  if (g.phase === 'claim') {
    const { seat, tile } = g.last
    if (seat === i || tile === dragon || suitOf(tile) === p.lack) return null
    const result = {}
    if (g.variant !== 'hongzhong' && winningHand(g.variant, p, [...p.hand, tile])) result.hu = true
    // Only wins interrupt a supplemental kong or the final discard.
    if (!g.robKong && g.wall.length) {
      const copies = p.hand.filter(t => t === tile).length
      if (copies >= 2) result.peng = true
      if (copies === 3) result.gang = [tile]
      if (g.variant === 'changsha' && i === (seat + 1) % 4) {
        const chi = runs(tile).filter(start =>
          [start, start + 1, start + 2].every(t => t === tile || p.hand.includes(t)))
        if (chi.length) result.chi = chi
      }
    }
    return Object.keys(result).length ? { ...result, pass: true } : null
  }
  if (i !== g.turn) return null
  const missing = p.hand.filter(t => suitOf(t) === p.lack)
  const result = { discard: [...new Set(missing.length ? missing : p.hand)] }
  if (g.afterCall) return result
  if (winningHand(g.variant, p, p.hand)) result.hu = true
  if (g.wall.length) {
    const bins = counts(p.hand)
    const kongs = [...new Set(p.hand)].filter(t => t !== dragon && suitOf(t) !== p.lack &&
      (bins[t] === 4 || p.melds.some(m => m.type === 'peng' && m.tile === t)))
    if (kongs.length) result.gang = kongs
  }
  return result
}

export function view(g, seat) {
  const hand = g.players[seat].hand.slice()
  return {
    variant: g.variant, phase: g.phase, turn: g.turn, remaining: g.wall.length, hand,
    drawn: seat === g.turn ? g.drawn : null,
    players: g.players.map(p => ({
      count: p.hand.length, lack: p.lack, discards: p.discards.slice(),
      melds: p.melds.map(m => ({ ...m })), won: p.won, score: p.score,
      ready: ['exchange', 'lack'].includes(g.phase) && !!p.choice,
    })),
    last: g.last && { ...g.last }, call: g.call && { ...g.call },
    win: g.win, options: options(g, seat), logs: g.logs.slice(),
    reason: g.reason, birds: g.birds.slice(),
  }
}

// Only confirmed public events get a sequence number. A draw or a pass can
// advance the turn without changing the most recent announcement.
function announce(g, type, tile) {
  g.call = { seq: (g.call?.seq ?? 0) + 1, type }
  if (type === 'discard') g.call.tile = tile
}

function advance(g, phase) {
  g.step++
  g.phase = phase
  for (const p of g.players) p.choice = null
}

function opening(g, i, action) {
  const p = g.players[i]
  if (g.phase === 'exchange') {
    const tiles = action.tiles
    if (!Array.isArray(tiles) || tiles.length !== 3) throw new Error('请选择三张牌')
    const bins = counts(p.hand)
    for (const t of tiles) {
      if (!Number.isInteger(t) || !bins[t] || suitOf(t) !== suitOf(tiles[0])) {
        throw new Error('请从手牌中选择三张同花色的牌')
      }
      bins[t]--
    }
    p.choice = { tiles: tiles.slice() }
  } else {
    if (![0, 1, 2].includes(action.suit)) throw new Error('请选择万、筒或条')
    p.choice = { suit: action.suit }
  }
  if (g.players.some(q => !q.choice)) return
  if (g.phase === 'exchange') {
    for (const q of g.players) for (const t of q.choice.tiles) remove(q.hand, t)
    for (const j of seats) {
      const receiver = g.players[(j + g.direction) % 4]
      receiver.hand.push(...g.players[j].choice.tiles)
      sort(receiver.hand)
    }
    g.logs.push(['', '顺位换牌', '对家换牌', '逆位换牌'][g.direction] + '，请定缺')
    advance(g, 'lack')
  } else {
    for (const q of g.players) q.lack = q.choice.suit
    g.logs.push('定缺完成，东家先出')
    advance(g, 'turn')
  }
}

function finish(g, reason) {
  g.reason = reason
  g.logs.push(reason)
  advance(g, 'over')
}

function draw(g, i) {
  g.turn = i
  g.drawn = g.wall.pop()
  g.afterCall = false
  g.players[i].hand.push(g.drawn)
  advance(g, 'turn')
}

function next(g, from) {
  if (g.variant !== 'sichuan' && g.players.some(p => p.won)) {
    return finish(g, g.players.filter(p => p.won).length > 1 ? '一炮多响' : '胡牌结算')
  }
  if (active(g).length <= 1) return finish(g, '三家已胡')
  if (!g.wall.length) return finish(g, '牌墙已空')
  let i = from
  do { i = (i + 1) % 4 } while (g.players[i].won)
  draw(g, i)
}

function pay(g, recipient, payers, amount) {
  for (const i of payers) g.players[i].score -= amount
  const gain = payers.length * amount
  g.players[recipient].score += gain
  return gain
}

// Reveal one shared pair of birds per winning event, even with several winners.
function birds(g) {
  if (g.variant === 'sichuan') return
  g.birds = g.wall.splice(-2).reverse()
  const names = g.birds.map(t => nameOf(t) + (g.variant === 'changsha'
    ? '落' + wind[birdSeat(t)] + '家' : redHit(t) ? '中鸟' : '未中'))
  g.logs.push((g.variant === 'changsha' ? '扎鸟' : '抓鸟') + ' · ' + (names.join('、') || '无余牌'))
}

function win(g, i, from) {
  const p = g.players[i]
  const self = i === from
  const { points, label } = winningHand(g.variant, p, self ? p.hand : [...p.hand, g.last.tile])
  p.won = true
  const payers = self ? active(g) : [from]
  let gain = 0
  for (const payer of payers) {
    let due = points
    if (g.variant === 'changsha') {
      const hits = g.birds.filter(t => [i, payer].includes(birdSeat(t))).length
      due *= 2 ** hits
    } else if (g.variant === 'hongzhong') {
      due += g.birds.filter(redHit).length
    } else if (self) due++
    gain += pay(g, i, [payer], due)
  }
  const how = self
    ? (g.drawn === null ? '起手自摸' : '自摸' + nameOf(g.drawn))
    : (g.robKong ? '抢杠胡' : '胡') + '（' + wind[from] + '家' + nameOf(g.last.tile) + '）'
  g.logs.push(wind[i] + '家' + how + ' · ' + label + ' +' + gain)
}

// Settle once, then leave the wall untouched until the room releases the turn.
function presentWin(g, winners, from) {
  const self = from === null
  const tile = self ? g.drawn : g.last.tile
  const before = g.players.map(p => p.score)
  birds(g)
  for (const i of winners) win(g, i, from ?? i)
  announce(g, self ? 'zimo' : g.robKong ? 'qiangganghu' : 'hu')
  g.win = createWinEvent({
    call: g.call, tile, from, winners, before, after: g.players.map(p => p.score),
  })
  if (self) {
    sort(g.players[winners[0]].hand)
    g.last = null
  }
  g.drawn = null
  g.robKong = false
  advance(g, 'win')
}

// Only the room timer calls this. It is deliberately not a player action.
export function resumeWin(g) {
  if (g.phase !== 'win') return
  const { from, winners } = g.win
  g.win = null
  next(g, from ?? winners[0])
}

function kong(g, i, type, tile) {
  const p = g.players[i]
  if (type === 'buGang') {
    p.melds.find(m => m.type === 'peng' && m.tile === tile).type = type
    remove(p.hand, tile)
  } else {
    p.melds.push({ type, tile })
    p.hand = p.hand.filter(t => t !== tile)
  }
  sort(p.hand)
  const payers = type === 'gang' ? [g.last.seat] : active(g).filter(j => j !== i)
  const gain = pay(g, i, payers, type === 'buGang' ? 1 : 2)
  const label = { gang: '明杠', buGang: '补杠', anGang: '暗杠' }[type]
  g.logs.push(wind[i] + '家' + label + nameOf(tile) + ' +' + gain)
  announce(g, type === 'anGang' ? 'anGang' : 'gang')
  g.last = null
  g.robKong = false
  draw(g, i)
}

function resolve(g) {
  if (seats.some(i => options(g, i))) return
  const { seat, tile } = g.last
  const source = g.players[seat]
  const winners = seats.filter(i => g.players[i].choice?.type === 'hu')
  if (winners.length) {
    if (g.robKong) {
      remove(source.hand, tile)
      sort(source.hand)
      source.discards.push(tile)
    }
    return presentWin(g, winners, seat)
  }
  if (g.robKong) return kong(g, seat, 'buGang', tile)
  // Only one opponent can hold two or more copies of this tile.
  const i = seats.find(j => ['peng', 'gang'].includes(g.players[j].choice?.type)) ??
    seats.find(j => g.players[j].choice?.type === 'chi')
  if (i === undefined) return next(g, seat)
  const p = g.players[i]
  source.discards.pop()
  if (p.choice.type === 'gang') return kong(g, i, 'gang', tile)
  if (p.choice.type === 'chi') {
    const start = p.choice.tile
    for (let t = start; t < start + 3; t++) if (t !== tile) remove(p.hand, t)
    p.melds.push({ type: 'chi', tile: start })
    g.logs.push(wind[i] + '家吃' + nameOf(tile) + '（' + nameOf(start) + '至' + nameOf(start + 2) + '）')
  } else {
    remove(p.hand, tile)
    remove(p.hand, tile)
    p.melds.push({ type: 'peng', tile })
    g.logs.push(wind[i] + '家碰' + nameOf(tile))
  }
  announce(g, p.choice.type)
  g.turn = i
  g.afterCall = true
  g.last = null
  advance(g, 'turn')
}

function move(g, i, type, tile) {
  const p = g.players[i]
  if (type === 'hu') return presentWin(g, [i], null)
  g.drawn = null
  if (type === 'gang') {
    if (p.hand.filter(t => t === tile).length === 4) return kong(g, i, 'anGang', tile)
    g.robKong = true
  } else {
    remove(p.hand, tile)
    sort(p.hand)
    p.discards.push(tile)
    g.logs.push(wind[i] + '家打出' + nameOf(tile))
    announce(g, 'discard', tile)
  }
  g.last = { seat: i, tile }
  advance(g, 'claim')
  resolve(g)
}

export function act(g, seat, action) {
  if (!seats.includes(seat)) throw new Error('座位无效')
  const allowed = options(g, seat)
  const type = action?.type
  if (!allowed || typeof type !== 'string' || !Object.hasOwn(allowed, type)) {
    throw new Error('当前不能执行此操作')
  }
  if (Array.isArray(allowed[type]) && !allowed[type].includes(action.tile)) {
    throw new Error('请选择可操作的牌')
  }
  if (g.phase === 'exchange' || g.phase === 'lack') return opening(g, seat, action)
  if (g.phase === 'claim') {
    g.players[seat].choice = { type, tile: action.tile }
    return resolve(g)
  }
  move(g, seat, type, action.tile)
}

// A bot uses its own hand and legal moves only. Prefer live waits, then retain
// pairs, complete runs and connected middle tiles over isolated edges.
function strength(bins, tile) {
  if (tile === dragon) return 1000
  const near = d => suitOf(tile + d) === suitOf(tile) && bins[tile + d] ? 1 : 0
  const runs = near(-2) * near(-1) + near(-1) * near(1) + near(1) * near(2)
  return (bins[tile] - 1) * 6 + runs * 8 + (near(1) + near(-1)) * 3 +
    near(-2) + near(2) - Math.abs(4 - tile % 9) / 10
}

function waits(variant, p, discard) {
  const tiles = p.hand.slice()
  remove(tiles, discard)
  if (tiles.some(t => suitOf(t) === p.lack)) return 0
  const bins = counts(tiles)
  for (const m of p.melds) {
    if (m.type === 'chi') {
      for (let t = m.tile; t < m.tile + 3; t++) bins[t]++
    } else bins[m.tile] += m.type === 'peng' ? 3 : 4
  }
  bins[discard]++
  let outs = 0
  const types = variant === 'hongzhong' ? 28 : 27
  for (let t = 0; t < types; t++) {
    if (bins[t] < 4 && winningHand(variant, p, [...tiles, t])) outs += 4 - bins[t]
  }
  return outs
}

export function autoAction(g, seat) {
  const o = options(g, seat)
  if (!o) return null
  const p = g.players[seat]
  const bins = counts(p.hand)
  if (o.exchange || o.lack) {
    const groups = [0, 1, 2].map(suit => ({
      suit, tiles: p.hand.filter(t => suitOf(t) === suit),
    })).sort((a, b) => a.tiles.length - b.tiles.length)
    if (o.lack) return { type: 'lack', suit: groups[0].suit }
    const { tiles } = groups.find(group => group.tiles.length >= 3)
    tiles.sort((a, b) => strength(bins, a) - strength(bins, b))
    return { type: 'exchange', tiles: tiles.slice(0, 3) }
  }
  if (o.hu) return { type: 'hu' }
  if (o.gang) return { type: 'gang', tile: o.gang[0] }
  if (o.peng && strength(bins, g.last.tile) < 14) return { type: 'peng' }
  if (o.chi) {
    const tile = o.chi.find(start => [start, start + 1, start + 2].every(t =>
      t === g.last.tile || strength(bins, t) < 8))
    if (tile !== undefined) return { type: 'chi', tile }
  }
  if (o.pass) return { type: 'pass' }
  const ranked = o.discard.map(tile => ({
    tile, score: waits(g.variant, p, tile) * 100 - strength(bins, tile),
  }))
  ranked.sort((a, b) => b.score - a.score)
  return { type: 'discard', tile: ranked[0].tile }
}
