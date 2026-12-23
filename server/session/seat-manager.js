import { createHash, randomBytes } from 'node:crypto'
import { consumeHandoff, grantHandoff } from './takeover.js'

const digest = token => createHash('sha256').update(token).digest('hex')

// The server keeps only digests. A device receives the bearer token in its
// own welcome message, never in a table projection or invitation.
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
    const hash = typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? digest(token) : null
    let player = this.sessions.get(hash)
    if (player && (player.uid !== uid || (lobbyOnly && player.room))) player = undefined
    const owner = this.occupied(uid)
    // A fresh login replaces the old credential even if this client also
    // supplied a copy of it. Only an ordinary same-tab refresh reuses it.
    const handoff = !lobbyOnly && consumeHandoff(owner,ws.accountKey)
    if (handoff) {
      player = owner
      this.sessions.delete(player.tokenHash)
    }
    if (!player || handoff) {
      token = randomBytes(32).toString('hex')
      player ??= {uid, name:user?.name || name, bot:false}
      player.tokenHash = digest(token)
      this.sessions.set(player.tokenHash,player)
    }
    const old = player.ws
    player.ws = ws
    clearTimeout(player.expire)
    player.expire = null
    const restored = !!player.restored
    delete player.restored
    delete player.recovering
    return {player, token, old, handoff, restored}
  }

  forget(player) {
    clearTimeout(player.expire)
    this.sessions.delete(player.tokenHash)
  }
}
