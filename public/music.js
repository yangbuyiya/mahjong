// Original pentatonic melodies on a plucked-string synth (guzheng feel).
// Each note stacks harmonic partials under one fast-attack pluck envelope,
// with a tiny noise transient for the string touch, all through a lowpass
// into a synthesized hall reverb. Schedule a short look-ahead on the audio
// clock so a slow render frame won't change the beat. No audio leaves the
// browser.
import { $ } from './ui.js'

// Voice and reverb tuning, kept in one place for a listening pass to retune.
const LEAD={level:.075,att:.005,dur:.9,partials:[[1,1],[2,.35],[3,.15]]}
const ARP={level:.03,att:.004,dur:.6,partials:[[1,1],[2,.3]]}
const LOWPASS=4500, WET=.35, REVERB=1.5, PICK=.018, TICK=.012

// Two tunes, one per region: index 0 = 川 (A 羽调式, minor-pentatonic),
// index 1 = 湘 (D 宫调式, major-pentatonic). lead is MIDI per 8th-note step,
// 0 = rest, 8 steps per bar; arp holds one broken chord per bar. Every note
// is scale- or chord-tone, so the loop never leaves key.
const tunes=[
  {tempo:84, arp:[
    [57,64,69,64,60,57,60,0],   // Am
    [60,67,64,60,67,64,60,0],   // C
    [55,62,67,62,59,62,55,0],   // G
    [57,64,69,64,60,57,60,0],   // Am
    [57,64,69,64,60,57,60,0],   // Am
    [60,67,64,60,67,64,60,0],   // C
    [52,59,64,59,67,64,59,0],   // Em
    [57,64,69,64,60,57,0,0]],   // Am
  lead:[
    76,79,76,74,72,0,74,76,  81,79,76,74,72,74,72,0,
    74,76,79,76,74,72,74,0,  76,74,72,69,72,74,72,0,
    81,79,81,76,79,76,74,0,  76,79,76,72,74,76,74,72,
    74,76,74,72,69,72,74,76,  72,74,72,69,67,69,0,0]},
  {tempo:96, arp:[
    [50,57,62,57,66,62,57,0],   // D
    [55,59,62,67,62,59,55,0],   // G
    [57,64,61,57,64,69,64,0],   // A
    [50,57,62,57,66,62,57,0],   // D
    [47,59,62,66,62,59,47,0],   // Bm
    [55,59,62,67,62,59,55,0],   // G
    [57,64,61,57,64,69,64,0],   // A
    [50,57,62,66,62,57,0,0]],   // D
  lead:[
    74,78,81,78,74,76,74,0,  71,74,71,69,71,74,76,0,
    76,78,81,78,76,74,76,0,  74,71,69,71,74,76,74,0,
    78,81,78,76,74,76,78,0,  74,71,74,76,78,76,74,71,
    76,78,76,74,71,69,71,74,  74,76,78,74,69,74,0,0]}
]
let track=tunes[0], enabled=localStorage.getItem('music')==='on'
let audio,mix,dry,pick,next=0,step=0,timer
// One shared 18ms pick transient; its built-in linear fade is the envelope.
function makePick(){
  const len=Math.floor(audio.sampleRate*PICK)
  const buf=audio.createBuffer(1,len,audio.sampleRate)
  const data=buf.getChannelData(0)
  for(let i=0;i<len;i++)data[i]=(Math.random()*2-1)*(1-i/len)
  return buf
}
// Synthesized hall: exponential-decay stereo noise as the impulse response.
function makeReverb(){
  const len=Math.floor(audio.sampleRate*REVERB)
  const buf=audio.createBuffer(2,len,audio.sampleRate)
  for(let ch=0;ch<2;ch++){
    const data=buf.getChannelData(ch)
    for(let i=0;i<len;i++)data[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.2)
  }
  return buf
}
function pluck(pitch,at,voice){
  const gain=audio.createGain()
  gain.gain.setValueAtTime(.00001,at)
  gain.gain.exponentialRampToValueAtTime(voice.level,at+voice.att)
  gain.gain.exponentialRampToValueAtTime(.00001,at+voice.dur)
  gain.connect(dry)
  const f=440*Math.pow(2,(pitch-69)/12)
  for(const[mult,amp]of voice.partials){
    const partial=audio.createGain(),osc=audio.createOscillator()
    osc.frequency.value=f*mult
    partial.gain.value=amp
    osc.connect(partial).connect(gain)
    osc.start(at);osc.stop(at+voice.dur)
  }
}
function transient(at){
  const gain=audio.createGain(),source=audio.createBufferSource()
  source.buffer=pick
  gain.gain.value=TICK
  source.connect(gain).connect(dry)
  source.start(at)
}
function pump(){
  if(!enabled||document.hidden||audio.state!=='running')return
  next=Math.max(next,audio.currentTime+.03)
  while(next<audio.currentTime+.4){
    const melody=track.lead[step],bass=track.arp[Math.floor(step/8)][step%8]
    if(melody){pluck(melody,next,LEAD);transient(next)}
    if(bass)pluck(bass,next,ARP)
    next+=30/track.tempo
    step=(step+1)%track.lead.length
  }
}
function reset(){
  clearInterval(timer)
  if(mix)mix.gain.setTargetAtTime(.00001,audio.currentTime,.06)
  mix=dry=null
  step=0
}
export function resumeMusic(){
  if (!enabled||!window.AudioContext||document.hidden)return
  audio??=new AudioContext()
  if(audio.state==='suspended')audio.resume()
  if(!mix){
    // notes -> lowpass -> dry mix + convolver wet -> master fade bus
    dry=audio.createBiquadFilter()
    dry.type='lowpass';dry.frequency.value=LOWPASS
    const verb=audio.createConvolver(),wet=audio.createGain()
    verb.buffer=makeReverb();wet.gain.value=WET
    mix=audio.createGain()
    dry.connect(mix)
    dry.connect(verb);verb.connect(wet);wet.connect(mix)
    mix.connect(audio.destination)
    pick??=makePick()
    next=audio.currentTime+.04
    timer=setInterval(pump,125)
    pump()
  }
}
function label(){
  const el=$('[data-do=music]')
  el.title=enabled?'关闭音乐':'开启音乐'
  el.setAttribute('aria-label',el.title)
  el.setAttribute('aria-pressed',String(enabled))
}
export function toggleMusic(){
  enabled=!enabled
  localStorage.setItem('music',enabled?'on':'off')
  label()
  if(enabled) resumeMusic()
  else reset()
}
export function changeMusic(hunan){
  const tune=tunes[Number(hunan)]
  if(track!==tune){
    reset();track=tune
    if(audio)resumeMusic()
  }
  label()
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)reset()
  else if(audio)resumeMusic()
})
