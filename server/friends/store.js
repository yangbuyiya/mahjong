import { randomUUID } from 'node:crypto'

export class FriendError extends Error {}

const unavailable = '未找到可联系的玩家'
const expired = '申请已处理或已失效'
const minute = 60000

function checkId(uid) {
  if (!Number.isSafeInteger(uid) || uid < 1) throw new FriendError('请输入完整的玩家编号')
}

// Quotas follow the account across devices. Only authenticated accounts
// allocate a bucket, and lookups in the UI never consume the request quota.
function createQuota(now) {
  const windows = new Map()
  let nextSweep = 0
  return uid => {
    const at = now()
    if (at >= nextSweep) {
      for (const [id, times] of windows) if (times.at(-1) <= at - minute) windows.delete(id)
      nextSweep = at + minute
    }
    const times = windows.get(uid) ?? []
    while (times[0] <= at - minute) times.shift()
    if (times.length >= 30) throw new FriendError('操作较频繁，请稍后再试')
    times.push(at)
    windows.set(uid,times)
  }
}

export function createFriendStore(db,now=Date.now) {
  // Store a single row per unordered pair. Reapplying after a rejection
  // gets a fresh id, so an old device cannot approve the new request.
  db.exec(`
    CREATE TABLE IF NOT EXISTS friend_pairs (
      low INTEGER NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
      high INTEGER NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
      sender INTEGER NOT NULL CHECK(sender IN (low,high)),
      request_id TEXT NOT NULL UNIQUE,
      accepted INTEGER NOT NULL DEFAULT 0 CHECK(accepted IN (0,1)),
      PRIMARY KEY(low,high), CHECK(low < high)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS friend_pairs_high ON friend_pairs(high,low);
    CREATE TABLE IF NOT EXISTS friend_blocks (
      owner INTEGER NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
      target INTEGER NOT NULL REFERENCES accounts(uid) ON DELETE CASCADE,
      PRIMARY KEY(owner,target), CHECK(owner <> target)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS friend_preferences (
      uid INTEGER PRIMARY KEY REFERENCES accounts(uid) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
    ) STRICT;
  `)
  const account = db.prepare('SELECT uid,name FROM accounts WHERE uid=?')
  const getPair = db.prepare('SELECT sender,accepted FROM friend_pairs WHERE low=? AND high=?')
  const getBlock = db.prepare('SELECT 1 FROM friend_blocks WHERE owner=? AND target=?')
  const getAll = db.prepare(`SELECT uid,name,sender,accepted,request_id FROM friend_pairs
    JOIN accounts ON uid=CASE WHEN low=? THEN high ELSE low END
    WHERE low=? OR high=? ORDER BY uid`)
  const getBlocked = db.prepare(`SELECT uid,name FROM friend_blocks JOIN accounts ON uid=target
    WHERE owner=? ORDER BY uid`)
  const getPreference = db.prepare('SELECT enabled FROM friend_preferences WHERE uid=?')
  const putPreference = db.prepare(`INSERT INTO friend_preferences(uid,enabled) VALUES (?,?)
    ON CONFLICT(uid) DO UPDATE SET enabled=excluded.enabled`)
  const add = db.prepare('INSERT INTO friend_pairs(low,high,sender,request_id) VALUES (?,?,?,?)')
  const pending = 'WHERE request_id=? AND accepted=0 AND sender<>? AND ? IN (low,high) RETURNING sender'
  const approve = db.prepare('UPDATE friend_pairs SET accepted=1 ' + pending)
  const reject = db.prepare('DELETE FROM friend_pairs ' + pending)
  const remove = db.prepare('DELETE FROM friend_pairs WHERE low=? AND high=? AND accepted=1')
  const clear = db.prepare('DELETE FROM friend_pairs WHERE low=? AND high=?')
  const block = db.prepare('INSERT INTO friend_blocks(owner,target) VALUES (?,?)')
  const unblock = db.prepare('DELETE FROM friend_blocks WHERE owner=? AND target=?')
  const limitSearch = createQuota(now)
  const limitRequest = createQuota(now)

  function checkOwner(uid) {
    checkId(uid)
    if (!account.get(uid)) throw new FriendError('请先登录')
  }

  function relation(uid,target) {
    checkId(uid)
    checkId(target)
    if (uid===target) return 'self'
    if (getBlock.get(uid,target)) return 'blocked'
    if (getBlock.get(target,uid)) return 'unavailable'
    const row = getPair.get(Math.min(uid,target),Math.max(uid,target))
    if (!row) return 'none'
    if (row.accepted) return 'friend'
    return row.sender===uid ? 'outgoing' : 'incoming'
  }

  function lookup(uid,target,limit) {
    checkOwner(uid)
    limit(uid)
    const status = relation(uid,target)
    const player = account.get(target)
    if (!player || status==='unavailable') throw new FriendError(unavailable)
    return {...player,relation:status}
  }

  function enabled(uid) {
    checkOwner(uid)
    return getPreference.get(uid)?.enabled !== 0
  }

  return {
    enabled,
    setEnabled(uid,value) {
      checkOwner(uid)
      if (typeof value!=='boolean') throw new FriendError('邀请设置无效')
      putPreference.run(uid,Number(value))
    },
    list(uid) {
      const result = {friends:[],incoming:[],outgoing:[],blocked:[],enabled:enabled(uid)}
      for (const row of getAll.all(uid,uid,uid)) {
        const player = {uid:row.uid,name:row.name}
        if (row.accepted) result.friends.push(player)
        else {
          const group = row.sender===uid ? result.outgoing : result.incoming
          group.push({...player,id:row.request_id})
        }
      }
      result.blocked = getBlocked.all(uid).map(({uid,name})=>({uid,name}))
      return result
    },
    find(uid,target) {
      return lookup(uid,target,limitSearch)
    },
    areFriends(uid,target) {
      return relation(uid,target)==='friend'
    },
    canRequest(uid,target) {
      return relation(uid,target)==='none' && !!account.get(uid) && !!account.get(target)
    },
    request(uid,target) {
      const {relation:status} = lookup(uid,target,limitRequest)
      if (status==='self') throw new FriendError('不能添加自己')
      if (status==='friend') throw new FriendError('已经是好友了')
      if (status==='outgoing') throw new FriendError('申请已发送，请等待回应')
      if (status==='incoming') throw new FriendError('已收到对方的申请，请在好友申请中处理')
      if (status!=='none') throw new FriendError(unavailable)
      const id = randomUUID()
      add.run(Math.min(uid,target),Math.max(uid,target),uid,id)
      return id
    },
    decide(uid,id,accept) {
      checkOwner(uid)
      if (typeof id!=='string' || id.length!==36 || typeof accept!=='boolean') throw new FriendError(expired)
      const row = (accept ? approve : reject).get(id,uid,uid)
      if (!row) throw new FriendError(expired)
      return row.sender
    },
    remove(uid,target) {
      checkOwner(uid)
      checkId(target)
      if (!remove.run(Math.min(uid,target),Math.max(uid,target)).changes) throw new FriendError('好友关系已失效')
    },
    block(uid,target) {
      const {relation:status} = lookup(uid,target,limitSearch)
      if (status==='self') throw new FriendError('不能拉黑自己')
      if (status==='blocked') throw new FriendError('已在黑名单中')
      db.exec('SAVEPOINT block_friend')
      try {
        clear.run(Math.min(uid,target),Math.max(uid,target))
        block.run(uid,target)
        db.exec('RELEASE block_friend')
      } catch (error) {
        db.exec('ROLLBACK TO block_friend; RELEASE block_friend')
        throw error
      }
    },
    unblock(uid,target) {
      checkOwner(uid)
      checkId(target)
      if (!unblock.run(uid,target).changes) throw new FriendError('黑名单已更新')
    },
  }
}
