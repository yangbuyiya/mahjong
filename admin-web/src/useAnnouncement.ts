import { computed, onUnmounted, reactive, shallowRef, watch } from 'vue'
import { errorText, RequestError, useRequest } from './api'
import { time } from './contracts'
import { requestId, type Operation } from './operations'
import { beijing, channelNames, invalidText, kinds, length, windowLabel, type Content, type NoticeDetail } from './site'
import { useResource } from './useResource'

export function useAnnouncement(initialId:string, viewer:boolean) {
  const id = shallowRef(initialId)
  const path = () => id.value ? 'announcements/detail?id=' + encodeURIComponent(id.value) : undefined
  const {data,error,loading,load} = useResource<NoticeDetail>(path, viewer)
  const request = useRequest()
  const controller = new AbortController()
  const {signal} = controller
  const pending = shallowRef(false)
  const message = shallowRef('')
  const issue = shallowRef('')
  const stale = shallowRef(false)
  const action = shallowRef<Operation>()
  const form = reactive<Content>({kind:'general',title:'',body:'',lobby:true,popup:false,table:false})
  const schedule = reactive({timed:false,start:'',end:''})
  const item = computed(()=>data.value?.item)
  const live = computed(()=>item.value?.status==='live')
  const canEdit = computed(()=>!viewer && item.value?.status!=='scheduled')
  const dirty = computed(()=>{
    const draft = data.value?.draft
    return !draft || (Object.keys(form) as (keyof Content)[]).some(k=>form[k]!==draft[k])
  })
  watch(data,value=>{
    if (!value || viewer) return
    const {kind,title,body,lobby,popup,table} = value.draft || value.item
    Object.assign(form,{kind,title,body,lobby,popup,table})
    Object.assign(schedule,{timed:false,start:'',end:''})
  })
  async function reload() {
    const latest = await load(true,true)
    if (latest) {
      stale.value = false
      issue.value = ''
    }
  }
  function failure(error:unknown, write:boolean) {
    stale.value = !(error instanceof RequestError) || [404,409].includes(error.status) || error.status>=500
    issue.value = write && !(error instanceof RequestError)
      ? '未收到操作结果。请先核对最新公告和操作日志，避免重复提交。' : errorText(error)
  }
  async function submit(operation:Pick<Operation,'path'|'params'|'label'>) {
    if (pending.value || stale.value) return
    action.value = undefined
    pending.value = true
    issue.value = message.value = ''
    try {
      const result = await request<{id:string}>(operation.path,{
        body:{...operation.params,requestId:requestId()},signal,
      })
      if (signal.aborted) return
      id.value = result.id
      message.value = operation.label + '成功。'
      await load(false,true)
      window.scrollTo(0,0)
    } catch (err) { failure(err,true) }
    finally { pending.value = false }
  }
  function save() {
    if (!canEdit.value || pending.value) return
    issue.value = message.value = ''
    if (!length(form.title) || length(form.title)>40 || invalidText(form.title))
      return issue.value = '标题限 1 至 40 字，请去除控制字符。'
    if (!length(form.body) || length(form.body)>300 || invalidText(form.body.replace(/\n/g,'')))
      return issue.value = '正文限 1 至 300 字，可换行，请去除控制字符。'
    if (!channelNames(form)) return issue.value = '请选择至少一个展示渠道。'
    const {title,body,kind,lobby,popup,table} = form
    void submit({label:'保存草稿',path:'announcements/save',params:{
      id:id.value,version:String(item.value?.version??0),kind,title:title.trim(),body:body.trim(),
      lobby:lobby?'1':'0',popup:popup?'1':'0',table:table?'1':'0',
    }})
  }
  async function review(method:'publish'|'unschedule'|'withdraw') {
    const url = path()
    if (viewer || !url || pending.value || stale.value || (method==='publish' && dirty.value)) return
    pending.value = true
    issue.value = message.value = ''
    try {
      const latest = await request<NoticeDetail>(url,{activity:true,signal})
      if (latest.item.version!==item.value?.version) {
        stale.value = true
        issue.value = '公告已变化，请重新核对。'
        return
      }
      const publish = method==='publish'
      const notice = publish ? latest.draft : latest.item
      if (!notice) return
      const params:Record<string,string> = {id:id.value,version:String(latest.item.version)}
      const label = publish ? (live.value?'发布更正版':schedule.timed?'定时发布':'立即发布')
        : method==='unschedule'?'取消排期':'撤回公告'
      let range = windowLabel(notice)
      if (publish) {
        const startAt = schedule.timed ? beijing(schedule.start) : null
        const endAt = schedule.end ? beijing(schedule.end) : null
        if (startAt!==null && !(startAt>latest.now)) return issue.value = '定时发布须晚于当前北京时间。'
        if (endAt!==null && !(endAt>(startAt??latest.now))) return issue.value = '下架时间须晚于生效时间。'
        params.startAt = String(startAt??'')
        params.endAt = String(endAt??'')
        range = windowLabel({startAt,endAt})
      }
      action.value = {label,path:'announcements/'+method,params,
        target:[['公告',kinds[notice.kind]+' · 第 '+notice.edition+' 版'],['标题',notice.title],['正文',notice.body],
          ['展示渠道',channelNames(notice)],['北京时间',range],['核对时间',time(latest.now)],['范围','全服注册玩家和游客']],
        danger:method==='withdraw' || (publish && live.value),
        warning:publish ? (live.value?'立即替换正在展示的原版，新版入厅弹窗可再次展示。':'生效后按所选渠道展示。发布成功不代表玩家已读。')
          : method==='unschedule'?'取消后回到草稿，原排期不再生效。':'立即从所有展示渠道移除此版公告。'}
    } catch (err) { failure(err,false) }
    finally { pending.value = false }
  }
  onUnmounted(()=>controller.abort())
  return {item,live,data,loading,error,pending,message,issue,stale,action,form,schedule,canEdit,dirty,reload,save,review,submit}
}
