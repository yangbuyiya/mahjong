import { onMounted, onUnmounted, shallowRef } from 'vue'
import { errorText, useRequest } from './api'
import type { Overview, Trends } from './contracts'
import type { ServiceState } from './site'

export function useOverview() {
  const request = useRequest()
  const overview = shallowRef<Overview>()
  const trends = shallowRef<Trends>()
  const service = shallowRef<ServiceState>()
  const days = shallowRef<7 | 30>(7)
  const error = shallowRef('')
  const loading = shallowRef(false)
  let timer: number | undefined
  let current: AbortController | undefined
  function stop() {
    current?.abort()
    window.clearTimeout(timer)
  }
  async function refresh(activity = false, selected = days.value) {
    stop()
    if (document.hidden) return
    if (selected !== days.value) trends.value = undefined
    days.value = selected
    current = new AbortController()
    const signal = current.signal
    const options = { signal, activity }
    loading.value = true
    const [live, history, mode] = await Promise.allSettled([
      request<Overview>('overview', options),
      request<Trends>('trends?days=' + days.value, options),
      request<ServiceState>('serviceMode', options),
    ])
    if (signal.aborted) return
    if (live.status === 'fulfilled') overview.value = live.value
    if (history.status === 'fulfilled') trends.value = history.value
    service.value = mode.status === 'fulfilled' ? mode.value : undefined
    error.value = live.status === 'rejected' ? errorText(live.reason)
      : history.status === 'rejected' ? errorText(history.reason) : ''
    loading.value = false
    timer = window.setTimeout(() => refresh(), 15000)
  }
  function visibility() { if (document.hidden) stop(); else void refresh() }
  onMounted(() => { void refresh(); document.addEventListener('visibilitychange', visibility) })
  onUnmounted(() => { stop(); document.removeEventListener('visibilitychange', visibility) })
  return { overview, trends, service, days, error, loading, refresh }
}
