import { lengths, seconds } from '../series.js'
import { fail } from './errors.js'
import { validMessage } from './service-mode-store.js'
import { transaction } from './store.js'

const defaults={
  settings:{rounds:4,turnSeconds:20,matchEnabled:true,practiceEnabled:true,maintenanceMessage:'',maintenanceMinutes:null},
  voice:{enabled:true},
}
const tables=['admin_runtime_schema','admin_runtime_settings','admin_runtime_audit']
const scopes=Object.keys(defaults)
const boolean=value=>typeof value==='boolean'

function valid(scope,data) {
  if (!data || typeof data!=='object' || Object.keys(data).length!==Object.keys(defaults[scope]).length) return false
  if (scope==='voice') return boolean(data.enabled)
  const {rounds,turnSeconds,matchEnabled,practiceEnabled,maintenanceMessage,maintenanceMinutes}=data
  return lengths.includes(rounds) && seconds.includes(turnSeconds) &&
    boolean(matchEnabled) && boolean(practiceEnabled) &&
    (maintenanceMessage==='' || validMessage(maintenanceMessage) && maintenanceMessage===maintenanceMessage.trim()) &&
    (maintenanceMinutes===null || Number.isInteger(maintenanceMinutes) && maintenanceMinutes>=1 && maintenanceMinutes<=1440)
}

function existing(db) {
  const has=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
  const count=tables.filter(name=>has.get(name)).length
  if (!count) {
    if (has.get('admin_audit') && db.prepare("SELECT 1 FROM admin_audit WHERE action IN ('settings_save','voice_toggle') AND result='success' LIMIT 1").get()) fail('unavailable')
    return false
  }
  if (count!==tables.length || db.prepare('SELECT version FROM admin_runtime_schema WHERE id=1').get()?.version!==1) fail('unavailable')
  db.prepare('SELECT audit_id,revision,field,prior,value FROM admin_runtime_audit LIMIT 0').all()
  return true
}

function install(db) {
  if (existing(db)) return
  db.exec(`
    CREATE TABLE admin_runtime_schema(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL) STRICT;
    CREATE TABLE admin_runtime_settings(
      scope TEXT PRIMARY KEY CHECK(scope IN ('settings','voice')), revision INTEGER NOT NULL, data TEXT NOT NULL
    ) STRICT;
    CREATE TABLE admin_runtime_audit(
      audit_id INTEGER NOT NULL REFERENCES admin_audit(id), revision INTEGER NOT NULL,
      field TEXT NOT NULL, prior INTEGER, value INTEGER, PRIMARY KEY(audit_id,field)
    ) STRICT;
    INSERT INTO admin_runtime_schema VALUES(1,1);
  `)
  const add=db.prepare('INSERT INTO admin_runtime_settings VALUES(?,1,?)')
  for (const scope of scopes) add.run(scope,JSON.stringify(defaults[scope]))
}

function read(db,scope) {
  if (!db) return Object.freeze({...defaults[scope],version:1,available:true})
  const row=db.prepare('SELECT revision,data FROM admin_runtime_settings WHERE scope=?').get(scope)
  if (!Number.isSafeInteger(row?.revision) || row.revision<1 || row.data.length>4096) fail('unavailable')
  const data=JSON.parse(row.data)
  if (!valid(scope,data)) fail('unavailable')
  return Object.freeze({...data,version:row.revision,available:true})
}

// Read only. A pre-v2.0.5 recovery input is valid without any runtime tables.
export function verifyRuntime(db) {
  if (existing(db)) for (const scope of scopes) read(db,scope)
}

export function createRuntimeSettings(db) {
  let installed=!db
  if (db) {
    try { transaction(db,()=>install(db)); installed=true }
    catch { console.error('运营设置迁移不完整，请核对数据库与备份') }
  }
  const state={}
  for (const scope of scopes) {
    try {
      if (!installed) fail('unavailable')
      state[scope]=read(db,scope)
    } catch {
      console.error(scope==='voice'?'语音开关无法核实，已暂停语音':'系统设置无法核实，已暂停新房、匹配和练习')
      const disabled=scope==='voice'?{enabled:false}:{...defaults.settings,matchEnabled:false,practiceEnabled:false}
      state[scope]=Object.freeze({...disabled,version:0,available:false})
    }
  }

  // Called only inside operationContext.mutate. Publish after COMMIT, before
  // any notification, so even a failed delivery cannot reopen an entrance.
  function write(scope,version,data,notify) {
    const previous=state[scope]
    if (!db || !previous.available || !existing(db)) fail('unavailable')
    if (!valid(scope,data) || !/^[1-9]\d{0,14}$/.test(version)) fail('invalid')
    const current=read(db,scope)
    const keys=Object.keys(defaults[scope])
    if (version!==String(previous.version) || current.version!==previous.version ||
        keys.some(k=>current[k]!==previous[k])) fail('runtime_conflict')
    const fields=keys.filter(k=>previous[k]!==data[k])
    if (!fields.length) fail('invalid')
    const revision=previous.version+1
    const next=Object.freeze({...data,version:revision,available:true})
    db.prepare('UPDATE admin_runtime_settings SET revision=?,data=? WHERE scope=?')
      .run(revision,JSON.stringify(data),scope)
    return {
      result:{version:revision},
      record(id) {
        const insert=db.prepare('INSERT INTO admin_runtime_audit(audit_id,revision,field,prior,value) VALUES(?,?,?,?,?)')
        for (const k of fields) {
          const redact=k==='maintenanceMessage'
          insert.run(id,revision,k,redact?null:Number(previous[k]),redact?null:Number(next[k]))
        }
      },
      after() {
        state[scope]=next
        notify(scope,previous)
      },
    }
  }
  return {read:()=>state.settings,voice:()=>state.voice,write}
}

export function runtimeHistory(db,items) {
  const rows=items.filter(item=>['settings_save','voice_toggle'].includes(item.action) && item.result==='success')
  if (!rows.length) return
  const query=db.prepare('SELECT revision,field,prior,value FROM admin_runtime_audit WHERE audit_id=?')
  for (const item of rows) {
    const scope=item.action==='voice_toggle'?'voice':'settings'
    for (const {revision,field,prior,value} of query.all(item.id)) {
      if (!Object.hasOwn(defaults[scope],field)) continue
      const record=item.runtime ??= {version:revision,fields:[],differences:{}}
      record.fields.push(field)
      if (field!=='maintenanceMessage') record.differences[field]=[prior,value]
    }
  }
}
