import { FriendError } from './store.js'

const fields = {
  find:'target', request:'target', remove:'target', block:'target', unblock:'target', invite:'target',
  approve:'id', reject:'id', accept:'id', decline:'id', addSeat:'id', settings:'enabled',
}

function validate(msg) {
  const field = fields[msg.action]
  if (typeof msg.action !== 'string' || !Object.hasOwn(fields,msg.action) ||
      Object.keys(msg).length !== 3 || !Object.hasOwn(msg,field) ||
      (field === 'target' && (!Number.isSafeInteger(msg.target) || msg.target < 1)) ||
      (field === 'id' && (typeof msg.id !== 'string' || msg.id.length !== 36)) ||
      (field === 'enabled' && typeof msg.enabled !== 'boolean')) throw new FriendError('好友操作无效')
}

// The caller, room and result seat always come from the authenticated socket.
// Replies contain no account data other than an explicit lookup result.
export function friendCommand(service,p,msg) {
  validate(msg)
  const {store,invites,contacts,rooms} = service
  const {action,id,enabled} = msg
  const {uid} = p
  let {target} = msg
  let message
  switch (action) {
    case 'find':
      return {message:'已找到玩家',player:store.find(uid,target)}
    case 'request':
    case 'addSeat':
      if (action==='addSeat') target = contacts.resolve(p,id)
      store.request(uid,target)
      message = '好友申请已发送'
      break
    case 'approve':
    case 'reject':
      target = store.decide(uid,id,action==='approve')
      message = action==='approve' ? '已成为好友' : '已拒绝申请'
      break
    case 'remove':
    case 'block':
    case 'unblock':
      store[action](uid,target)
      message = {remove:'已删除好友',block:'已加入黑名单',unblock:'已解除拉黑'}[action]
      break
    case 'settings':
      store.setEnabled(uid,enabled)
      service.sync([uid],[],[uid])
      return {message:enabled?'已开启接收邀请':'已关闭接收邀请'}
    case 'invite':
      invites.send(p,target)
      service.sync([uid,target],[p.room])
      return {message:'邀请已发出'}
    case 'accept':
    case 'decline': {
      const room = invites.take(uid,id,action==='accept')
      if (action==='decline') {
        service.sync([uid],[room])
        return {message:'已婉拒邀请'}
      }
      const error = rooms.join(p,room)
      if (error) throw new FriendError(error)
      return {message:'已加入好友房'}
    }
  }
  service.sync([uid,target])
  return {message}
}
