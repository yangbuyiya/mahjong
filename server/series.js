export const lengths = [1, 4, 8, 16]
export const seconds = [10, 15, 20, 30]
const defaultSeconds = 20
const kongTypes = new Set(['gang', 'anGang', 'buGang'])

function member({ memberId: id, name, bot }) {
  return { id, name, bot, total: 0, hu: 0, zimo: 0, gang: 0 }
}

// Membership lasts for one stay in a private room. Seat numbers can change
// between hands, and two players (or two successive bots) can share a name.
export class FriendSeries {
  number = 1
  next = null
  #counter = 0
  #members = new Map()
  #history = []
  #recordedRound = 0
  #seats = null

  constructor({rounds=4,turnSeconds=defaultSeconds}={}) {
    this.length=rounds
    this.seconds=turnSeconds
  }

  // Opening seats point at the running totals, including a departed player
  // whose hand is now played by a stand-in. Persist the links by member id.
  snapshot() {
    return {
      number:this.number, length:this.length, seconds:this.seconds, next:this.next,
      counter:this.#counter, members:[...this.#members.values()], history:this.#history,
      recordedRound:this.#recordedRound, seats:this.#seats?.map(m => m.id) ?? null,
    }
  }

  static restore(data) {
    const series = new FriendSeries()
    series.number = data.number
    series.length = data.length
    series.seconds = data.seconds
    series.next = data.next
    series.#counter = data.counter
    series.#members = new Map(data.members.map(m => [m.id,m]))
    series.#history = data.history
    series.#recordedRound = data.recordedRound
    series.#seats = data.seats?.map(id => series.#members.get(id)) ?? null
    if (series.#seats?.some(m => !m)) throw new Error('约局成员记录不完整')
    return series
  }

  get finished() {
    return this.#history.length === this.length
  }

  configure({ length, seconds: time }, room) {
    if (!lengths.includes(length) || !seconds.includes(time)) return false
    if (!room.game && !this.#history.length) {
      this.length = length
      this.seconds = time
    } else if (room.game?.phase === 'over' && this.finished && !room.players.some(p => p.nextReady)) {
      this.next = { length, seconds: time }
    } else return false
    return true
  }

  turnTime(defaultMs) {
    return this.seconds === defaultSeconds ? defaultMs : this.seconds * 1000
  }

  join(player) {
    player.memberId = ++this.#counter
  }

  // Save the actual opening seats and names before anyone can be replaced by
  // a stand-in. Waiting-room visitors never become part of the report.
  begin(players) {
    this.#seats = players.map(p => {
      if (!this.#members.has(p.memberId)) this.#members.set(p.memberId, member(p))
      return this.#members.get(p.memberId)
    })
  }

  settle(round, game) {
    if (game.phase !== 'over' || round <= this.#recordedRound) return
    const scores = game.players.map(({ score }, i) => {
      const m = this.#seats[i]
      m.total += score
      return { id: m.id, score }
    })
    for (const w of game.statement.winners) {
      this.#seats[w.seat].hu++
      if (w.type === 'zimo') this.#seats[w.seat].zimo++
    }
    // An exposed kong has one payer. A concealed or added kong can have three.
    const counted = new Set()
    for (const t of game.statement.transfers) {
      if (!kongTypes.has(t.type) || counted.has(t.seq)) continue
      counted.add(t.seq)
      this.#seats[t.to].gang++
    }
    this.#recordedRound = round
    this.#history.push({ round, variant: game.variant, scores })
    if (this.finished) this.next = { length: this.length, seconds: this.seconds }
  }

  // Called only after all remaining humans are online and ready.
  advance() {
    this.#seats = null
    if (!this.finished) return
    this.number++
    this.length = this.next.length
    this.seconds = this.next.seconds
    this.next = null
    this.#members.clear()
    this.#history = []
  }

  view(players, over) {
    const active = new Set(players.filter(p => !p.bot || p.filler).map(p => p.memberId))
    const list = over ? [...this.#members.values()] : players.map(p => this.#members.get(p.memberId) ?? member(p))
    return {
      number: this.number, length: this.length, seconds: this.seconds,
      index: this.#history.length + (over ? 0 : 1), finished: this.finished,
      members: list.map(m => ({ ...m, active: active.has(m.id) })),
      ...(over && { history: this.#history }),
      ...(this.finished && { next: this.next }),
    }
  }
}
