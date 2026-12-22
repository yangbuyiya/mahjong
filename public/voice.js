import { $, audioContext, toast } from './ui.js'
import { female, male, quick } from './voice-clips.js'

let enabled = localStorage.getItem('voice') !== 'off'
let chat = localStorage.getItem('chatVoice') !== 'off'
const voices = { female, male }
const recordings = new Map()
let active = false

export let voiceId = localStorage.getItem('voiceId') === 'male' ? 'male' : 'female'
let context, roundKey, lastSeq, phrase, phraseGain
let preview, previewSeq = 0
let next = 0, generation = 0, chatGeneration = 0
const playing = new Set()

function label() {
  const button = $('[data-do=voice]')
  button.title = enabled ? '关闭语音播报' : '开启语音播报'
  button.setAttribute('aria-label', button.title)
  button.setAttribute('aria-pressed', String(enabled))
}

function packFor(key) {
  for (const [name, clips] of Object.entries(voices[voiceId])) {
    if (Object.hasOwn(clips, key)) return { name, clips }
  }
  const index = quick.findIndex(clips => Object.hasOwn(clips, key))
  if (index !== -1) return { name: 'quick-' + (index + 1), clips: quick[index] }
}

function release(name) {
  recordings.get(name)?.controller?.abort()
  recordings.delete(name)
}

// Keep the selected call pack and at most two recently used extra packs.
// Joining a pending request shares both the download and the decoder.
function loadPack(name, previewOnly = false) {
  const cached = recordings.get(name)
  if (cached) {
    if (!previewOnly) cached.previewOnly = false
    recordings.delete(name)
    recordings.set(name, cached)
    return cached.promise
  }
  const extras = [...recordings.keys()].filter(key => key !== 'calls')
  if (name !== 'calls' && extras.length >= 2) release(extras[0])
  const entry = { controller: new AbortController(), previewOnly }
  const { signal } = entry.controller
  const suffix = voiceId === 'male' && !name.startsWith('quick-') ? '-male' : ''
  const url = '/audio/' + name + suffix + '.mp3'
  entry.promise = fetch(url, { signal, priority: name === 'calls' ? 'high' : 'auto' })
    .then(async response => {
      if (!response.ok) throw new Error('音频下载失败')
      const data = await response.arrayBuffer()
      if (signal.aborted) return null
      const buffer = await context.decodeAudioData(data)
      entry.controller = null
      return signal.aborted ? null : buffer
    }).catch(() => {
      if (!signal.aborted) {
        recordings.delete(name)
        toast('语音加载失败，下次播放将重试')
      }
      return null
    })
  recordings.set(name, entry)
  return entry.promise
}

// Direct practice has no waiting room. Start on the confirmed request,
// before the first snapshot triggers the 3D downloads.
export function preloadCalls() {
  if (!enabled || document.hidden) return
  context = audioContext()
  if (context) loadPack('calls')
}

export function preparePhrase(key) {
  if (!enabled || !chat || !context || document.hidden || phrase || recordings.get('calls')?.controller) return
  const pack = packFor(key)
  if (pack) loadPack(pack.name)
}

