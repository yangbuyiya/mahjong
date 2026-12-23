// One ordered stream per connection. A snapshot replaces, never extends, the
// current set. It is deliberately independent of the table state machine.
function send(ws,data) {
  if (ws.readyState!==1) return
  if (ws.bufferedAmount>256*1024) {
    ws.monitor?.mark(ws,'overflow')
    return ws.terminate()
  }
  ws.send(JSON.stringify(data))
}

export function siteChannel({hub,rooms,serviceMode,announcements,now=Date.now}) {
  const streams=new WeakMap()
  const restricted=new WeakSet()
  let sealed=false,epoch=0,notifying=false
  const blocked=()=>!serviceMode.healthy() || serviceMode.publicState().phase==='maintenance'
  function snapshot() {
    const mode=serviceMode.publicState()
    const batches=[[]]
    let bytes=0
    for (const item of blocked()?[]:announcements()) {
      const size=Buffer.byteLength(JSON.stringify(item))+1
      if (bytes+size>12288) {batches.push([]);bytes=0}
      batches.at(-1).push(item)
      bytes+=size
    }
    return {mode,batches,now:now()}
  }
  function deliver(ws,{mode,batches,now},first=false) {
    const seq=(streams.get(ws)??0)+1
    streams.set(ws,seq)
    const entries=!blocked() && !restricted.has(ws) && rooms.entries?.(ws)
    const part=index=>({seq,now,mode,announcements:batches[index],...(entries && {entries}),
      ...(batches.length>1 && {part:index,parts:batches.length})})
    // Yield between chunks to avoid disconnecting a fast link with a large
    // catalogue. A newer snapshot supersedes any undelivered parts.
    function push(index) {
      if (ws.readyState!==1 || streams.get(ws)!==seq) return
      send(ws,{type:'siteUpdate',site:part(index)})
      if (index+1<batches.length) setImmediate(push,index+1)
    }
    if (!first) return push(0)
    if (batches.length>1) setImmediate(push,1)
    return {site:part(0)}
  }
  function welcome(ws) {
    return deliver(ws,snapshot(),true)
  }
  function changed() {
    if (notifying) return
    notifying=true
    try {
      const closed=blocked()
      if (closed && !sealed) {
        epoch++
        // No table can still be active on a committed transition. Leave the
        // authenticated HTTP sessions intact, remove all game subscriptions.
        for (const ws of hub.clients) {
          restricted.add(ws)
          ws.accountKey=undefined
          ws.voiceEligible=false
        }
        rooms.voice?.reset()
        rooms.friends?.dispose()
        for (const p of rooms.sessions.values()) {
          if (!p.room) {
            rooms.seats.forget(p)
            p.ws=null
          }
        }
      }
      sealed=closed
      const state=snapshot()
      for (const ws of hub.clients) if (streams.has(ws)) deliver(ws,state)
    } finally { notifying=false }
  }
  function intercept(ws,msg) {
    if (!restricted.has(ws) && !blocked()) {
      if (msg?.type!=='siteSync' || !streams.has(ws)) return false
      deliver(ws,snapshot())
      return true
    }
    restricted.add(ws)
    if (!streams.has(ws) && msg?.type==='hello') {
      send(ws,{type:'welcome',...welcome(ws)})
      send(ws,{type:'state',screen:'lobby'})
    } else if (msg?.type==='ping') send(ws,{type:'pong'})
    else if (msg?.type==='siteSync' && streams.has(ws)) deliver(ws,snapshot())
    else send(ws,{type:'siteNotice',message:blocked()?'正在维护，请稍后再试':'已恢复开放，请重新连接'})
    return true
  }
  return {welcome,intercept,changed,blocked,epoch:()=>epoch}
}
