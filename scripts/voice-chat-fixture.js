// Headless Chrome's built-in fake microphone emits a brief diagnostic pulse.
// Loop only that fake input at different rates to identify each test sender.
// No files, physical microphone, remote services, or app test hooks.
export async function fakePulse(page) {
  return page.evaluate(async()=>{
    const ctx=new AudioContext({sampleRate:48000})
    const stream=await navigator.mediaDevices.getUserMedia({audio:true})
    try {
      if (!/fake/i.test(stream.getTracks()[0].label)) throw new Error('Expected Chrome fake input')
      const input=ctx.createMediaStreamSource(stream)
      const analyser=ctx.createAnalyser()
      analyser.fftSize=2048
      analyser.smoothingTimeConstant=0
      input.connect(analyser)
      const bins=new Float32Array(1024), samples=new Float32Array(2048)
      for(let i=0;i<250;i++) {
        await new Promise(resolve=>setTimeout(resolve,16))
        analyser.getFloatFrequencyData(bins)
        const peak=Math.max(...bins.slice(8)),bin=bins.indexOf(peak)
        if (peak < -38 || bin<8) continue
        analyser.getFloatTimeDomainData(samples)
        return {samples:[...samples],hz:bin*48000/2048}
      }
      throw new Error('No fake microphone pulse')
    } finally {
      for(const t of stream.getTracks()) t.stop()
      await ctx.close()
    }
  })
}

// Installed in each independent browser context before the game is loaded.
export function installMeter({samples,hz,index,skin}) {
  const rates=[1,1.55,2.4,3.7]
  Object.assign(localStorage,{skin,voice:'off',sound:'off',music:'off',variant:'hongzhong',name:'牌友',winDisplay:'simple'})
  const meter=window.meter={requests:0,tracks:[],pcs:[],tickets:0,errors:[],messages:[],peak:[],released:[]}
  const W=WebSocket
  window.WebSocket=class extends W {
    constructor(...args) {
      super(...args)
      const isVoice=this.url.endsWith('/ws/voice')
      if(isVoice) meter.voice=this
      else meter.game=this
      this.addEventListener('message',e=>{
        const msg=JSON.parse(e.data)
        if (msg.type==='voiceTicket') meter.tickets++
        if (msg.type==='error') meter.errors.push(msg.error||msg.message)
        if (isVoice) {
          if (msg.type==='joined') meter.id=msg.id
          if (meter.dropRenew && msg.type==='renew') e.stopImmediatePropagation()
          meter.messages.push(msg.type)
        }
      })
    }
  }
  const PC=RTCPeerConnection
  window.RTCPeerConnection=class extends PC {
    constructor(...args){super(...args);meter.pcs.push(this)}
  }
  const Context=AudioContext
  // The first gain connected to destination in the dedicated call context
  // is the final mix after mute and volume. Inspect its spectrum, not labels.
  window.AudioContext=class extends Context {
    constructor(...args) {
      super(...args)
      if (!meter.observe) return
      const gain=this.createGain.bind(this)
      this.createGain=()=>{
        const master=gain()
        delete this.createGain
        const analyser=this.createAnalyser()
        analyser.fftSize=4096
        analyser.smoothingTimeConstant=0
        master.connect(analyser)
        const data=new Float32Array(analyser.frequencyBinCount)
        meter.peaks=()=>{
          analyser.getFloatFrequencyData(data)
          return rates.map(speed=>{
            const bin=Math.round(hz*speed*analyser.fftSize/this.sampleRate)
            return Math.round(Math.max(...data.slice(bin-speed*3,bin+speed*3+1)))||-150
          })
        }
        meter.output=this
        return master
      }
    }
  }
  navigator.mediaDevices.getUserMedia=async opts=>{
    if (opts.video!==false) throw new Error('unexpected camera request')
    meter.requests++
    if (meter.denied) throw new DOMException('mock','NotAllowedError')
    if (meter.hold) await new Promise(resolve=>{meter.release=resolve})
    const ctx=new Context({sampleRate:48000})
    const source=ctx.createBufferSource()
    source.buffer=ctx.createBuffer(1,samples.length,48000)
    source.buffer.copyToChannel(Float32Array.from(samples),0)
    source.loop=true
    source.playbackRate.value=rates[index]
    const dest=ctx.createMediaStreamDestination()
    // Suppress the harmonics of Chrome's square pulse before resampling.
    let node=source
    for(let i=0;i<2;i++) {
      const band=ctx.createBiquadFilter()
      band.type='bandpass'
      band.frequency.value=hz*rates[index]
      band.Q.value=8
      node=node.connect(band)
    }
    node.connect(dest)
    source.start()
    const track=dest.stream.getAudioTracks()[0]
    meter.tracks.push(track)
    const stop=track.stop.bind(track)
    track.stop=()=>{stop();ctx.close().catch(()=>{})}
    return dest.stream
  }
  meter.hears=expected=>meter.peaks?.().every((db,i)=>expected.includes(i)?db>-56:db<-56)
}
