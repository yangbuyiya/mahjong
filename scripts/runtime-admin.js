// Local integration checks only. Use a fresh database and an in-process mail
// capture to exercise the same operator actions as the actual console.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { issueCode } from '../server/admin/setup-code.js'

export async function runtimeAdmin(origin,dbPath,mailCode) {
  assert.equal(new URL(origin).hostname,'127.0.0.1')
  const headers={origin,'content-type':'application/json','x-admin-request':'1'}
  async function call(path,body) {
    const response=await fetch(origin+'/api/'+path,{headers,
      method:body?'POST':'GET',body:JSON.stringify(body)})
    const data=await response.json()
    assert.equal(response.status,200,path+' '+(data.error??''))
    if (path==='admin/login' || path==='admin/setup/verify') {
      headers.cookie=response.headers.get('set-cookie').split(';')[0]
      headers['x-csrf-token']=data.csrf
    }
    return data
  }
  const user={email:'operator@example.test',password:'temporary-runtime-user'}
  await call('account/code',{email:user.email,purpose:'register'})
  await call('account/register',{...user,code:mailCode(user.email),name:'演练管理员'})
  const db=new DatabaseSync(dbPath)
  let code
  try { code=issueCode(db) } finally {db.close()}
  await call('admin/setup/verify',{...user,code})
  await call('admin/setup/confirm',{})
  delete headers.cookie
  delete headers['x-csrf-token']
  await call('admin/login',user)
  const read=path=>call('admin/'+path)
  const write=(path,version,body)=>call('admin/'+path,{version:String(version),requestId:crypto.randomUUID(),...body})
  return {
    read,
    async toggle(enabled) {
      return write('voice/toggle',(await read('voice')).version,{enabled:enabled?'1':'0'})
    },
    async save(values) {
      const setting=await read('settings')
      const payload={}
      for (const key of ['matchEnabled','practiceEnabled','rounds','turnSeconds','maintenanceMessage','maintenanceMinutes']) {
        const value=Object.hasOwn(values,key)?values[key]:setting[key]
        payload[key]=typeof value==='boolean'?String(Number(value)):String(value??'')
      }
      return write('settings/save',setting.version,payload)
    },
    async mode(action,values={}) {
      return write('serviceMode/'+action,(await read('serviceMode')).version,values)
    },
  }
}
