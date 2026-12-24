import { fail } from './errors.js'
import { random, transaction } from './store.js'
import { siteAudit } from './site-audit.js'

const states=['draft','scheduled','live','expired','withdrawn']
const types=['general','update']
const pageSize=20
function integer(s) {
  if (!/^(0|[1-9]\d*)$/.test(s) || !Number.isSafeInteger(+s)) fail('invalid')
  return +s
}
function time(s) {
  if (s==='') return null
  const at=integer(s)
  if (at>253402300799999) fail('notice_time')
  return at
}
function content(body) {
  if (!types.includes(body.kind)) fail('invalid')
  const title=body.title.trim(), text=body.body.replace(/\r\n?/g,'\n').trim()
  const valid=(str,n)=>str && str.isWellFormed() && [...str].length<=n
  if (!valid(title,40) || !valid(text,300) ||
    /[\p{Cc}\p{Cf}]/u.test(body.title+body.body.replace(/\r\n?|\n/g,''))) fail('notice_content')
  const channels=[body.lobby,body.popup,body.table]
  if (!channels.every(c=>c==='1'||c==='0') || !channels.includes('1')) fail('notice_channels')
  return [body.kind,title,text,...channels.map(Number)]
}
function project(row) {
  const {id,edition,title,body,kind,lobby,popup,at_table,startAt,endAt}=row
  return {id,edition,title,body,kind,lobby:!!lobby,popup:!!popup,table:!!at_table,startAt,endAt}
}
function item(row,viewer=false) {
  const {version,status,updatedAt,hasDraft}=row
  return {...project(row),status,version:viewer?row.edition:version,
    updatedAt:viewer?row.startAt:updatedAt,hasDraft:!viewer && !!hasDraft}
}

