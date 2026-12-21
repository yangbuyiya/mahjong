// Original pentatonic melodies. Schedule a short look-ahead on the audio clock
// so a slow render frame won't change the beat. No audio leaves the browser.
import { $ } from './ui.js'
const tunes=[
  {tempo:76, roots:[50,45,47,43,50,47,43,45], lead:[
    74,0,76,78,81,0,78,0, 76,0,69,0,71,74,0,0,
    71,0,74,76,78,0,76,0, 74,71,69,0,67,0,0,0,
    69,74,78,81,83,0,81,0, 78,0,76,74,71,0,0,0,
    67,69,71,74,76,0,74,71, 69,0,76,0,74,0,0,0]},
  {tempo:94, roots:[48,43,45,41,45,43,41,43],lead:[
    72,76,79,0,81,79,76,0, 74,0,67,69,72,0,0,0,
    69,72,76,0,81,0,79,76, 74,72,69,0,67,0,0,0,
    69,0,76,79,81,0,84,81, 79,0,74,76,79,0,0,0,
    77,0,76,72,69,0,72,74, 76,74,67,0,72,0,0,0]}
]
let track=tunes[0], enabled=localStorage.getItem('music')==='on'
let audio,mix,next=0,step=0,timer
function tone(pitch,at,length,level,shape='sine'){
  const gain=audio.createGain(),source=audio.createOscillator()
  source.type=shape
  source.frequency.value=440*Math.pow(2,(pitch-69)/12)
  gain.gain.setValueAtTime(.00001,at)
  gain.gain.exponentialRampToValueAtTime(level,at+.024)
  gain.gain.exponentialRampToValueAtTime(.00001,at+length)
  source.connect(gain).connect(mix)
  source.start(at);source.stop(at+length)
}
function pump(){
  if(!enabled||document.hidden||audio.state!=='running')return
  next=Math.max(next,audio.currentTime+.03)
  while(next<audio.currentTime+.4){
    const melody=track.lead[step], root=track.roots[Math.floor(step/8)]
    if(melody){
      tone(melody,next,1.7,.085)
      tone(melody+12,next,.73,.014,'triangle')
      tone(melody,next+.21,.84,.014)
    }
    if(step%2===0)tone(root+[0,7,12,7][(step%8)/2],next,2.7,.061,'triangle')
    next+=30/track.tempo
    step=(step+1)%track.lead.length
  }
}
function reset(){
  clearInterval(timer)
  if(mix)mix.gain.setTargetAtTime(.00001,audio.currentTime,.06)
  mix=null
  step=0
}
export function resumeMusic(){
  if (!enabled||!window.AudioContext||document.hidden)return
  audio??=new AudioContext()
  if(audio.state==='suspended')audio.resume()
  if(!mix){
    mix=audio.createGain()
    mix.connect(audio.destination)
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
