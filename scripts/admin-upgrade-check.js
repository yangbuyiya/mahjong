// Run against the two extracted application layers only, with fresh data in a private temp folder.
// node scripts/admin-upgrade-check.js <previous /app> <current /app>
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { WebSocket } from 'ws'

const roots = process.argv.slice(2).map(path=>resolve(path))
assert.equal(roots.length,2)
const versions=await Promise.all(roots.map(async dir=>JSON.parse(await readFile(join(dir,'package.json'),'utf8')).version))
assert.ok(['2.0.4→2.0.5','2.0.5→2.0.6'].includes(versions.join('→')))
const [old,current] = await Promise.all(roots.map(dir=>import(pathToFileURL(join(dir,'server/index.js')))))
const [{createHistory},{createRoomStore},{metricsStore}]=await Promise.all(
  ['account/history','persistence/room-store','admin/metrics-store'].map(
    path=>import(pathToFileURL(join(roots[0],'server',path+'.js')))))
const temp = await mkdtemp(join(tmpdir(),'mahjong-upgrade-'))
const email='staff@example.test', password='test-long-password'

// Keep the input and every candidate data directory separate. Do not start an
// application or mail transport while preparing a restored database.
async function recover(folder,backupId,first) {
  const {prepareRestore}=await import(pathToFileURL(join(roots[1],'server/admin/restore-copy.js')))
  const root=await mkdtemp(join(temp,'isolated-'))
  const snapshot=join(folder,'backups',backupId+'.sqlite')
  const original=await readFile(snapshot)
  await writeFile(join(folder,'smtp-address.json'),'{}',{flag:'wx'})
  for(const kind of ['online','stopped','migration']) {
    const stage=join(root,kind),target=join(root,kind+'-data')
    await mkdir(stage)
    await mkdir(target)
    let source=stage
    if(kind==='online') {
      await copyFile(snapshot,join(stage,'mahjong.sqlite'))
    } else {
      const archive=stage+'.tar.gz'
      const stopped=kind==='stopped'
      execFileSync('tar',['-czf',archive,'-C',stopped?folder:dirname(folder),
        ...stopped?['--exclude=./backups']:[],'.'],{windowsHide:true})
      execFileSync('tar',['-xzf',archive,'-C',stage],{windowsHide:true})
      if(stopped) await assert.rejects(readFile(join(source,'backups',backupId+'.sqlite')),{code:'ENOENT'})
      else {
        source=join(stage,'account')
        assert.deepEqual(await readFile(join(source,'backups',backupId+'.sqlite')),original)
      }
      assert.equal(await readFile(join(source,'smtp-address.json'),'utf8'),'{}')
    }
    const input=await readFile(join(source,'mahjong.sqlite'))
    const result=prepareRestore(source,target)
    assert.equal(result,join(target,'account','mahjong.sqlite'))
    assert.throws(()=>prepareRestore(source,target))
    assert.deepEqual(await readFile(join(source,'mahjong.sqlite')),input)
    const db=new DatabaseSync(result,{readOnly:true})
    try {
      const value=sql=>Object.values(db.prepare(sql).get())[0]
      assert.equal(value('PRAGMA integrity_check'),'ok')
      assert.ok(!db.prepare('PRAGMA foreign_key_check').get())
      assert.equal(value('SELECT enabled FROM admin_backup_policy'),0)
      assert.equal(value("SELECT COUNT(*) FROM admin_db_jobs WHERE status IN ('pending','running')"),0)
      assert.equal(value('SELECT COUNT(*) FROM admin_db_alerts WHERE registered=0'),0)
      assert.equal(value("SELECT COUNT(*) FROM admin_mail_events WHERE status IN ('queued','running')"),0)
      for(const table of ['account_sessions','admin_sessions','admin_setup']) {
        assert.equal(value('SELECT COUNT(*) FROM '+table),0)
      }
      assert.equal(value('SELECT COUNT(*) FROM history'),kind==='online'?1:2)
      assert.equal(value('SELECT hand_id FROM game_snapshots'),first)
      assert.equal(value('SELECT accepted FROM friend_pairs'),1)
      assert.equal(value("SELECT uid FROM admin_roles WHERE role='super'"),1)
      assert.equal(value('SELECT uid FROM admin_player_bans WHERE ended_at IS NULL'),2)
      assert.equal(value("SELECT revision FROM admin_runtime_settings WHERE scope='voice'"),2)
      assert.equal(value("SELECT json_extract(data,'$.matchEnabled') FROM admin_runtime_settings WHERE scope='settings'"),0)
      assert.equal(value("SELECT json_extract(data,'$.enabled') FROM admin_runtime_settings WHERE scope='voice'"),0)
      assert.equal(value("SELECT COUNT(*) FROM admin_runtime_audit WHERE field='enabled'"),1)
    } finally {db.close()}
  }
  assert.deepEqual(await readFile(snapshot),original)
  console.log('✓ 在线单文件、排除 backups 的停服包和完整迁移包隔离恢复，禁止覆盖，旧凭据及任务已清理')
}

