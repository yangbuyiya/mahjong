import { $, dialog, icon } from './ui.js'
import { tileName } from './tiles.js'
import { setupAppearance } from './skin.js'
import { canVibrate, vibrationEnabled, toggleVibration } from './guidance/countdown.js'
import { recorded, classic, fun } from './sayings.js'
import { voiceEnabled, voiceId, selectVoice, previewVoice, stopPreview, toggleVoice } from './voice.js'
import {
  tracks, musicEnabled, musicTrack, currentTrack, musicVolume,
  selectTrack, toggleMusic, setMusicVolume,
} from './music.js'

const sampleGroups = {
  牌名: Array.from({length:28}, (_,i) => tileName(i)),
  动作: { chi:'吃', peng:'碰', gang:'杠', anGang:'暗杠', hu:'胡了', zimo:'自摸', ting:'听，坐等自摸' },
  原声语录: recorded,
  '趣味语录 · 固定原声': fun,
  其他字牌: { east:'东风', south:'南风', west:'西风', north:'北风', green:'发财', white:'白板' },
  补充语音: { qiangganghu:'抢杠胡', ...classic },
}

function update() {
  const panel = $('#modal[open] .sound-settings')
  if (!panel) return
  for (const el of panel.querySelectorAll('[data-voice]')) {
    el.setAttribute('aria-pressed', String(el.dataset.voice === voiceId))
  }
  for (const el of panel.querySelectorAll('[data-track]')) {
    el.setAttribute('aria-pressed', String(el.dataset.track === musicTrack))
  }
  panel.querySelector('[data-audio=preview]').disabled = !voiceEnabled()
  for (const [key, on] of [['speech', voiceEnabled()], ['bgm', musicEnabled()], ['vibration', vibrationEnabled]]) {
    const button = panel.querySelector('[data-audio=' + key + ']')
    button.setAttribute('aria-checked', String(on))
    button.textContent = button.disabled ? '不支持' : on ? '开' : '关'
  }
  panel.querySelector('.track-info').textContent =
    (musicEnabled() ? '当前曲目 · ' : '已关闭 · ') + tracks[currentTrack()]
}

export function soundSettings() {
  const songs = Object.entries(tracks).map(([id, name]) =>
    `<button type="button" data-track="${id}">${name}</button>`).join('')
  dialog(`<button type="button" data-settings-tab="sound" aria-pressed="true">声音设置</button>
    <button type="button" data-settings-tab="skin" aria-pressed="false">主题外观</button>`, `<div class="sound-settings">
    <section>
      <div class="audio-heading">${icon('voice')}语音播报
        <button type="button" role="switch" aria-label="语音播报" data-audio="speech"></button>
      </div>
      <div class="choice-buttons" role="group" aria-label="报牌音色">
        <button type="button" data-voice="female">女声</button>
        <button type="button" data-voice="male">男声</button>
      </div>
      <div class="audio-row">
        <select id="sample" aria-label="选择试听内容"></select>
        <button type="button" data-audio="preview">${icon('sound')}试听</button>
      </div>
      <div class="audio-heading" title="需要你操作时，最后 5 秒每秒轻振一次">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <rect x="7" y="3" width="10" height="18" rx="2"/><path d="M3 8v8m18-8v8m-10 2h2"/>
        </svg>倒计时震动 <small>最后 5 秒</small>
        <button type="button" role="switch" aria-label="倒计时震动" data-audio="vibration" ${canVibrate?'':'disabled'}></button>
      </div>
    </section>
    <section>
      <div class="audio-heading">${icon('music')}背景音乐
        <button type="button" role="switch" aria-label="背景音乐" data-audio="bgm"></button>
      </div>
      <div class="song-list" role="group" aria-label="选择背景歌曲">${songs}</div>
      <div class="audio-row volume">
        <label for="music-volume">音量</label>
        <input id="music-volume" type="range" min="0" max="100" value="${musicVolume}">
        <output for="music-volume">${musicVolume}%</output>
      </div>
    </section>
    <div class="audio-row song-info">
      <span class="track-info" role="status"></span>
      <a href="/audio/credits.html" target="_blank" rel="noopener">音频来源</a>
    </div>
  </div>
  <div class="skin-settings" hidden>
    <div class="skin-options" role="group" aria-label="主题外观">
      <button type="button" data-skin-choice="classic">
        <span aria-hidden="true">萬</span>经典原版
      </button>
      <button type="button" data-skin-choice="spring">
        <span aria-hidden="true">福</span>鸿运新春
      </button>
    </div>
    <div class="win-preference">
      <strong>胡牌提示</strong>
      <div class="choice-buttons" role="group" aria-label="胡牌提示">
        <button type="button" data-win-display="3d">3D 特效</button>
        <button type="button" data-win-display="simple">简洁显示</button>
      </div>
    </div>
    <p role="status"></p>
    <button type="button" data-skin-detail hidden>查看红漆白玉牌面 ${icon('next')}</button>
  </div>`)
  const panel = $('.sound-settings')
  setupAppearance(stopPreview)
  $('#modal').addEventListener('close', () => {
    stopPreview()
    $('#skin-detail').close()
  }, {once:true})
  const sample = $('#sample')
  for (const [label, items] of Object.entries(sampleGroups)) {
    const group = document.createElement('optgroup')
    group.label = label
    for (const [id, text] of Object.entries(items)) group.append(new Option(text, id))
    sample.append(group)
  }
  update()
  panel.onclick = event => {
    const button = event.target.closest('button')
    if (!button) return
    event.stopPropagation()
    if (button.dataset.voice) selectVoice(button.dataset.voice)
    if (button.dataset.track) selectTrack(button.dataset.track)
    switch (button.dataset.audio) {
      case 'preview': previewVoice(sample.value); return
      case 'speech': toggleVoice(); break
      case 'bgm': toggleMusic(); break
      case 'vibration': toggleVibration(); break
    }
    update()
  }
  $('#music-volume').oninput = event => {
    setMusicVolume(event.target.value)
    panel.querySelector('output').value = musicVolume + '%'
  }
}

document.addEventListener('musicchange', update)
