import { computed, nextTick, onUnmounted, shallowRef, watch } from 'vue'
import { errorText, RequestError, useRequest } from './api'
import { requestId, type Operation } from './operations'
import { useResource } from './useResource'

// Re-read on review so the operator sees current participants and the write
// carries the revision actually reviewed. A background poll must not rebase edits.
export function useRuntime<T extends {version:number;available:boolean}>(path:string) {
  const request = useRequest()
  const {data,loading,load,error,freeze} = useResource<T>(()=>path,true)
  const action = shallowRef<Operation>()
  const issue = shallowRef('')
  const message = shallowRef('')
  const pending = shallowRef(false)
  const busy = computed(()=>pending.value || !!action.value)
  const controller = new AbortController()
  const {signal} = controller
  let trigger:HTMLElement|null = null
  onUnmounted(()=>controller.abort())
  watch([issue,message],()=>{ if (issue.value || message.value) window.scrollTo(0,0) })
  function close() {
    const restore = action.value && trigger
    action.value = undefined
    if (!signal.aborted) freeze(false)
    if (restore) void nextTick(()=>restore.focus({preventScroll:true}))
    trigger = null
  }
  async function review(version:number, make:(current:T)=>Operation|string) {
    if (busy.value || error.value) return
    trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    issue.value = message.value = ''
    pending.value = true
    freeze(true)
    try {
      const current = await load()
      if (!current || signal.aborted) return
      if (!current.available) return issue.value = '无法核实当前设置，请联系维护人员。'
      if (current.version!==version) return issue.value = '设置已更新，请重新核对。'
      const next = make(current)
      if (typeof next==='string') issue.value = next
      else action.value = next
    } finally {
      pending.value = false
      if (!action.value) close()
    }
  }
  async function submit(saved?:()=>void) {
    const op = action.value
    if (!op || pending.value) return
    pending.value = true
    action.value = undefined
    try {
      const result = await request<{version:number}>(op.path,{body:{...op.params,requestId:requestId()},signal})
      if (signal.aborted) return
      saved?.()
      message.value = op.label+'成功，当前修订 '+result.version+'。'
    } catch (err) {
      issue.value = err instanceof RequestError ? errorText(err) : '未收到操作结果。请先核对设置与操作日志，避免重复提交。'
    } finally {
      pending.value = false
      close()
    }
  }
  return {data,loading,error,load,action,issue,message,busy,review,submit,close}
}