function stopPhrase() {
  chatGeneration++
  phrase?.stop()
  phrase = null
  phraseGain = null
}
function silence(dropAll = false) {
  generation++
  stopPreview()
  stopPhrase()
  for (const source of playing) source.stop()
  playing.clear()
  for (const [name, entry] of recordings) {
    if (dropAll || name !== 'calls' || entry.controller) release(name)
  }
  next = 0
}
export function resetVoice() {
  active = false
  roundKey = null
  lastSeq = 0
  silence()
}
export function selectVoice(id) {
  if (!Object.hasOwn(voices, id) || id === voiceId) return
  silence(true)
  voiceId = id
  localStorage.setItem('voiceId', id)
  if (active) preloadCalls()
}
export function stopPreview(keepName) {
  for (const [name, entry] of recordings) {
    if (name !== keepName && entry.previewOnly && entry.controller) release(name)
  }
  previewSeq++
  preview?.stop()
  preview = null
}
export async function previewVoice(key) {
  if (!enabled || document.hidden) return
  const pack = packFor(key)
  if (!pack) return
  stopPreview(pack.name)
  context = audioContext()
  if (!context) return
  const token = previewSeq
  const buffer = await loadPack(pack.name, true)
  if (!buffer || token !== previewSeq || context.state !== 'running') return
  preview = context.createBufferSource()
  preview.buffer = buffer
  preview.connect(context.destination)
  preview.start(context.currentTime, ...pack.clips[key])
}
export function voiceEnabled() { return enabled }
export function toggleVoice() {
  enabled = !enabled
  localStorage.setItem('voice', enabled ? 'on' : 'off')
  if (!enabled) silence(true)
  else if (active) preloadCalls()
  label()
  toast(enabled ? '语音播报已开启' : '报牌和语录已静音')
}
export function chatEnabled() { return chat }
export function toggleChatVoice() {
  chat = !chat
  localStorage.setItem('chatVoice', chat ? 'on' : 'off')
  if (!chat) {
    stopPhrase()
    for (const name of recordings.keys()) if (name !== 'calls') release(name)
  }
}

async function speak(key, isChat = false, remaining = Infinity) {
  if (!enabled || !context || document.hidden || (isChat && (!chat || phrase))) return
  const pack = packFor(key)
  if (!pack) return
  const token = generation, chatToken = chatGeneration, received = performance.now()
  // Cold table calls take precedence over chat. Never start a stale download.
  const calls = recordings.get('calls')
  if (isChat && calls?.controller && !recordings.has(pack.name)) {
    await calls.promise
    if (token !== generation || chatToken !== chatGeneration || phrase ||
        performance.now() - received > 2600) return
  }
  const pending = loadPack(pack.name)
  stopPreview()
  const buffer = await pending
  if (!buffer || token !== generation || context.state !== 'running' ||
      performance.now() - received > (isChat ? 2600 : 1400) || document.hidden) return
  if (isChat && (chatToken !== chatGeneration || phrase || !chat)) return

  const [offset, duration] = pack.clips[key]
  const now = context.currentTime
  // Consecutive calls are serialized. A late packet must not leave a backlog.
  if (next > now + 1.1) {
    for (const old of playing) old.stop()
    playing.clear()
    next = now
  }
  const at = Math.max(now, next)
  // A cold voice pack or a queued discard must not start a win after its window.
  if (performance.now() - received + (at - now) * 1000 >= remaining) return
  const source = context.createBufferSource()
  source.buffer = buffer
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
  const needsCalls = s.screen === 'room' || s.screen === 'queue' || !!s.game
  if (!needsCalls) {
    if (active) resetVoice()
    return
  }
  if (!active) {
    active = true
    preloadCalls()
  }
  if (!s.game) return
  const call = s.game.call
  // A new round can reuse the same room and sequence numbers. The first
  // snapshot (including reconnect) is always the baseline, never a replay.
  const key = s.code + ':' + s.round
  if (roundKey !== key) {
    if (roundKey) silence()
    roundKey = key
    lastSeq = call?.seq ?? 0
    return
  }
  if (!call || call.seq <= lastSeq) return
  lastSeq = call.seq
  const remaining = s.game.phase === 'win' ? s.winEndsAt - s.now : Infinity
  if (remaining > 0) speak(call.type === 'discard' ? call.tile : call.type, false, remaining)
}

label()
// A gesture may unlock Web Audio. It never initiates a download.
function unlock(event) {
  if (!enabled || document.hidden) return
  if (active || event.target.closest?.('[data-do=create],[data-do=match],[data-do=practice],form[data-action=join]')) {
    context = audioContext()
  }
}
document.addEventListener('click', unlock, true)
document.addEventListener('keydown', unlock, true)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) silence()
  else if (active) preloadCalls()
})
window.addEventListener('pagehide', () => silence())
window.addEventListener('pageshow', () => { if (active) preloadCalls() })
