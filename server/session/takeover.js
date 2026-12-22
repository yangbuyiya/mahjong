// Only a successful interactive login can authorize a new device. A reconnect
// with an existing HTTP session must never generate a handoff.
export function grantHandoff(player, key, now = Date.now()) {
  if (player?.room) player.handoff = {key, until:now + 60000}
}

export function consumeHandoff(player, key, now = Date.now()) {
  const grant = player?.handoff
  if (!key || !grant || grant.key !== key) return false
  delete player.handoff
  return !!player.room && grant.until > now
}