async function exercise(folder) {
  const dbPath = join(folder,'mahjong.sqlite')
  let first, server, url
  const inbox = new Map()
  const alerts=[]
  const mail={config:{host:'smtp.example.test',port:465,tls:'TLS',from:'n***@example.test',mode:'auto'},
    async alert(target,{jobId}) {alerts.push([target,jobId]);return {source:'doh'}}}
  const options={accounts:{dbPath,mail,sendCode:async({email,code})=>inbox.set(email,code)},
    voice:{origin:'http://127.0.0.1',policy:'relay',turnUrls:['turn:relay.example.test'],turnSecret:'a'.repeat(40)},
    timings:{turn:90000,bot:90000}}
  async function request(path,data,session={}) {
    const headers={origin:url,'content-type':'application/json','x-admin-request':'1'}
    if(session.cookie) headers.cookie=session.cookie
    if(session.csrf) headers['x-csrf-token']=session.csrf
    const res=await fetch(url+'/api/'+path,{method:data?'POST':'GET',headers,body:JSON.stringify(data)})
    const result=await res.json()
    assert.ok(res.ok,path+' '+res.status)
    return {...result,cookie:res.headers.get('set-cookie')?.split(';')[0]}
  }
  function dbAction(action) {
    const db = new DatabaseSync(dbPath)
    try {return action(db)} finally {db.close()}
  }
  async function open(version,guest=false) {
    server = version.createServer(guest?{...options,accounts:null,dbPath}:options)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    url='http://127.0.0.1:'+server.address().port
    assert.equal((await fetch(url+'/healthz')).status,200)
    assert.equal((await fetch(url+'/admin/')).status,200)
    assert.equal(server.address().address,'127.0.0.1')
  }
  async function close() {
    server.checkpoint()
    await new Promise(resolve=>server.close(resolve))
    server=null
  }
  async function guestRestrictions() {
    await open(current,true)
    assert.equal((await request('admin/status')).state,'disabled')
    const ws=new WebSocket(url.replace('http:','ws:')+'/ws',{origin:url})
    try {
      await once(ws,'open')
      const response=once(ws,'message')
      ws.send(JSON.stringify({type:'hello',name:'临时游客'}))
      const {site}=JSON.parse((await response)[0])
      assert.equal(site.entries.matchEnabled,false)
      assert.equal(site.entries.practiceEnabled,false)
      assert.equal(site.entries.voice.enabled,false)
      assert.equal(site.entries.voice.policy,'relay')
      assert.equal(site.entries.voice.version,2)
      assert.doesNotMatch(JSON.stringify(site),/模板|relay.example/)
    } finally {ws.close();await once(ws,'close')}
    await close()
  }
  // Exercise the previous writer while the server is offline with no real accounts.
  function finishOldHand(handId) {
    dbAction(db=>{
      const store=createRoomStore(db,createHistory(db))
      store.onSettlement=metricsStore(db,Date.now()).settlement
      const roster={mode:'practice',round:1,seats:[{uid:1,name:'测试员'},
        ...['东','西','南'].map(name=>({name,bot:true}))]}
      const game={phase:'over',variant:'hongzhong',reason:'胡牌结算',
        players:[8,-8,0,0].map(score=>({score})),
        statement:{winners:[{seat:0,type:'hu'}],transfers:[]}}
      store.save({handId,roster,game,code:'990001',mode:'practice',variant:'hongzhong'},Date.now(),true)
    })
  }
  function check(expected) {
    dbAction(db=>{
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
      assert.ok(!db.prepare('PRAGMA foreign_key_check').get())
      assert.equal(db.prepare('SELECT COUNT(*) n FROM accounts').get().n,2)
      assert.equal(db.prepare('SELECT score FROM history').get().score,8)
      assert.equal(db.prepare('SELECT COUNT(*) n FROM history').get().n,expected)
      assert.equal(db.prepare('SELECT accepted FROM friend_pairs').get().accepted,1)
      assert.equal(db.prepare('SELECT hand_id FROM game_snapshots').get().hand_id,first)
    })
  }
  try {
    await open(old)
    const people=[]
    for (const address of [email,'other@example.test']) {
      await request('account/code',{email:address,purpose:'register'})
      people.push(await request('account/register',{email:address,password,code:inbox.get(address),name:'测试员'}))
    }
    dbAction(db=>{
      db.prepare("INSERT INTO friend_pairs VALUES(1,2,1,'sample',1)").run()
    })
    assert.equal((await request('admin/status')).state,'setup')
    const output=execFileSync(process.execPath,[join(roots[0],'server/admin/setup-code.js')],{
      env:{...process.env,MAHJONG_DATA_DIR:folder,SMTP_ENABLED:'true'}, encoding:'utf8'})
    const code=output.match(/[a-f0-9]{32}/)[0]
    const proof=await request('admin/setup/verify',{email,password,code})
    await request('admin/setup/confirm',{},proof)
    const logged=await request('admin/login',{email,password})
    const overview=await request('admin/overview',undefined,logged)
    assert.equal(overview.version,versions[0])
    const detail=async session=>(await request('admin/players/detail?uid=2',undefined,session)).player
    await request('admin/players/ban',{uid:'2',version:(await detail(logged)).version,
      duration:'1',reason:'security',requestId:crypto.randomUUID()},logged)
    const banId=(await detail(logged)).ban.id
    const ws=new WebSocket(url.replace('http:','ws:')+'/ws',{headers:{origin:url,cookie:people[0].cookie}})
    try {
      await once(ws,'open')
      const played=new Promise((resolve,reject)=>{
        ws.on('message',raw=>{
          const msg=JSON.parse(raw)
          if(msg.type==='welcome') ws.send(JSON.stringify({type:'practice',variant:'hongzhong'}))
          if(msg.type==='state' && msg.screen==='game') resolve()
          if(msg.type==='error') reject(Error(msg.message))
        })
        setTimeout(()=>reject(Error('未收到开局状态')),5000).unref()
      })
      ws.send(JSON.stringify({type:'hello',name:'测试员'}))
      await played
    } finally {ws.close(); await once(ws,'close')}
    await close()
    first=dbAction(db=>db.prepare('SELECT hand_id FROM game_snapshots').get().hand_id)
    finishOldHand('prior')
    const {prepareRestore}=await import(pathToFileURL(join(roots[1],'server/admin/restore-copy.js')))
    const legacy=await mkdtemp(join(temp,'old-'))
    const legacyCopy=prepareRestore(folder,legacy)
    const prepared=new DatabaseSync(legacyCopy,{readOnly:true})
    try {assert.equal(!!prepared.prepare("SELECT 1 FROM sqlite_master WHERE name='admin_runtime_settings'").get(),versions[0]!=='2.0.4')}
    finally {prepared.close()}
    let expected=1,backupId,failedId,policyVersion
    const backupDir=join(folder,'backups')
    for(const version of [current,current,old,current]) {
      await open(version)
      check(expected)
      assert.equal((await request('admin/status')).state,'login')
      const session=await request('admin/login',{email,password})
      assert.equal(session.user.role,'super')
      const stats=await request('admin/overview',undefined,session)
      assert.equal(stats.version,versions[Number(version===current)])
      if (versions[1]==='2.0.6') {
        const release=await fetch(url+'/release.json')
        if (version===old) assert.equal(release.status,404)
        else {
          const {version,revision}=await release.json()
          assert.equal(version,versions[1])
          assert.ok((await (await fetch(url+'/')).text()).includes('content="'+revision+'"'))
          for (const path of ['/sw.js','/manifest.webmanifest','/vendor/three.module.js','/vendor/qrcode.js']) {
            assert.equal((await fetch(url+path)).status,200,path)
          }
        }
      }
      assert.equal(stats.startedAt,overview.startedAt)
      assert.equal(stats.totalGames,expected)
      const audit=await request('admin/audit?action=confirm',undefined,session)
      assert.equal(audit.total,1)
      const stale=await fetch(url+'/api/admin/me',{headers:{origin:url,cookie:logged.cookie}})
      assert.equal(stale.status,401)
      const games=await request('admin/games?uid=1',undefined,session)
      assert.equal(games.total,expected)
      assert.ok(games.items.every(g=>!g.anomaly))
      const {ban}=await detail(session)
      assert.equal(ban.status,'active')
      assert.equal(ban.id,banId)
      assert.equal((await request('admin/audit?action=ban',undefined,session)).total,1)
      const blocked=await fetch(url+'/api/account/login',{method:'POST',
        headers:{origin:url,'content-type':'application/json'},
        body:JSON.stringify({email:'other@example.test',password})})
      assert.ok(blocked.status>=400 && blocked.status<500)
      assert.ok(!blocked.headers.has('set-cookie'))
      if(version===current) {
        const defaults=await request('admin/settings',undefined,session)
        const audio=await request('admin/voice',undefined,session)
        assert.equal(audio.policy,'relay')
        assert.equal(audio.turnConfigured,true)
        if(!failedId) {
          assert.deepEqual([defaults.version,defaults.rounds,defaults.turnSeconds,defaults.matchEnabled,defaults.practiceEnabled,
            defaults.maintenanceMessage,defaults.maintenanceMinutes,audio.version,audio.enabled],[1,4,20,true,true,'',null,1,true])
          await request('admin/settings/save',{version:'1',rounds:'8',turnSeconds:'15',matchEnabled:'0',practiceEnabled:'0',
            maintenanceMessage:'维护模板',maintenanceMinutes:'30',requestId:crypto.randomUUID()},session)
          await request('admin/voice/toggle',{version:'1',enabled:'0',requestId:crypto.randomUUID()},session)
        } else {
          assert.deepEqual([defaults.version,defaults.rounds,defaults.turnSeconds,defaults.matchEnabled,defaults.practiceEnabled,
            defaults.maintenanceMessage,defaults.maintenanceMinutes,audio.version,audio.enabled],[2,8,15,false,false,'维护模板',30,2,false])
          for(const action of ['settings_save','voice_toggle']) {
            const log=await request('admin/audit?action='+action,undefined,session)
            assert.equal(log.total,1)
            assert.equal(log.items[0].runtime.version,2)
            assert.doesNotMatch(JSON.stringify(log),/维护模板|relay.example/)
          }
        }
        async function ready(predicate=()=>true) {
          for(let n=0;n<160;n++) {
            const state=await request('admin/database',undefined,session)
            if(!state.recovering && !state.active && predicate(state)) return state
            await wait(75)
          }
          assert.fail('数据库任务或提醒超时')
        }
        const schedule=async(enabled,version)=>(await request('admin/database/schedule',{
          enabled,time:'04:00',retentionDays:'7',version:String(version),requestId:crypto.randomUUID()
        },session)).policy
        const backup=async()=>(await request('admin/database/backup',{requestId:crypto.randomUUID()},session)).jobId
        const {policy,alert,lastBackup}=await ready()
        assert.equal(policy.time,'04:00')
        assert.equal(policy.retentionDays,7)
        if(!failedId) {
          assert.equal(policy.enabled,false)
          assert.equal(policy.nextAt,null)
          policyVersion=(await schedule('1',policy.version)).version
          // Deliberately block only this temporary instance's backup directory.
          await writeFile(backupDir,'fixture',{flag:'wx'})
          failedId=await backup()
          const failed=await ready(s=>s.alert?.delivery?.accepted===1)
          assert.equal(failed.alert.jobId,failedId)
          assert.equal(failed.alert.reason,'path')
          assert.equal((await request('admin/overview',undefined,session)).backupAlert.jobId,failedId)
          await unlink(backupDir)
        } else if(!backupId) {
          assert.equal(alert.jobId,failedId)
          assert.equal(policy.version,policyVersion)
          assert.equal(policy.enabled,true)
          backupId=await backup()
          const complete=await ready()
          assert.equal(complete.alert,null)
          assert.equal(complete.lastBackup?.id,backupId)
          assert.equal(complete.lastBackup.verified,true)
          policyVersion=(await schedule('0',policyVersion)).version
        } else {
          assert.equal(policy.version,policyVersion)
          assert.equal(policy.enabled,false)
          assert.equal(lastBackup.id,backupId)
          assert.equal(lastBackup.file,'available')
          assert.equal(alert,null)
          const messages=await request('admin/mail?days=7',undefined,session)
          assert.ok(Array.isArray(messages.coverage.gaps))
          const failures=await request('admin/database/jobs?id='+failedId,undefined,session)
          assert.equal(failures.items[0].delivery.accepted,1)
        }
        assert.deepEqual(alerts,[[email,failedId]])
      }
      await close()
      if(version===old) {finishOldHand('during-rollback');expected++;await guestRestrictions()}
    }
    await recover(folder,backupId,first)
    check(expected)
    // Separate, explicit phase-II administrative action on the disposable
    // practice fixture, before maintenance. No production instance is used.
    await open(old)
    let admin=await request('admin/login',{email,password})
    const get=path=>request('admin/'+path,undefined,admin)
    const post=(path,data)=>request('admin/'+path,{...data,requestId:crypto.randomUUID()},admin)
    const [room]=(await get('rooms')).items
    await post('rooms/dissolve',{code:room.code,instance:room.instance,version:String(room.version),reason:'requested'})
    const draft=await post('announcements/save',{id:'',version:'0',kind:'update',lobby:'1',popup:'1',
      table:'1',title:'升级演练',body:'示例公告'})
    await post('announcements/publish',{id:draft.id,version:String(draft.version),startAt:'',endAt:''})
    const status=()=>get('serviceMode')
    const change=async(action,fields={})=>post('serviceMode/'+action,{version:String((await status()).version),...fields})
    const restart=async version=>{
      await close()
      await open(version)
      admin=await request('admin/login',{email,password})
      assert.equal(admin.user.role,'super')
      assert.equal((await detail(admin)).ban.id,banId)
      assert.equal((await get('games?uid=1')).total,expected)
    }
    async function waitFor(predicate) {
      for(let i=0;i<200;i++) {
        const mode=await status()
        if(predicate(mode)) return mode
        await wait(60)
      }
      assert.fail('维护状态未按预期转换')
    }
    assert.equal((await status()).phase,'open')
    await change('prepare',{message:'本机升级演练',expectedAt:String(Date.now()+3600000)})
    await restart(current)
    const ready=await waitFor(s=>s.clear&&!s.blocker)
    assert.equal(ready.phase,'preparing')
    assert.ok(!ready.attempt)
    await change('confirm')
    const locked=await waitFor(s=>s.phase==='maintenance')
    assert.equal(locked.attempt.verified,true)
    assert.notEqual(locked.attempt.jobId,backupId)
    const file=join(folder,'backups',locked.attempt.jobId+'.sqlite')
    const before=await readFile(file)
    await restart(current)
    assert.equal((await status()).phase,'maintenance')
    assert.equal((await fetch(url+'/api/account/me')).status,503)
    await restart(old)
    assert.equal((await fetch(url+'/api/account/me')).status,503)
    assert.equal((await status()).cycle,locked.cycle)
    await restart(current)
    assert.equal((await status()).phase,'maintenance')
    assert.equal((await status()).cycle,locked.cycle)
    assert.equal((await get('announcements?status=live')).items[0].id,draft.id)
    await waitFor(s=>s.attempt?.file==='available')
    assert.deepEqual(await readFile(file),before)
    await change('reopen')
    assert.equal((await status()).phase,'open')
    assert.equal((await status()).defaults.message,'维护模板')
    assert.equal((await get('voice')).reason,'disabled')
    assert.equal((await get('settings')).version,2)
    assert.equal((await fetch(url+'/api/account/me')).status,200)
    assert.deepEqual(alerts,[[email,failedId]])
    await close()
  } finally { if(server) await close() }
}
try {
  for(const folder of ['volume/_data','majinag/data']){
    await exercise(join(temp,folder,'account'))
    console.log('✓',folder,versions.join(' → '),'原维护周期、禁用开关、游客模式、审计、回退与再升级、公告与备份检查通过')
  }
} finally {await rm(temp,{recursive:true,force:true})}
