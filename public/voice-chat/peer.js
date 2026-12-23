// One voice endpoint per remote player. The smaller id is the only offerer.
// Generations belong to this pair, never to a game round or a seat number.
export function createPeer({id,remote,config,send,input,output,changed}) {
  const caller = id < remote
  let pc, sender, gen=0, closed=false, ready=false, released=false, starting=false
  let timer, retries=0, requested=false, chain=Promise.resolve(), status='connecting'
  const local=[], incoming=[]
  const current = conn => !closed && pc===conn
  function setStatus(next) {
    if (status===next || closed) return
    status=next
    changed()
  }
  function transmit(type, fields={}) {
    if (!closed) send({type,to:remote,gen,...fields})
  }
  function enqueue(work) {
    chain=chain.then(()=>!closed && work()).catch(()=>fail())
  }
  function waitForConnection() {
    clearTimeout(timer)
    timer=setTimeout(fail,13000)
  }
  function fail() {
    if (closed || status==='failed') return
    clearTimeout(timer)
    if (retries>=2) {
      dispose()
      setStatus('failed')
      return
    }
    setStatus('connecting')
    timer=setTimeout(()=>retry(false),800*(retries+1))
  }
  function retry(manual=true) {
    if (closed || starting) return
    retries=manual ? 0 : retries+1
    setStatus('connecting')
    waitForConnection()
    if (caller) start()
    else if (gen) {
      requested=true
      transmit('restart')
    }
  }
  function dispose() {
    if (!pc) return
    const old=pc
    pc=sender=null
    old.close()
    output(null)
  }
  function connect() {
    dispose()
    const conn=pc=new RTCPeerConnection(config())
    conn.onicecandidate=({candidate})=>{
      if (!current(conn) || !candidate?.candidate) return
      if (config().iceTransportPolicy==='relay' && candidate.type!=='relay') return
      const data=candidate.toJSON()
      if (released) transmit('ice',{candidate:data})
      else if (local.length<48) local.push(data)
    }
    conn.ontrack=event=>{
      if (current(conn) && event.track.kind==='audio') output(event.track)
    }
    conn.onconnectionstatechange=()=>{
      if (!current(conn)) return
      if (conn.connectionState==='connected') {
        clearTimeout(timer)
        retries=0
        setStatus('connected')
      } else if (conn.connectionState==='failed') fail()
      else if (conn.connectionState==='disconnected') {
        setStatus('connecting')
        clearTimeout(timer)
        timer=setTimeout(fail,3000)
      }
    }
    return conn
  }
  function prepare(next,rebuild) {
    gen=next
    ready=released=false
    local.length=0
    incoming.length=0
    setStatus('connecting')
    waitForConnection()
    return !pc || rebuild || pc.signalingState!=='stable' ? connect() : pc
  }
  async function describe(conn,desc,rebuild=false) {
    if (!current(conn)) return
    await conn.setLocalDescription(desc)
    if (!current(conn)) return
    transmit(desc.type,{sdp:conn.localDescription.sdp,...(rebuild && {rebuild:true})})
    released=true
    for (const candidate of local.splice(0)) transmit('ice',{candidate})
  }
  function start() {
    if (closed || starting) return
    starting=true
    enqueue(async()=>{
      try {
        // Renewing credentials is not a failure. Preserve a healthy transport
        // through any number of ICE restarts, even if peers renew separately.
        const rebuild=gen>0 && (retries>=2 || pc?.signalingState!=='stable')
        const conn=prepare(gen+1,rebuild)
        if (!sender) sender=conn.addTransceiver('audio',{direction:'sendrecv'}).sender
        await sender.replaceTrack(input())
        if (current(conn)) await describe(conn,await conn.createOffer({iceRestart:gen>1}),rebuild)
      } finally { starting=false }
    })
  }
  function signal(msg) {
    enqueue(async()=>{
      if (msg.type==='restart') {
        if (caller && msg.gen===gen) retry(status!=='connecting')
        return
      }
      if (msg.type==='ice') {
        if (msg.gen!==gen || !pc) return
        if (!ready) {
          if (incoming.length<48) incoming.push(msg.candidate)
        } else await pc.addIceCandidate(msg.candidate)
        return
      }
      if (msg.type==='offer' && !caller && msg.gen>gen) {
        // If the other end won the race with our timer, this offer still
        // consumes one retry. Count a requested restart only once.
        if (status==='failed') retries=0
        else if (gen && !requested && status==='connecting') retries++
        requested=false
        const conn=prepare(msg.gen,msg.rebuild)
        await conn.setRemoteDescription({type:'offer',sdp:msg.sdp})
        if (!current(conn)) return
        const audio=conn.getTransceivers()[0]
        audio.direction='sendrecv'
        sender=audio.sender
        await sender.replaceTrack(input())
        if (!current(conn)) return
        await describe(conn,await conn.createAnswer())
      } else if (msg.type==='answer' && caller && msg.gen===gen && pc?.signalingState==='have-local-offer') {
        await pc.setRemoteDescription({type:'answer',sdp:msg.sdp})
      } else return
      if (closed) return
      ready=true
      for (const item of incoming.splice(0)) await pc.addIceCandidate(item)
      if (pc.connectionState==='connected') {
        clearTimeout(timer)
        retries=0
        setStatus('connected')
      }
    })
  }
  waitForConnection()
  if (caller) start()
  return {
    signal, retry,
    get status(){return status},
    refresh(){if (pc) {pc.setConfiguration(config());retry()}},
    publish() {
      const active=sender
      if (active) active.replaceTrack(input()).catch(()=>{if (sender===active) fail()})
    },
    close() {
      closed=true
      clearTimeout(timer)
      dispose()
    },
  }
}
