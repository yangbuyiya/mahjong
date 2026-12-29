import { createHash, randomBytes } from 'node:crypto'
import { consumeHandoff, grantHandoff } from './takeover.js'

const digest = token => createHash('sha256').update(token).digest('hex')

// The server keeps only digests. A device receives the bearer token in its
// own welcome message, never in a table projection or invitation. Once a
// transfer succeeds the old digest is gone, so a stale token can never
// restore or reclaim the seat again.
export class SeatManager {
  sessions = new Map()

  restore(player) {
    if (!player.tokenHash || this.sessions.has(player.tokenHash) ||
        (player.uid && this.occupied(player.uid))) throw new Error('恢复座位冲突')
    this.sessions.set(player.tokenHash,player)
  }

  occupied(uid, except) {
    if (!uid) return
    for (const player of this.sessions.values()) {
      if (player !== except && player.uid === uid && player.room) return player
    }
  }

  login(uid,key) {
    grantHandoff(this.occupied(uid),key)
  }

  attach(ws,user,token,name,lobbyOnly=false) {
    const uid = user?.uid
    const key = ws.accountKey
    const hash = typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? digest(token) : null
    let player = this.sessions.get(hash)
    const controller = key && digest(key)
    if (player && (player.uid !== uid || (lobbyOnly && player.room) ||
        (player.controller && player.controller !== controller))) player = undefined
    const owner = !lobbyOnly && this.occupied(uid)
    const grant = consumeHandoff(owner,key)
    // A cookie alone can restore only the last controller's disconnected seat.
    // A fresh login can move an already unoccupied seat, never an active one.
    const resume = owner && owner !== player && !owner.ws &&
      ((controller && controller === owner.controller && !player) || grant?.offline)
    if (resume) {
      player = owner
      this.sessions.delete(owner.tokenHash)
    }
    if (!player || resume) {
      player ??= {uid, name:user?.name || name, bot:false}
      token = randomBytes(32).toString('hex')
      player.tokenHash = digest(token)
      this.sessions.set(player.tokenHash,player)
    }
    const old = player.ws
    player.ws = ws
    if (controller) player.controller = controller
    clearTimeout(player.expire)
    player.expire = null
    const restored = !!player.restored || !!resume
    delete player.restored
    delete player.recovering
    const pending = owner && owner !== player ? owner : null
    return {player, token, old, pending, handoff:!!(resume && grant), restored,
      offer:pending && grant && ws.canConfirm ? this.offer(player,grant.until) : null}
  }

  // A challenge lives on the requesting socket only. The seat token hash
  // identifies the control generation, including after a server restart.
  offer(player,until=Date.now()+60000) {
    const ws = player.ws
    const owner = this.occupied(player.uid,player)
    if (!ws?.canConfirm || !ws.accountKey || !owner || player.room) return
    const id = randomBytes(16).toString('hex')
    const room = owner.room
    ws.seatOffer = {id,until,key:ws.accountKey,owner,room,round:room.round,
      seat:room.players.indexOf(owner),controller:owner.ws,hash:owner.tokenHash}
    return {id,remainingMs:Math.max(0,until-Date.now())}
  }

  verify(player,id) {
    const ws = player.ws, offer = ws.seatOffer
    if (!offer || id !== offer.id) return
    delete ws.seatOffer
    const {owner,room} = offer
    if (player.room || !ws.accountKey || offer.key !== ws.accountKey || offer.until <= Date.now() ||
        owner !== this.occupied(player.uid,player) || owner.room !== room ||
        room.round !== offer.round || room.players[offer.seat] !== owner ||
        owner.ws !== offer.controller || owner.tokenHash !== offer.hash) return
    return owner
  }

  // Stage the new seat for the synchronous snapshot. Storage failure discards
  // all live objects and reloads the previous durable credentials.
  transfer(owner,pending,ws) {
    this.forget(pending)
    this.forget(owner)
    pending.ws = null
    delete owner.handoff
    delete owner.restored
    delete owner.recovering
    const token = randomBytes(32).toString('hex')
    owner.controller = digest(ws.accountKey)
    owner.tokenHash = digest(token)
    owner.ws = ws
    this.sessions.set(owner.tokenHash,owner)
    return token
  }

  forget(player) {
    clearTimeout(player.expire)
    this.sessions.delete(player.tokenHash)
  }
}