export function createAnnouncements({db,now=Date.now,changed=()=>{}}) {
  transaction(db,()=>db.exec(`
    CREATE TABLE IF NOT EXISTS site_notices (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, current INTEGER NOT NULL, draft INTEGER,
      updatedAt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS site_editions (
      id TEXT NOT NULL REFERENCES site_notices(id), edition INTEGER NOT NULL,
      title TEXT NOT NULL,body TEXT NOT NULL,kind TEXT NOT NULL,lobby INTEGER NOT NULL,
      popup INTEGER NOT NULL,at_table INTEGER NOT NULL,status TEXT NOT NULL,
      startAt INTEGER,endAt INTEGER,author INTEGER NOT NULL,withdrawnAt INTEGER,
      PRIMARY KEY(id,edition)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS site_starts ON site_editions(status,startAt);
    CREATE INDEX IF NOT EXISTS site_ends ON site_editions(status,endAt);
    CREATE INDEX IF NOT EXISTS site_updated ON site_notices(updatedAt,id);
  `))
  const join=`SELECT e.*,n.version,n.updatedAt,n.draft IS NOT NULL AS hasDraft
    FROM site_notices n JOIN site_editions e ON n.id=e.id`
  const current=join+' AND e.edition=n.current'
  const one=db.prepare(current+' WHERE n.id=?')
  const older=db.prepare(join+' WHERE n.id=? AND e.edition<>n.current ORDER BY e.edition DESC')
  const parent=db.prepare('SELECT * FROM site_notices WHERE id=?')
  const queued=db.prepare(`SELECT id,edition,startAt,endAt,status FROM site_editions
    WHERE (status='scheduled' AND startAt<=?) OR (status='live' AND endAt<=?)`)
  const setStatus=db.prepare('UPDATE site_editions SET status=?,withdrawnAt=? WHERE id=? AND edition=?')
  const update=db.prepare(`UPDATE site_notices SET version=version+1,updatedAt=?,current=?,draft=?
    WHERE id=? AND version=?`)
  const next=db.prepare(`SELECT min(t) t FROM (
    SELECT min(startAt) t FROM site_editions WHERE status='scheduled'
    UNION ALL SELECT min(endAt) FROM site_editions WHERE status='live')`)
  const publicRows=db.prepare(current+` WHERE e.status='live' AND e.startAt<=?
    AND (e.endAt IS NULL OR e.endAt>?) ORDER BY e.startAt DESC,e.id`)
  let timer, closed=false, cache=[], due=0, sampledAt=0
  function notify() {
    try { changed() } catch { console.error('公告同步失败，客户端可重新同步') }
  }
  function schedule(at) {
    clearTimeout(timer)
    if (closed) return
    timer=setTimeout(()=>{
      try { refresh(true) }
      catch {
        cache=[]
        due=now()+1000
        schedule(now())
        notify()
      }
    },Math.max(1,Math.min(30000,due-at))).unref()
  }
  // Keep a public projection in memory. A new handshake cannot reveal a
  // scheduled edition or a draft, even when the process clock changes.
  function refresh(force=false) {
    const at=now()
    if (closed || !force && at>=sampledAt && at<due) return
    const rows=queued.all(at,at)
    if (rows.length) transaction(db,()=>{
      for (const {id,edition,endAt} of rows) {
        const expired=endAt!==null && endAt<=at
        setStatus.run(expired?'expired':'live',null,id,edition)
        db.prepare('UPDATE site_notices SET version=version+1,updatedAt=? WHERE id=?').run(at,id)
        siteAudit(db,at,{action:expired?'notice_expire':'notice_start',noticeId:id,edition})
      }
    })
    const visible=publicRows.all(at,at).map(project)
    const different=visible.length!==cache.length || visible.some((v,i)=>
      v.id!==cache[i].id || v.edition!==cache[i].edition)
    cache=visible
    sampledAt=at
    due=Math.min(next.get().t ?? Infinity,at+30000)
    // When the clock moves back behind a live start, recheck at that boundary.
    if (db.prepare("SELECT 1 FROM site_editions WHERE status='live' AND startAt>? LIMIT 1").get(at)) {
      due=Math.min(due,db.prepare("SELECT min(startAt) t FROM site_editions WHERE status='live' AND startAt>?").get(at).t)
    }
    schedule(at)
    if (different) notify()
  }
  function published() {
    try { refresh();return cache } catch { return [] }
  }
  function list({query,user}) {
    refresh()
    const viewer=user.role==='viewer',page=integer(query.get('page')??'1')
    const status=query.get('status'),kind=query.get('kind'),at=now()
    if (!page || page>1000000 || status!==null && !states.includes(status) || kind!==null && !types.includes(kind)) fail('invalid')
    if (viewer && status && status!=='live') fail('forbidden')
    const filters=[],params=[]
    if (viewer || status==='live') {
      filters.push("e.status='live' AND e.startAt<=? AND (e.endAt IS NULL OR e.endAt>?)")
      params.push(at,at)
    }
    if (kind) {filters.push('e.kind=?');params.push(kind)}
    if (status) {filters.push('e.status=?');params.push(status)}
    const sql=current+(filters.length?' WHERE '+filters.join(' AND '):'')
    const total=db.prepare('SELECT COUNT(*) n FROM ('+sql+')').get(...params).n
    const order=viewer?'e.startAt':'n.updatedAt'
    const items=db.prepare(sql+' ORDER BY '+order+' DESC,e.id LIMIT ? OFFSET ?')
      .all(...params,pageSize,(page-1)*pageSize).map(r=>item(r,viewer))
    return {items,total,page,pageSize,now:at}
  }
  function detail({query,user}) {
    refresh()
    const id=query.get('id')
    if (!/^[a-f0-9]{32}$/.test(id)) fail('invalid')
    const row=one.get(id),at=now(),viewer=user.role==='viewer'
    if (!row || viewer && (row.status!=='live'||row.startAt>at||row.endAt!==null&&row.endAt<=at)) fail('missing')
    const rest=viewer?[]:older.all(id)
    const draft=row.status==='draft'?row:rest.find(r=>r.status==='draft')
    return {item:item(row,viewer),draft:draft?item(draft):null,
      history:rest.filter(r=>r.status!=='draft').map(r=>item(r)),now:at}
  }

  function write(action,{body,user,mutate}) {
    refresh()
    const version=integer(body.version),fresh=action==='save' && body.id===''
    if (fresh?version!==0:!/^[0-9a-f]{32}$/.test(body.id)) fail('invalid')
    const id=fresh?random(16):body.id
    return mutate({},()=>{
      const at=now()
      if (fresh) db.prepare('INSERT INTO site_notices VALUES(?,0,1,NULL,?)').run(id,at)
      const n=parent.get(id)
      if (!n) fail('missing')
      const row=one.get(id)
      let {current,draft}=n
      const live=row?.status==='live'
      if (version!==n.version || row?.status==='scheduled' && row.startAt<=at ||
        live && row.endAt!==null && row.endAt<=at) fail('notice_conflict')
      let edition=current
      if (action==='save') {
        if (row?.status==='scheduled') fail('notice_conflict')
        const [kind,title,text,...channels]=content(body)
        draft??=fresh?1:db.prepare('SELECT max(edition)+1 n FROM site_editions WHERE id=?').get(id).n
        edition=draft
        if (!live) current=draft
        db.prepare(`INSERT INTO site_editions
          (id,edition,kind,title,body,lobby,popup,at_table,author,status) VALUES(?,?,?,?,?,?,?,?,?,'draft')
          ON CONFLICT(id,edition) DO UPDATE SET kind=excluded.kind,title=excluded.title,body=excluded.body,
          lobby=excluded.lobby,popup=excluded.popup,at_table=excluded.at_table,author=excluded.author
          WHERE status='draft'`).run(id,draft,kind,title,text,...channels,user.uid)
      } else if (action==='publish') {
        if (draft===null) fail('notice_conflict')
        const start=time(body.startAt),end=time(body.endAt)
        if (start!==null && (live || start<=at) || end!==null && end<=(start??at)) fail('notice_time')
        if (live) setStatus.run('withdrawn',at,id,current)
        current=edition=draft
        draft=null
        db.prepare(`UPDATE site_editions SET status=?,startAt=?,endAt=?,author=?
          WHERE id=? AND edition=? AND status='draft'`).run(start===null?'live':'scheduled',start??at,end,user.uid,id,current)
      } else if (action==='unschedule') {
        if (row?.status!=='scheduled') fail('notice_conflict')
        draft=current
        db.prepare("UPDATE site_editions SET status='draft',startAt=NULL,endAt=NULL WHERE id=? AND edition=?").run(id,current)
      } else {
        if (!live) fail('notice_conflict')
        setStatus.run('withdrawn',at,id,current)
        if (draft!==null) current=draft
      }
      if (!update.run(at,current,draft,id,version).changes) fail('notice_conflict')
      return {result:{id,version:version+1},site:{noticeId:id,edition},after(){
        due=0
        try {refresh(true)} catch {schedule(now())}
      }}
    })
  }
  refresh(true)
  return {list,detail,published,refresh,
    save:ctx=>write('save',ctx),publish:ctx=>write('publish',ctx),
    unschedule:ctx=>write('unschedule',ctx),withdraw:ctx=>write('withdraw',ctx),
    close(){closed=true;clearTimeout(timer);cache=[]}}
}
