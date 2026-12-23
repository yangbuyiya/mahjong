import { computed, onUnmounted, reactive, shallowRef, watch } from 'vue'
import { errorText, RequestError, useRequest } from './api'
import { servicePhases, time, type Overview } from './contracts'
import { requestId, type Operation } from './operations'
import { beijing, blockers, invalidText, length, localInput, progress, type ServiceState } from './site'
import { useResource } from './useResource'

const labels = {prepare:'开始准备维护',update:'更新维护提示',confirm:'确认维护前备份',cancel:'取消准备',reopen:'恢复开放'}
const warnings = {
  prepare:'立即停止开局，取消匹配，结束等待房和局间等待，释放邀请。在局玩家可打完当前单局。清桌后仍需人工确认备份。',
  update:'新提示立即对玩家可见。预计时间仅供参考，不影响维护进度，到点不会自动开放。',
  confirm:'本次将生成一份独立的维护前备份。校验通过并满足清桌条件后自动进入正式维护，玩家只能查看维护信息。',
  cancel:'立即开放新局，取消本周期的维护确认。进行中的备份不会触发维护，已释放的房间、匹配和邀请不会恢复。',
  reopen:'请核实升级和维护结果。恢复开放后，在线玩家自动回到大厅，需重新约局或匹配。',
}
type Method = keyof typeof labels

export function useServiceMode() {
  const request = useRequest()
  const {data,error,load,loading,freeze} = useResource<ServiceState>(()=>'serviceMode',true)
  const action = shallowRef<Operation>()
  const pending = shallowRef(false)
  const issue = shallowRef('')
  const message = shallowRef('')
  const form = reactive({text:'',expected:''})
  const controller = new AbortController()
  const {signal} = controller
  const busy = computed(()=>pending.value || !!action.value || !!error.value)
  function fill() {
    const state = data.value
    const value = state?.phase==='open' ? state.defaults : state
    form.text = value?.message || ''
    form.expected = value?.expectedAt ? localInput(value.expectedAt) : ''
  }
  // Each poll recomputes the proposed time. Leave the operator's draft alone.
  watch(()=>data.value?.version,fill)
  async function reset() {
    if (busy.value || data.value?.phase!=='open') return
    pending.value = true
    issue.value = message.value = ''
    try {
      const latest = await load()
      if (latest?.phase==='open' && latest.defaults && !signal.aborted) fill()
    } finally { pending.value = false }
  }
  function close() {
    action.value = undefined
    if (!signal.aborted) freeze(false)
  }
  async function review(method:Method) {
    const prior = data.value
    if (busy.value || !prior) return
    pending.value = true
    issue.value = message.value = ''
    freeze(true)
    try {
      const current = await load()
      if (!current || signal.aborted) return
      if (current.version!==prior.version) return issue.value = '维护状态已更新，请按最新状态重新核对。'
      const params:Record<string,string> = {version:String(current.version)}
      const target:Operation['target'] = [
        ['当前状态',servicePhases[current.phase]],['清桌情况',progress(current)],['核对时间',time(current.now)+' 北京时间'],
      ]
      if (current.phase!=='open') target.push(['维护周期',String(current.cycle)])
      if (method==='prepare' || method==='update') {
        const at = beijing(form.expected)
        if (!length(form.text) || length(form.text)>120 || invalidText(form.text) || /[\p{Zl}\p{Zp}]/u.test(form.text))
          return issue.value = '维护说明限 1 至 120 字，仅支持单行纯文本。'
        if (!(at>current.now)) return issue.value = '请选择晚于当前北京时间的预计恢复时间。'
        params.message = form.text.trim()
        params.expectedAt = String(at)
        target.push(['维护说明',params.message],['预计恢复',time(at)+' 北京时间'])
      } else if (current.expectedAt) {
        target.push(['维护说明',current.message],['预计恢复',time(current.expectedAt)+' 北京时间'])
      }
      if (method==='confirm' || method==='reopen') {
        if (current.blocker || !current.clear)
          return issue.value = current.blocker ? blockers[current.blocker] : '尚未确认清桌，请等待状态更新。'
        if (method==='reopen') {
          const overview = await request<Overview>('overview',{activity:true,signal})
          if (overview.service!=='ok' || overview.database!=='ok')
            return issue.value = '游戏服务或数据库异常，请排查后再恢复开放。'
          target.push(['游戏版本','v'+overview.version],['服务状态','游戏和数据库正常'])
          if (current.attempt) target.push(['本次备份',current.attempt.jobId])
        }
      }
      action.value = {path:'serviceMode/'+method,label:labels[method],params,target,warning:warnings[method],danger:method!=='update'}
    } catch (err) { issue.value = errorText(err) }
    finally {
      pending.value = false
      if (!action.value) close()
    }
  }
  async function submit() {
    const op = action.value
    if (pending.value || !op) return
    pending.value = true
    action.value = undefined
    try {
      await request(op.path,{body:{...op.params,requestId:requestId()},signal})
      message.value = op.path==='serviceMode/confirm' ? '已受理本次备份，请核对任务结果和维护状态。' : op.label+'成功。'
    } catch (err) {
      issue.value = err instanceof RequestError ? errorText(err) : '未收到操作结果。请先核对维护状态与操作日志，避免重复提交。'
    } finally {
      pending.value = false
      close()
    }
  }
  onUnmounted(()=>controller.abort())
  return {data,error,load,loading,action,busy,pending,issue,message,form,close,review,submit,reset}
}
