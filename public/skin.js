import { $, toast } from './ui.js'
import { winDisplay, setWinDisplay, wantsEffects, onPreferenceChange } from './win/preference.js'

// The room controls the rules, never the player's choice of artwork.
const body = document.body
const styles = new Map()
const loadError = '新春美术加载失败，已恢复经典，可在设置中重试'
let preference = localStorage.getItem('skin') === 'spring' ? 'spring' : 'classic'
let generation = 0, target, loading = false
let tileAttempt = 0

function stylesheet(name) {
  if (!styles.has(name)) {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = '/spring/' + name + '.css'
    styles.set(name, new Promise((resolve, reject) => {
      link.onload = resolve
      link.onerror = () => {
        link.remove()
        styles.delete(name)
        reject(new Error(link.href))
      }
    }))
    document.head.append(link)
  }
  return styles.get(name)
}

function image(name) {
  const img = new Image()
  img.src = '/spring/' + name + '.webp'
  return img.decode()
}

async function tableTiles() {
  try {
    // An unsuccessful module import is otherwise cached for the page lifetime.
    await import('./spring/tiles.js' + (tileAttempt ? '?retry=' + tileAttempt : ''))
  } catch (error) {
    tileAttempt++
    throw error
  }
}

function apply(skin) {
  const changed = body.dataset.skin !== skin
  // Switch the backdrop and button atlas together once both are decoded.
  if (skin === 'spring' && body.dataset.screen !== 'game') body.dataset.artRegion = body.dataset.region
  if (skin === 'classic') delete body.dataset.artRegion
  body.dataset.skin = skin
  delete body.dataset.skinBoot
  const title = $('h1 img')
  if (skin === 'spring') title.removeAttribute('src')
  else {
    const src = body.dataset.region === 'hunan' ? '/art/hunan-title.webp' : '/art/title.webp'
    if (title.getAttribute('src') !== src) title.src = src
  }
  loading = false
  updateChoices()
  if (changed || skin === 'spring') document.dispatchEvent(new Event('skinchange'))
}

export async function syncSkin() {
  const { region, screen } = body.dataset
  const game = screen === 'game'
  const scene = game ? 'table' : region
  const next = preference + '-' + scene
  if (target === next) return
  target = next
  const request = ++generation
  if (preference === 'classic') return apply('classic')
  loading = true
  if ($('#notice').textContent === loadError) $('#notice').classList.remove('show')
  updateChoices()
  let timer
  try {
    const assets = game
      ? [stylesheet('table'), image('table'), tableTiles()]
      : [stylesheet('lobby'), image(region), image(region + '-menu')]
    await Promise.race([
      Promise.all(assets),
      new Promise((_, reject) => { timer = setTimeout(reject, 15000) }),
    ])
  } catch {
    if (generation !== request) return
    preference = 'classic'
    localStorage.setItem('skin', preference)
    syncSkin()
    const message = $('#modal[open] .skin-settings [role=status]')
    if (message) message.textContent = loadError
    toast(loadError)
    return
  } finally {
    clearTimeout(timer)
  }
  if (generation === request) apply('spring')
}

function updateChoices() {
  const panel = $('.skin-settings')
  if (!panel) return
  const current = body.dataset.skin || 'classic'
  for (const button of panel.querySelectorAll('[data-skin-choice]')) {
    button.setAttribute('aria-pressed', String(button.dataset.skinChoice === current))
  }
  for (const button of panel.querySelectorAll('[data-win-display]')) {
    button.setAttribute('aria-pressed', String(button.dataset.winDisplay === winDisplay))
  }
  panel.querySelector('[role=status]').textContent = loading ? '正在加载新春美术…' :
    winDisplay === '3d' && !wantsEffects() ? '系统偏好减少动态效果，暂用简洁显示' : '外观仅自己可见，已在本机保存'
  panel.querySelector('[data-skin-detail]').hidden = current !== 'spring' || loading
}

export function setupAppearance(stopPreview) {
  const tabs = $('#modal h2')
  const sound = $('.sound-settings')
  const panel = $('.skin-settings')
  function showPane(skin) {
    sound.hidden = skin
    panel.hidden = !skin
    tabs.querySelector('[data-settings-tab=sound]').setAttribute('aria-pressed', String(!skin))
    tabs.querySelector('[data-settings-tab=skin]').setAttribute('aria-pressed', String(skin))
    if (skin) stopPreview()
  }
  tabs.onclick = e => {
    const button = e.target.closest('[data-settings-tab]')
    if (button) showPane(button.dataset.settingsTab === 'skin')
  }
  panel.onclick = e => {
    const button = e.target.closest('button')
    if (!button) return
    if (button.dataset.skinChoice) {
      preference = button.dataset.skinChoice
      localStorage.setItem('skin', preference)
      syncSkin()
    } else if (button.dataset.winDisplay) {
      setWinDisplay(button.dataset.winDisplay)
    } else if (button.hasAttribute('data-skin-detail')) {
      const viewer = $('#skin-detail')
      const art = viewer.querySelector('img')
      art.onerror = () => {
        viewer.close()
        toast('牌面特写加载失败，请重试')
      }
      art.src = '/spring/detail.webp'
      viewer.showModal()
    }
  }
  $('#modal').addEventListener('close', onPreferenceChange(updateChoices), {once:true})
  updateChoices()
}
