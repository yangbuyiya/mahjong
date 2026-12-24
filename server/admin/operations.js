import { audit, digest, transaction } from './store.js'
import { fail } from './errors.js'
import { jobAudit } from './job-audit.js'
import { siteAudit } from './site-audit.js'

const staff = ['super','admin','viewer']
const operators = ['super','admin']
const player = ['uid','version']
const room = ['code','instance','version']
const games = ['uid','from','to','variant','mode','snapshot']
function get(key, query, roles=staff) {
  const [service,method='list'] = key.split('/')
  return [key,{service,method,query,roles}]
}
function post(key, fields, roles=operators) {
  const [service,method] = key.split('/')
  return [key,{service,method,roles,action:method,fields:[...fields,'requestId']}]
}

export const operations = [
  get('players',['uid','name','status','ban','page']),
  get('players/detail',['uid']),
  get('players/notes',['uid','page'],operators),
  get('players/bans',['uid','page'],operators),
  post('players/note',[...player,'text']),
  post('players/rename',[...player,'name','reason']),
  post('players/disconnect',[...player,'reason']),
  post('players/ban',[...player,'duration','reason']),
  post('players/unban',[...player,'banId','reason']),
  get('rooms',['code','mode','variant','status','abnormal','page']),
  get('rooms/detail',['code','instance']),
  post('rooms/notify',[...room,'text']),
  post('rooms/dissolve',[...room,'reason']),
  get('games',[...games,'page']),
  get('games/detail',[...games,'id']),
  post('games/export',[...games,'total'],['super']),
]

function job(path,fields,action,phase='accepted') {
  const [key,route]=post(path,fields,['super'])
  return [key,{...route,action,phase}]
}

export const maintenance = [
  get('database',[],['super']),
  get('database/jobs',['id','type','status','page','snapshot'],['super']),
  job('database/check',[],'db_check'),
  job('database/backup',[],'db_backup'),
  job('database/schedule',['enabled','time','retentionDays','version'],'db_schedule','completed'),
  get('mail',['days'],['super']),
  get('mail/events',['id','from','to','purpose','status','page','snapshot'],['super']),
  job('mail/check',['mode'],'mail_check'),
  job('mail/test',['target','email'],'mail_test'),
  job('mail/confirm',['eventId'],'mail_confirm','completed'),
]

function sitePost(service,method,fields) {
  const mode=service==='serviceMode'
  const [key,route]=post(service+'/'+method,fields,mode?['super']:operators)
  return [key,{...route,action:(mode?'mode_':'notice_')+method}]
}
const notice=['id','version']
const prompt=['version','message','expectedAt']
function runtimePost(path,fields) {
  const [key,route]=post(path,[...fields,'version'],['super'])
  return [key,{...route,action:key.replace('/','_')}]
}
export const runtimeOperations=[
  get('monitoring',[]),
  get('voice',[]),
  runtimePost('voice/toggle',['enabled']),
  get('settings',[],['super']),
  runtimePost('settings/save',['rounds','turnSeconds','matchEnabled','practiceEnabled','maintenanceMessage','maintenanceMinutes']),
]

export const siteOperations=[
  get('announcements',['page','status','kind']),
  get('announcements/detail',['id']),
  sitePost('announcements','save',[...notice,'title','body','kind','lobby','popup','table']),
  sitePost('announcements','publish',[...notice,'startAt','endAt']),
  sitePost('announcements','unschedule',notice),
  sitePost('announcements','withdraw',notice),
  get('serviceMode',[]),
  sitePost('serviceMode','prepare',prompt),
  sitePost('serviceMode','update',prompt),
  sitePost('serviceMode','confirm',['version']),
  sitePost('serviceMode','cancel',['version']),
  sitePost('serviceMode','reopen',['version']),
]

// Never replay an external effect. An unknown response after the commit must
// be reconciled against the current view, even if the same key is reused.
export function operationContext(route, context) {
  const {db,access,req,res,user,body,event,now} = context
  if (!route.fields) return context
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(body.requestId)) fail('invalid')
  const requestKey = digest(user.uid+'/'+body.requestId)
  function unique() {
    if (db.prepare('SELECT 1 FROM admin_operations WHERE request_key=?').get(requestKey)) fail('duplicate')
  }
  unique()
  function authorized() {
    try {
      const actor=access.identify(req)
      return actor.uid===user.uid && route.roles.includes(actor.role)
    } catch { return false }
  }
  function mutate(meta, write) {
    const {target=null,reason='ok',duration=null,roomCode=null,round=null,count=null,from=null,to=null} = meta
    if (Number.isSafeInteger(target) && target>0) event.target=target
    const {result={},after,id} = transaction(db,()=>{
      const actor = access.identify(req)
      if (user.uid!==actor.uid || !route.roles.includes(actor.role)) fail('forbidden')
      unique()
      const changes = write()
      const entry={action:route.action,actor:user.uid,target,reason}
      const site=changes.site ?? meta.site
      const id = site ? siteAudit(db,now(),{...site,...entry}) : route.phase
        ? jobAudit(db,now(),{...entry,phase:route.phase,jobId:meta.jobId ?? changes.result?.jobId})
        : audit(db,now(),entry)
      changes.record?.(id)
      db.prepare(`INSERT INTO admin_operations
        (audit_id,request_key,room_code,round,duration,rows,from_date,to_date) VALUES(?,?,?,?,?,?,?,?)`)
        .run(id,requestKey,roomCode,round,changes.duration ?? duration,count,from,to)
      access.touch(actor)
      return {...changes,id}
    })
    // Delivery is recorded separately. A missing value means delivery is
    // unknown, never that a browser has actually displayed or saved anything.
    function delivered(number) {
      try {
        db.prepare('UPDATE admin_operations SET delivered=? WHERE audit_id=? AND delivered IS NULL')
          .run(number,id)
      } catch { console.error('后台操作的交付结果未能记录') }
    }
    if (route.action==='export') {
      res.once('finish',()=>delivered(count))
      res.once('close',()=>{ if (!res.writableFinished) delivered(0) })
    }
    after?.()
    if (route.action==='notify') delivered(result.sent)
    return result
  }
  return {...context,mutate,authorized}
}
