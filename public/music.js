// Original pentatonic melodies on a plucked-string synth (guzheng feel).
// Each note stacks harmonic partials under one fast-attack pluck envelope,
// with a tiny noise transient for the string touch, all through a lowpass
// into a synthesized hall reverb. Schedule a short look-ahead on the audio
// clock so a slow render frame won't change the beat. No audio leaves the
// browser. Recorded tracks use the same output and pause controls.
import { $, audioContext, toast } from './ui.js'

export const tracks = {
  auto: '跟随地区',
  sichuan: '蜀山听雨',
  hunan: '湘江春晓',
  menu: '棋牌大厅',
  table: '经典牌局',
  cards: '欢乐纸牌',
  folk: '民乐欢歌',
  taohua: '桃花',
  chinatown: '唐人街',
}
const savedTrack = localStorage.getItem('musicTrack')
export let musicTrack = Object.hasOwn(tracks, savedTrack) ? savedTrack : 'auto'
const savedVolume = Number(localStorage.getItem('musicVolume') ?? 55)
export let musicVolume = savedVolume >= 0 && savedVolume <= 100 ? savedVolume : 55
let region = 'sichuan'
export const currentTrack = () => musicTrack === 'auto' ? region : musicTrack
export const musicEnabled = () => enabled
let loading, recording, loop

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
function pause(){
  clearInterval(timer)
  loading?.abort()
  loading = null
  if (mix) {
    mix.gain.setTargetAtTime(0, audio.currentTime, .025)
    loop?.stop(audio.currentTime + .12)
    loop = null
  }
  mix=dry=null
  step=0
}
export { pause as pauseMusic }

function reset() {
  pause()
  recording = null
}

async function playRecording(id, bus) {
  try {
    // Pause aborts transfers. Once decoding starts it cannot be cancelled,
    // so a quick return can reuse that promise until reset drops the track.
    if (!recording) {
      loading = new AbortController()
      // The first click can also enter a game. Let table assets and calls go first.
      const response = await fetch('/audio/' + id + '.mp3', { signal: loading.signal, priority: 'low' })
      if (!response.ok) throw new Error('曲目加载失败')
      const bytes = await response.arrayBuffer()
      if (bus !== mix) return
      loading = null
      recording = audio.decodeAudioData(bytes)
    }
    const buffer = await recording
    if (bus !== mix) return
    loop = audio.createBufferSource()
    loop.buffer = buffer
    loop.loop = true
    loop.connect(bus)
    loop.start()
  } catch {
    if (bus !== mix) return
    selectTrack('auto')
    const status = $('#modal[open] .track-info')
    if (status) status.textContent = '加载失败，已恢复地区乐曲'
    else toast('歌曲播放失败，已切回地区音乐')
  }
}

let ducking = false
function mixLevel() {
  const id = currentTrack()
  return musicVolume / 100 * (ducking ? .28 : 1) * (id === 'sichuan' || id === 'hunan' ? 1.65 : .42)
}

// Apply the current preference even when the track changes mid-conversation.
export function setVoiceDucking(active) {
  if (active === ducking) return
  ducking = active
  if (mix) mix.gain.setTargetAtTime(mixLevel(), audio.currentTime, active ? .04 : .15)
}

export function setMusicVolume(value) {
  musicVolume = Math.min(100, Math.max(0, Number(value) || 0))
  localStorage.setItem('musicVolume', musicVolume)
  if (!musicVolume) pause()
  else if (mix) mix.gain.setTargetAtTime(mixLevel(), audio.currentTime, .015)
  else resumeMusic()
}

export function resumeMusic(){
  if (!enabled || !musicVolume || !window.AudioContext || document.hidden || document.body.dataset.screen==='maintenance') return
  audio = audioContext()
  if(!mix){
    const id = currentTrack()
    mix=audio.createGain()
    mix.gain.value = mixLevel()
    mix.connect(audio.destination)
    if (id !== 'sichuan' && id !== 'hunan') {
      playRecording(id, mix)
      return
    }
    track = tunes[Number(id === 'hunan')]
    // notes -> lowpass -> dry mix + convolver wet -> master fade bus
    dry=audio.createBiquadFilter()
    dry.type='lowpass';dry.frequency.value=LOWPASS
    const verb=audio.createConvolver(),wet=audio.createGain()
    verb.buffer=makeReverb();wet.gain.value=WET
    dry.connect(mix)
    dry.connect(verb);verb.connect(wet);wet.connect(mix)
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
  const previous = currentTrack()
  region = hunan ? 'hunan' : 'sichuan'
  if (previous !== currentTrack()) {
    reset()
    if(audio)resumeMusic()
    document.dispatchEvent(new Event('musicchange'))
  }
  label()
}

export function selectTrack(id) {
  if (!Object.hasOwn(tracks, id)) return
  const previous = currentTrack()
  musicTrack = id
  localStorage.setItem('musicTrack', id)
  if (previous !== currentTrack()) reset()
  resumeMusic()
  document.dispatchEvent(new Event('musicchange'))
}

document.addEventListener('visibilitychange',()=>{
  if(document.hidden)pause()
  else if(audio)resumeMusic()
})
window.addEventListener('pagehide', reset)
window.addEventListener('pageshow', () => { if (audio) resumeMusic() })
