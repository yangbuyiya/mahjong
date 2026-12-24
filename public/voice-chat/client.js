// One controller survives re-rendering, score sorting, and successive hands.
// Only preference values are persistent. Credentials and join intent are local
// to this document and to this particular stay in a private room.
export function createVoiceChat(createPanel,createAudio,gameSend,duck) {
  const supported=navigator.mediaDevices?.getSupportedConstraints?.() || {}
  const saved=Number(localStorage.getItem('callVolume')??85)
  const vm={
    supported:!!(window.isSecureContext && window.AudioContext && window.RTCPeerConnection &&
      window.RTCRtpTransceiver && window.crypto?.getRandomValues),
    canSpeak:!!navigator.mediaDevices?.getUserMedia,
    volume:saved>=0 && saved<=100 ? saved : 85,
    echoSupported:!!supported.echoCancellation, noiseSupported:!!supported.noiseSuppression,
    echo:!!supported.echoCancellation && localStorage.callEcho!=='off',
    noise:!!supported.noiseSuppression && localStorage.callNoise!=='off',
    duck:localStorage.callDuck!=='off',
    status:'idle',mode:'listen',members:[],pending:false,pressing:false,resume:false,error:'',
  }
  const muted=new Set(), peers=new Map(), renewals=new Map()
  let call, audio, ticketId, createPeer, endpoint, servers, grant, leaseTimer, renewTimer, retryTimer
  let online=false, wanted=false, destroyed=false, rendered=false, room, myself, roster=[]
  let version=-1, seq=0, retries=0, attempt=0, joining=false
  const panel=createPanel({
    join,leave,
    setMode:mode=>{if (endpoint) audio?.mode(mode)},
    press:on=>{if (endpoint) audio?.press(on)},
    mute(memberId) {
      if (memberId===myself) return
      const item=roster.find(m=>m.memberId===memberId)
      if (!item) return
      if (muted.has(memberId)) muted.delete(memberId)
      else muted.add(memberId)
      audio?.mute(item.id,muted.has(memberId))
      update()
    },
    retry(memberId) {
      vm.error=''
      const item=roster.find(m=>m.memberId===memberId)
      peers.get(item?.id)?.retry()
      update()
    },
    resume:()=>audio?.resume(),
    volume(value) {
      if (!Number.isFinite(+value)) return
      vm.volume=Math.min(100,Math.max(0,+value))
      localStorage.callVolume=vm.volume
      audio?.volume()
      update()
    },
    option(key,value) {
      const keys={echo:'callEcho',noise:'callNoise',duck:'callDuck'}
      if (!Object.hasOwn(keys,key)) return
      vm[key]=!!value
      localStorage.setItem(keys[key],value?'on':'off')
      audio?.option(key)
      update()
    },
  })
  function update() {
    if (destroyed || rendered) return
    rendered=true
    queueMicrotask(()=>{
      rendered=false
      if (destroyed) return
      vm.standby=!!audio?.standby()
      vm.members=roster.map(({id,memberId,mic})=>{
        const self=id===endpoint
        return {memberId,mic:self?!!audio?.input():mic,muted:muted.has(memberId),
          speaking:!!audio?.speaking(self?'self':id),
          connection:self?'connected':peers.get(id)?.status??'connecting'}
      })
      panel.render(vm)
    })
  }
  function send(message) {
    if (call?.readyState===WebSocket.OPEN) call.send(JSON.stringify(message))
  }
  function publish() {
    for (const peer of peers.values()) peer.publish()
    if (endpoint) send({type:'mic',mic:!!audio.input()})
  }
  function cleanup() {
    joining=false
    clearTimeout(retryTimer)
    clearTimeout(leaseTimer)
    clearInterval(renewTimer)
    ticketId=endpoint=null
    renewals.clear()
    roster=[]
    version=-1
    servers=null
    for (const peer of peers.values()) peer.close()
    peers.clear()
    const old=call
    call=null
    old?.close()
    audio?.close()
    audio=null
    vm.mode='listen'
    vm.resume=vm.pending=vm.pressing=false
    vm.status='idle'
  }
  function leave() {
    wanted=false
    if (endpoint) send({type:'leave'})
    cleanup()
    muted.clear()
    vm.error=''
    update()
  }
  function lost(error) {
    cleanup()
    vm.error=error
    if (wanted && online && retries<3) {
      vm.status='reconnecting'
      if (!document.hidden) retryTimer=setTimeout(()=>begin(true),700*2**retries++)
    } else wanted=false
    update()
  }
  function join() {
    if (!online || destroyed || !vm.supported || wanted) return
    retries=0
    begin(false)
  }
  async function begin(reconnecting) {
    if (!online || destroyed || joining || endpoint || document.hidden) return
    joining=true
    vm.error=''
    vm.status=reconnecting?'reconnecting':'joining'
    const request=ticketId=Array.from(crypto.getRandomValues(new Uint32Array(4)),x=>x.toString(16).padStart(8,'0')).join('')
    try {
      audio=createAudio(vm,update,publish,duck)
      update()
      leaseTimer=setTimeout(()=>lost('通话连接超时，请重试'),10000)
      const suffix=attempt ? '?retry='+attempt : ''
      createPeer ??= (await import('./peer.js'+suffix)).createPeer
      if (request!==ticketId || !online) return
      gameSend('voiceTicket',{code:vm.state.code,round:vm.state.round,request,version:vm.version})
    } catch {
      if (request!==ticketId) return
      attempt++
      lost('无法加载通话，请检查浏览器和网络后重试')
    }
  }
  function ticket(reply) {
    if (!ticketId || reply.request!==ticketId || !online || call) return
    if (!reply.ticket) return lost(reply.error || '无法加入通话')
    const scheme=location.protocol==='https:'?'wss:':'ws:'
    const ws=call=new WebSocket(scheme+'//'+location.host+'/ws/voice')
    ws.onopen=()=>{
      if (call!==ws) return ws.close()
      grant=performance.now()
      send({type:'join',ticket:reply.ticket})
    }
    ws.onmessage=event=>{
      if (call!==ws) return
      try { receive(JSON.parse(event.data)) }
      catch { lost('通话连接异常，请重试') }
    }
    ws.onclose=event=>{
      if (call!==ws) return
      if (event.code===4410) {
        wanted=false
        lost('实时语音已暂停')
        gameSend('siteSync')
      } else lost('通话已断开，可重新加入')
    }
  }
  function expires() {
    return performance.now()-grant>=10000
  }
  function lease(start) {
    grant=start
    clearTimeout(leaseTimer)
    leaseTimer=setTimeout(()=>lost('语音授权已过期'),Math.max(0,10000+grant-performance.now()))
  }
  function renew() {
    if (expires()) return lost('语音授权已过期')
    renewals.set(++seq,performance.now())
    send({type:'renew',seq})
  }
  function receive(msg) {
    if (expires()) return lost('语音授权已过期')
    if (msg.type==='error') {vm.error=msg.error;update();return}
    if (msg.type==='joined') {
      if (endpoint || !joining) return
      ticketId=null
      wanted=true
      joining=false
      endpoint=msg.id
      vm.status='joined'
      vm.error=''
      lease(grant)
      renewTimer=setInterval(renew,3000)
    } else if (!endpoint) return
    if (msg.type==='renew') {
      const start=renewals.get(msg.seq)
      if (start===undefined || start<=grant || msg.version<version) return
      for (const num of renewals.keys()) if (num<=msg.seq) renewals.delete(num)
      retries=0
      lease(start)
    }
    if (msg.iceServers) {
      servers=msg.iceServers
      for (const peer of peers.values()) peer.refresh()
    }
    if (msg.members && msg.version>version) {
      if (!msg.members.some(m=>m.id===endpoint)) return lost('已退出通话')
      version=msg.version
      roster=msg.members
      for (const [id,peer] of peers) if (!roster.some(p=>p.id===id)) {
        peer.close()
        peers.delete(id)
      }
      for (const {id,memberId} of roster) {
        if (id===endpoint || peers.has(id)) continue
        peers.set(id,createPeer({
          id:endpoint,remote:id,send,changed:update,
          input:()=>audio?.input()??null,
          output:track=>audio?.attach(id,track,muted.has(memberId)),
          config:()=>({iceServers:servers,iceTransportPolicy:vm.policy==='relay'?'relay':'all'}),
        }))
      }
      update()
    }
    if (msg.from) peers.get(msg.from)?.signal(msg)
  }
  function disconnect(permanent) {
    online=false
    if (permanent) return leave()
    cleanup()
    if (wanted) vm.status='reconnecting'
    update()
  }
  function sync(state,config) {
    const member=state.players[state.seat].memberId
    if (room!==state.voiceRoom || myself!==member) leave()
    room=state.voiceRoom
    myself=member
    vm.state=state
    vm.policy=config.policy
    vm.turn=config.turn
    vm.version=config.version
    for (const id of muted) if (!state.players.some(m=>m.memberId===id && !m.bot)) muted.delete(id)
    if (!online && wanted) {
      retries=0
      online=true
      begin(true)
    }
    online=true
    update()
  }
  function visibility() {
    if (endpoint && expires()) return lost('语音授权已过期')
    audio?.visibility()
    if (!document.hidden && wanted && online && !endpoint && !joining) {
      clearTimeout(retryTimer)
      begin(true)
    }
  }
  document.addEventListener('visibilitychange',visibility)
  window.addEventListener('pagehide',leave)
  return {
    sync,disconnect,ticket,leave,
    destroy() {
      destroyed=true
      leave()
      document.removeEventListener('visibilitychange',visibility)
      window.removeEventListener('pagehide',leave)
      panel.destroy()
    },
  }
}
