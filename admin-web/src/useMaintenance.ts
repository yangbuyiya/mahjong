import { onMounted, onUnmounted, shallowRef } from 'vue'
import { errorText, RequestError, useRequest } from './api'
import { query, requestId, type Filters, type Operation } from './operations'
import type { Page } from './contracts'

export const elapsed = (ms: number | null) => ms == null ? '暂无耗时' : ms + ' 毫秒'
export const inProgress = (item: {status:string}) => ['queued','pending','running'].includes(item.status)

type History<T> = Page<T> & {snapshot:number|null; coverage?:{complete:boolean}}
type Receipt = {jobId?:string}

// A page owns its query, timer and write confirmation. Never replay a write on
// timeout. Fetch the issued ID independently of pagination and active filters.
export function useMaintenance<S, T extends {status:string}>(
  summary: () => string, history: string, busy: (data:S) => boolean,
) {
  const request = useRequest()
  const data = shallowRef<S>()
  const list = shallowRef<History<T>>()
  const tracked = shallowRef<T>()
  const action = shallowRef<Operation>()
  const loading = shallowRef(false)
  const pending = shallowRef(false)
  const error = shallowRef('')
  const message = shallowRef('')
  const issue = shallowRef('')
  const lifetime = new AbortController()
  let read: AbortController | undefined
  let timer: number | undefined
  let filters: Filters = {}
  let page = 1, snapshot = '', id = ''

  function stop() {
    window.clearTimeout(timer)
    read?.abort()
    loading.value = false
  }
  async function refresh(activity = false) {
    stop()
    if (document.hidden || lifetime.signal.aborted) return
    read = new AbortController()
    const signal = read.signal
    loading.value = true
    const params = query({...filters, page:String(page), snapshot})
    const [state, rows, task] = await Promise.allSettled([
      request<S>(summary(), {signal,activity}),
      request<History<T>>(history + '?' + params, {signal}),
      id ? request<History<T>>(history + '?' + query({id}), {signal}) : undefined,
    ])
    if (signal.aborted) return
    loading.value = false
    if (state.status === 'fulfilled') data.value = state.value
    if (rows.status === 'fulfilled') list.value = rows.value
    error.value = state.status === 'rejected' ? errorText(state.reason)
      : rows.status === 'rejected' ? errorText(rows.reason)
      : task.status === 'rejected' ? errorText(task.reason) : ''
    if (task.status === 'fulfilled' && task.value) {
      tracked.value = task.value.items[0]
      if (tracked.value && !inProgress(tracked.value)) id = ''
      if (!tracked.value) error.value = '暂时查不到已受理的任务，请刷新核对。'
    }
    if (id || data.value && busy(data.value) || list.value?.items.some(inProgress)) {
      timer = window.setTimeout(() => refresh(), 5000)
    }
  }
  function search(values: Filters = {}) {
    filters = {...values}
    page = 1
    snapshot = ''
    list.value = undefined
    void refresh(true)
  }
  function turn(number: number) {
    page = number
    snapshot = String(list.value?.snapshot ?? '')
    list.value = undefined
    void refresh(true)
  }
  function review(draft: Operation) {
    if (!pending.value && !action.value) action.value = draft
  }
  function submit() {
    if (pending.value || !action.value) return
    const {path,params} = action.value
    action.value = undefined
    pending.value = true
    message.value = issue.value = ''
    const result = request<Receipt>(path, {
      body:{...params, requestId:requestId()}, signal:lifetime.signal,
    })
    void finish(result, path)
  }
  async function finish(result: Promise<Receipt>, path:string) {
    try {
      const receipt = await result
      if (lifetime.signal.aborted) return
      id = receipt.jobId || ''
      tracked.value = undefined
      message.value = path === 'database/schedule' ? '已保存备份计划。'
        : path === 'mail/confirm' ? '已登记人工实收反馈。' : '已受理 · ' + id
      if (page === 1) snapshot = ''
    } catch (err) {
      if (lifetime.signal.aborted) return
      issue.value = errorText(err) + (err instanceof RequestError
        ? err.status === 409 ? ' 请核对最新状态后重新确认。' : ''
        : ' 受理情况未确认，请先核对记录，避免重复提交。')
    } finally {
      if (!lifetime.signal.aborted) {
        pending.value = false
        void refresh()
      }
    }
  }
  function visibility() {
    if (document.hidden) stop()
    else void refresh()
  }
  onMounted(() => { document.addEventListener('visibilitychange', visibility); visibility() })
  onUnmounted(() => {
    lifetime.abort()
    stop()
    document.removeEventListener('visibilitychange', visibility)
  })
  return {data,list,tracked,action,loading,pending,error,message,issue,refresh,search,turn,review,submit}
}
