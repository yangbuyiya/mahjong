import { $, audioContext, toast } from './ui.js'
import { clips } from './voice-clips.js'

let enabled = localStorage.getItem('voice') !== 'off'
let chat = localStorage.getItem('chatVoice') !== 'off'
let context, recording, room, lastSeq, phrase, phraseGain
let next = 0, generation = 0, chatGeneration = 0
const playing = new Set()

function label() {
  const button = $('[data-do=voice]')
  button.title = enabled ? '关闭语音播报' : '开启语音播报'
  button.setAttribute('aria-label', button.title)
  button.setAttribute('aria-pressed', String(enabled))
}

// One download for all tiles, actions and phrases. Unlock on a real gesture,
// including when the user has disabled both music and ordinary button tones.
function prepare() {
  if (!enabled || document.hidden) return
  context = audioContext()
  if (!context || recording) return
  recording = fetch('/audio/calls.mp3').then(response => {
    if (!response.ok) throw new Error('音频下载失败')
    return response.arrayBuffer()
  }).then(data => context.decodeAudioData(data)).catch(() => {
    recording = null
    toast('语音加载失败，下次点击将重试')
    return null
  })
}

function stopPhrase() {
  chatGeneration++
  phrase?.stop()
  phrase = null
  phraseGain = null
}
function silence() {
  generation++
  stopPhrase()
  for (const source of playing) source.stop()
  playing.clear()
  next = 0
}
export function resetVoice() {
  room = null
  lastSeq = 0
  silence()
}
export function toggleVoice() {
  enabled = !enabled
  localStorage.setItem('voice', enabled ? 'on' : 'off')
  if (enabled) prepare()
  else silence()
  label()
  toast(enabled ? '语音播报已开启' : '报牌和语录已静音')
}
export function chatEnabled() { return chat }
export function toggleChatVoice() {
  chat = !chat
  localStorage.setItem('chatVoice', chat ? 'on' : 'off')
  if (!chat) stopPhrase()
}

async function speak(key, isChat = false) {
  if (!enabled || !recording || document.hidden || !Object.hasOwn(clips, key)) return
  if (isChat && !chat) return
  const token = generation, chatToken = chatGeneration, received = performance.now()
  const buffer = await recording
  if (!buffer || token !== generation || context.state !== 'running' ||
      performance.now() - received > 1400 || document.hidden) return
  if (isChat && (chatToken !== chatGeneration || phrase || !chat)) return

  const [offset, duration] = clips[key]
  const now = context.currentTime
  const source = context.createBufferSource()
  source.buffer = buffer
  // Consecutive calls are serialized. A late packet must not leave a backlog.
  if (next > now + 1.1) {
    for (const old of playing) old.stop()
    playing.clear()
    next = now
  }
  const at = Math.max(now, next)
  if (isChat) {
    phrase = source
    phraseGain = context.createGain()
    phraseGain.gain.value = .86
    source.connect(phraseGain).connect(context.destination)
    source.onended = () => {
      if (phrase === source) phrase = phraseGain = null
    }
  } else {
    playing.add(source)
    source.onended = () => playing.delete(source)
    source.connect(context.destination)
    next = at + duration + .035
    // Keep the phrase bubble visible, but duck its voice under a new tile call.
    if (phraseGain) {
      const gain = phraseGain.gain
      gain.cancelScheduledValues(now)
      gain.setTargetAtTime(.10, now, .012)
      gain.setTargetAtTime(.86, next, .045)
    }
  }
  source.start(at, offset, duration)
}

export function sayPhrase(key) { return speak(key, true) }

export function hearTable(s) {
  if (!s.game) {
    if (room) resetVoice()
    return
  }
  const call = s.game.call
  // The first snapshot (also after reconnect) is a baseline, never a replay.
  if (room !== s.code) {
    resetVoice()
    room = s.code
    lastSeq = call?.seq ?? 0
    return
  }
  if (!call || call.seq <= lastSeq) return
  lastSeq = call.seq
  speak(call.type === 'discard' ? call.tile : call.type)
}

label()
for (const event of ['pointerdown', 'click', 'keydown']) {
  document.addEventListener(event, prepare, { capture: true })
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) silence()
  else if (context) prepare()
})
window.addEventListener('pagehide', silence)
