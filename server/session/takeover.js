// Bind the one-shot login grant to the table at the time of login.
// A live seat must still be confirmed if it disconnects before hello.
export function grantHandoff(player,key,now=Date.now()) {
  if (!player?.room || !key) return
  const {room,tokenHash} = player
  player.handoff = {key,until:now+60000,room,round:room.round,tokenHash,offline:!player.ws}
}

export function consumeHandoff(player,key,now=Date.now()) {
  const grant = player?.handoff
  if (!key || grant?.key !== key) return
  delete player.handoff
  if (player.room === grant.room && player.room.round === grant.round &&
      player.tokenHash === grant.tokenHash && grant.until > now) return grant
}
