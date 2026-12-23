import { randomUUID } from 'node:crypto'
import { FriendError } from './store.js'

// Tokens belong to a single viewer and a single hand. Sorting the results or
// reusing a room code never changes the account at the opening seat.
export class SettlementContacts {
  grants = new WeakMap()

  constructor(store) { this.store = store }

  items(viewer) {
    const room = viewer.room
    if (!room || room.game?.phase !== 'over' || room.mode === 'practice' || !room.roster) return []
    const {handId,players,roster} = room
    if (roster.seats[players.indexOf(viewer)]?.uid !== viewer.uid) return []
    let grants = this.grants.get(viewer)
    if (grants?.handId !== handId) {
      grants = {handId,tokens:new Map()}
      this.grants.set(viewer,grants)
    }
    const items = []
    for (const [seat,p] of players.entries()) {
      const target = roster.seats[seat].uid
      if (!target || p.bot || p.uid !== target || !this.store.canRequest(viewer.uid,target)) {
        grants.tokens.delete(seat)
        continue
      }
      if (!grants.tokens.has(seat)) grants.tokens.set(seat,randomUUID())
      items.push({seat,id:grants.tokens.get(seat)})
    }
    return items
  }

  resolve(viewer,id) {
    const match = this.items(viewer).find(item=>item.id===id)
    if (!match) throw new FriendError('结算已变化或该牌友不可添加')
    return viewer.room.roster.seats[match.seat].uid
  }
}
