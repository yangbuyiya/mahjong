import { onMounted, onUnmounted, shallowRef } from 'vue'
import { errorText, RequestError, useRequest } from './api'

// One timer per visible page. Freeze the last successful projection while
// an operator reviews a write. A conflict must be reviewed against fresh data.
export function useResource<T>(path: () => string | undefined, poll = false) {
  const request = useRequest()
  const data = shallowRef<T>()
  const loading = shallowRef(false)
  const error = shallowRef('')
  const paused = shallowRef(false)
  let timer: number | undefined
  let current: AbortController | undefined
  function stop() {
    window.clearTimeout(timer)
    current?.abort()
    loading.value = false
  }
  async function load(activity = true, replace = false) {
    stop()
    if (replace) data.value = undefined
    const url = path()
    if (!url) return
    loading.value = true
    if (activity) error.value = ''
    current = new AbortController()
    const signal = current.signal
    try {
      const value = await request<T>(url, {activity,signal})
      if (!signal.aborted) {
        data.value = value
        error.value = ''
        return value
      }
    } catch (err) {
      if (!signal.aborted) {
        if (err instanceof RequestError && [404,409].includes(err.status)) data.value = undefined
        error.value = errorText(err)
      }
    } finally {
      if (!signal.aborted) {
        loading.value = false
        if (poll && !document.hidden && !paused.value) timer = window.setTimeout(() => load(false),5000)
      }
    }
  }
  function visibility() { if (document.hidden || paused.value) stop(); else void load(false) }
  function freeze(value: boolean) {
    paused.value = value
    visibility()
  }
  onMounted(() => {
    if (poll) document.addEventListener('visibilitychange',visibility)
    if (!poll || !document.hidden) void load(false)
  })
  onUnmounted(() => { stop(); document.removeEventListener('visibilitychange',visibility) })
  return {data,loading,error,load,freeze}
}
