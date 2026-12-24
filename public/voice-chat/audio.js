// Dedicated context: disconnecting a call never closes the game's audio graph.
export function createAudio(vm, update, publish, duck) {
  const ctx=new AudioContext()
  const master=ctx.createGain()
  master.connect(ctx.destination)
  const sources=new Map()
  let track, token=0, closed=false, ducked=false
  function volume() {
    master.gain.value=document.hidden ? 0 : vm.volume/100
  }
  volume()
  function setDuck(on) {
    if (ducked===on) return
    ducked=on
    duck(on)
  }
  function remove(key) {
    const old=sources.get(key)
    if (!old) return
    old.source.disconnect()
    old.analyser.disconnect()
    old.gain.disconnect()
    if (old.player) {
      old.player.pause()
      old.player.srcObject=null
      old.track.stop()
    }
    sources.delete(key)
  }
  function attach(key,media,muted=false) {
    if (sources.get(key)?.track===media) return
    remove(key)
    if (closed || !media) return
    const stream=new MediaStream([media])
    const source=ctx.createMediaStreamSource(stream)
    const gain=ctx.createGain(), analyser=ctx.createAnalyser()
    analyser.fftSize=1024
    // Some browsers pull remote samples only after attaching a media element.
    // It never plays audibly. The graph is the sole playback route.
    let player
    if (key!=='self') {
      player=new Audio()
      player.muted=true
      player.srcObject=stream
      player.play().catch(()=>{})
    }
    gain.gain.value=muted || key==='self' ? 0 : 1
    source.connect(analyser).connect(gain).connect(master)
    sources.set(key,{source,analyser,gain,player,track:media,samples:new Float32Array(analyser.fftSize),until:0})
  }
  const meter=setInterval(()=>{
    if (closed || document.hidden || ctx.state!=='running') return
    const now=performance.now()
    let change=false,talking=false
    for (const [key,item] of sources) {
      const audible=key==='self' ? track?.enabled : !item.track.muted
      let power=0
      if (audible) {
        item.analyser.getFloatTimeDomainData(item.samples)
        for (const x of item.samples) power+=x*x
      }
      if (power/item.samples.length>0.00016) item.until=now+250
      const active=!!audible && now<item.until
      if (active && (key==='self' || (item.gain.gain.value && vm.volume))) talking=true
      if (active!==item.speaking) { item.speaking=active;change=true }
    }
    setDuck(vm.duck && talking)
    if (change) update()
  },90)

  function resume() {
    if (closed || document.hidden) return
    for (const source of sources.values()) source.player?.play().catch(()=>{})
    ctx.resume().then(()=>{if (!closed) {vm.resume=ctx.state!=='running';update()}})
      .catch(()=>{if (!closed) {vm.resume=true; update()}})
  }
  ctx.onstatechange=()=>{
    if (closed) return
    vm.resume=ctx.state!=='running'
    if (vm.resume) silence()
    update()
  }
  vm.resume=ctx.state!=='running'
  resume()
  function stopCapture() {
    token++
    vm.pending=false
    vm.pressing=false
    if (track) {
      track.enabled=false
      track.onended=track.onmute=null
      track.stop()
      track=null
      remove('self')
      publish()
    }
  }
  function silence(message='') {
    vm.mode='listen'
    stopCapture()
    setDuck(false)
    if (message) vm.error=message
    update()
  }
  function constraints() {
    const fields={}
    if (vm.echoSupported) fields.echoCancellation=vm.echo
    if (vm.noiseSupported) fields.noiseSuppression=vm.noise
    return fields
  }
  async function capture() {
    if (closed || document.hidden || !vm.canSpeak || vm.pending) return
    vm.error=''
    resume()
    if (track?.readyState==='live') {
      track.enabled=true
      publish()
      update()
      return
    }
    vm.pending=true
    const generation=++token
    update()
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:constraints(),video:false})
      if (closed || generation!==token || document.hidden || vm.mode==='listen' ||
          (vm.mode==='push' && !vm.pressing)) {
        for (const t of stream.getTracks()) t.stop()
        return
      }
      vm.pending=false
      track=stream.getAudioTracks()[0]
      if (!track || track.readyState!=='live') throw new Error()
      track.onended=track.onmute=()=>silence('麦克风已中断，当前只听')
      attach('self',track)
      publish()
      update()
    } catch (error) {
      if (generation!==token || closed) return
      silence(error.name==='NotAllowedError' ? '未获麦克风权限，可继续只听或授权后重试' : '麦克风不可用，请检查设备后重试')
    }
  }
  function mode(next) {
    if (closed || (next!=='listen' && (!vm.canSpeak || document.hidden))) return
    if (next===vm.mode && !vm.error) return
    stopCapture()
    vm.mode=next
    vm.error=''
    if (next==='open') capture()
    else update()
  }
  function press(on) {
    if (closed || vm.mode!=='push' || on===vm.pressing) return
    vm.pressing=on
    if (on) return capture()
    if (vm.pending) vm.error='已松开，允许使用麦克风后请再次按住说话'
    token++
    vm.pending=false
    if (track) {
      track.enabled=false
      publish()
    }
    update()
  }
  return {
    mode,press,resume,volume,silence,attach,remove,
    standby:()=>!!track && !track.enabled && track.readyState==='live',
    input:()=>track?.enabled && track.readyState==='live' ? track : null,
    speaking:key=>!!sources.get(key)?.speaking,
    mute(key,muted) {
      const item=sources.get(key)
      if (item) item.gain.gain.value=muted?0:1
    },
    option(key) {
      if (key==='duck') {if (!vm.duck) setDuck(false);return}
      const active=track
      if (!active) return
      active.applyConstraints(constraints()).catch(()=>{
        if (active===track) silence('设备无法应用音频设置，请检查后重试')
      })
    },
    visibility() {
      volume()
      if (document.hidden) {
        silence()
        for (const item of sources.values()) item.speaking=false
        ctx.suspend().catch(()=>{})
      } else resume()
    },
    close() {
      if (closed) return
      closed=true
      ctx.onstatechange=null
      clearInterval(meter)
      stopCapture()
      for (const key of sources.keys()) remove(key)
      setDuck(false)
      ctx.close().catch(()=>{})
    }
  }
}
