import assert from 'node:assert/strict'
import { test } from 'node:test'
import https from 'node:https'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import nodemailer from 'nodemailer'
import { accountConfig } from '../server/account/mail.js'

// Reserved test domains, dummy SMTP settings and a transport double. No real delivery.
const env = {
  NODE_ENV:'production', GAME_ORIGIN:'https://mj.example.test:8443', MAHJONG_DATA_DIR:'test-data',
  SMTP_ENABLED:'true', SMTP_HOST:'smtp.example.test', SMTP_PORT:'465', SMTP_SSL:'true',
  SMTP_USER:'sender@example.test', SMTP_FROM:'sender@example.test', SMTP_PASSWORD:'test-only',
  SMTP_TO:'never@example.test'
}
const input = {email:'guest+1@example.test', code:'007825', purpose:'register'}
const linuxMail = {...env, SMTP_HOST:'mail.linux.do', SMTP_CONNECT_IP:'192.0.2.35'}

function capture(t, send = async message => ({accepted:message.envelope.to})) {
  const sent = []
  let transport
  t.mock.method(nodemailer,'createTransport', options => {
    transport = options
    return {sendMail:message => {sent.push(message);return send(message)}}
  })
  return {sent, options:()=>transport}
}

test('未启用 SMTP 保留游客模式，不创建邮件连接', t => {
  const {options} = capture(t)
  for (const config of [{},{...env, SMTP_ENABLED:undefined},{...env, SMTP_ENABLED:'false'}]) {
    assert.equal(accountConfig(config),undefined)
  }
  assert.equal(options(),undefined)
})

test('注册和重置使用独立文案，保留验证码前导零，只投递到玩家本人', async t => {
  const {sent,options} = capture(t)
  const {origin,dbPath,sendCode} = accountConfig(env)
  assert.equal(origin,env.GAME_ORIGIN)
  assert.equal(dbPath,resolve(env.MAHJONG_DATA_DIR,'mahjong.sqlite'))
  assert.equal(options().secure,true)
  assert.equal(options().port,465)
  assert.equal(options().tls.rejectUnauthorized,true)
  assert.deepEqual(options().auth,{user:env.SMTP_USER,pass:env.SMTP_PASSWORD})
  await sendCode(input)
  await sendCode({...input,purpose:'reset'})
  assert.equal(sent.length,2)
  for (const [i,message] of sent.entries()) {
    assert.equal(message.to.address,input.email)
    assert.deepEqual(message.envelope,{from:env.SMTP_FROM,to:[input.email]})
    assert.match(message.subject,i ? /重置密码/ : /注册账号/)
    assert.doesNotMatch(message.subject,/007825/)
    assert.match(message.text,/007825/)
    assert.match(message.text,/10 分钟/)
    assert.doesNotMatch(JSON.stringify(message),/never@example|test-only/)
  }
})

test('允许本地开发地址，非直连 TLS 必须升级 STARTTLS', t => {
  const {options} = capture(t)
  for (const host of ['localhost','127.0.0.1','[::1]']) {
    const root = 'http://'+host+':3000'
    const config = accountConfig({...env,NODE_ENV:'development',GAME_ORIGIN:root+'/',SMTP_SSL:'false',SMTP_PORT:'587'})
    assert.equal(config.origin,root)
  }
  assert.equal(options().secure,false)
  assert.equal(options().requireTLS,true)
  assert.equal(options().port,587)
  assert.equal(options().tls.rejectUnauthorized,true)
})

test('直连地址只改变发信目的地址，证书仍须匹配 mail.linux.do', async t => {
  const {sent,options} = capture(t)
  for (const address of [linuxMail.SMTP_CONNECT_IP,'2001:db8::10']) {
    const {sendCode} = accountConfig({...linuxMail,SMTP_CONNECT_IP:address})
    const connection = options()
    assert.equal(connection.host,address)
    assert.equal(connection.port,465)
    assert.equal(connection.secure,true)
    assert.equal(connection.tls.rejectUnauthorized,true)
    assert.equal(connection.tls.minVersion,'TLSv1.2')
    assert.equal(connection.tls.servername,undefined)
    const verify = connection.tls.checkServerIdentity
    assert.equal(verify(address,{subjectaltname:'DNS:mail.linux.do'}),undefined)
    for (const subjectaltname of ['DNS:webmail.linux.do','IP Address:'+address]) {
      assert.equal(verify(address,{subjectaltname}).code,'ERR_TLS_CERT_ALTNAME_INVALID')
    }
    await sendCode(input)
    await sendCode({...input,purpose:'reset'})
  }
  assert.equal(sent.length,4)
  for (const host of [linuxMail.SMTP_HOST,env.SMTP_HOST]) {
    accountConfig({...env,SMTP_HOST:host,SMTP_CONNECT_IP:''})
    assert.equal(options().host,host)
    assert.equal(options().tls.checkServerIdentity,undefined)
  }
})

test('直连地址拒绝非 IP、其他发信主机、非 465 或未启用隐式 TLS 的配置', t => {
  const {options} = capture(t)
  const invalid = ['example.org','192.0.2.1:465','192.0.2.1\n','bad value','fd00::1%eth0','[::1]']
  for (const bad of [...invalid.map(SMTP_CONNECT_IP => ({SMTP_CONNECT_IP})),
    {SMTP_HOST:'webmail.linux.do'}, {SMTP_HOST:env.SMTP_HOST}, {SMTP_PORT:'587'}, {SMTP_SSL:'false'}]) {
    assert.throws(()=>accountConfig({...linuxMail,...bad}),{message:'请检查账号配置 SMTP_CONNECT_IP'})
  }
  assert.equal(options(),undefined)
})

test('auto 仅限 Linux DO 465，不在初始化时解析，投递失败和认证失败均不重试', async t=>{
  const dns = t.mock.method(https,'get', ()=>{throw Error('offline')})
  const send = t.mock.fn(async ()=>{throw Object.assign(Error('unknown after DATA'),{code:'ETIMEDOUT'})})
  const verify = t.mock.fn(async ()=>{throw Object.assign(Error('denied'),{code:'EAUTH'})})
  let transport
  t.mock.method(nodemailer,'createTransport',opts=>{
    transport=opts
    return {sendMail:send, verify}
  })
  const dir=mkdtempSync(resolve(tmpdir(),'mahjong-auto-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const auto = {...linuxMail,SMTP_CONNECT_IP:'auto',MAHJONG_DATA_DIR:dir}
  for(const invalid of [{SMTP_PORT:'587'},{SMTP_SSL:'false'},{SMTP_HOST:env.SMTP_HOST}]) {
    assert.throws(()=>accountConfig({...auto,...invalid}),{message:'请检查账号配置 SMTP_CONNECT_IP'})
  }
  const config=accountConfig(auto)
  assert.equal(transport.host,'mail.linux.do')
  assert.equal(transport.secure,true)
  assert.equal(typeof transport.getSocket,'function')
  assert.equal(dns.mock.callCount(),0)
  await assert.rejects(config.sendCode(input),{message:'验证码邮件发送失败'})
  await assert.rejects(config.verifyMail(),/认证失败/)
  assert.equal(send.mock.callCount(),1)
  assert.equal(verify.mock.callCount(),1)
  assert.equal(dns.mock.callCount(),0)
  const result=await new Promise(resolve=>transport.getSocket({},e=>resolve(e)))
  assert.equal(result.code,'EDNS')
})

test('手动巡检认证通过后才保存公网备用地址，不会把账号或密码写入文件',async t=>{
  const dir=mkdtempSync(resolve(tmpdir(),'mahjong-check-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const verify=t.mock.fn(async()=>false)
  t.mock.method(nodemailer,'createTransport',()=>({verify}))
  const config=accountConfig({...linuxMail,SMTP_CONNECT_IP:'1.1.1.1',MAHJONG_DATA_DIR:dir})
  const read=()=>JSON.parse(readFileSync(resolve(dir,'smtp-address.json'),'utf8'))
  await assert.rejects(config.verifyMail())
  assert.throws(read,{code:'ENOENT'})
  verify.mock.mockImplementation(async()=>true)
  await config.verifyMail()
  assert.deepEqual(read(),{address:'1.1.1.1',verifiedAt:read().verifiedAt})
})

test('无效的站点和发信配置拒绝启用，错误仅显示配置名', t => {
  const {options} = capture(t)
  for (const [field,bad] of Object.entries({
    GAME_ORIGIN:['http://mj.example.test','http://127.0.0.1:3000','https://a.test/path','https://a.test?x',
      'https://secret@a.test','https://a.test#x','invalid'],
    SMTP_PORT:['1.5','0','65536','465tail'], SMTP_HOST:['https://smtp.example.test'],
    SMTP_SSL:['disabled'], SMTP_FROM:['secret@example.test,second@example.test','user@example.test\r\nBcc:'],
    SMTP_PASSWORD:['','secret\n'],MAHJONG_DATA_DIR:['']
  })) {
    for (const value of bad) assert.throws(()=>accountConfig({...env,[field]:value}),
      {message:'请检查账号配置 '+field})
  }
  assert.throws(()=>accountConfig({...env,NODE_ENV:'development',GAME_ORIGIN:'http://localhost.example.test'}))
  assert.equal(options(),undefined)
})

test('发信器拒绝多收件人、过长邮箱、换行注入、错误用途与错误验证码格式', async t => {
  const {sent} = capture(t)
  const {sendCode} = accountConfig(env)
  for (const email of ['bad','a@b.test,b@c.test','a@b.test;other@x.test','a@b.test\r\nCc:target@x.test',
    'name<a@example.test>','a'.repeat(65)+'@example.test','a@'+'long.'.repeat(51)+'test']) {
    await assert.rejects(sendCode({...input,email}),{message:'验证码邮件参数无效'})
  }
  for (const fields of [{code:'1234'},{code:123456},{code:'123456\n'},{purpose:'other'}])
    await assert.rejects(sendCode({...input,...fields}))
  assert.equal(sent.length,0)
})

test('SMTP 错误和拒收不向外泄漏邮箱、验证码及凭据', async t => {
  capture(t,async message => {
    if (message.subject.includes('注册')) throw new Error(input.email+input.code+env.SMTP_PASSWORD)
    return {accepted:[], rejected:[input.email]}
  })
  const {sendCode} = accountConfig(env)
  for (const purpose of ['register','reset']) {
    await assert.rejects(sendCode({...input,purpose}), {message:'验证码邮件发送失败'})
  }
})

test('SMTP 巡检仅显式验证连接与认证，不发邮件、不返回服务器原始响应', async t => {
  const verify = t.mock.fn(async () => true)
  const sendMail = t.mock.fn()
  t.mock.method(nodemailer,'createTransport',() => ({verify,sendMail}))
  const {verifyMail} = accountConfig(env)
  assert.equal(verify.mock.callCount(),0)
  await verifyMail()
  assert.equal(verify.mock.callCount(),1)
  for (const [code,hint] of [['ETIMEDOUT','超时'],['EDNS','解析'],['EAUTH','认证'],['ETLS','加密'],['ESOCKET','检查失败']]) {
    verify.mock.mockImplementation(async () => {
      throw Object.assign(new Error(env.SMTP_USER+env.SMTP_PASSWORD+input.code),{code})
    })
    await assert.rejects(verifyMail(),error => {
      assert.match(error.message,new RegExp(hint))
      assert.doesNotMatch(error.stack,/example\.test|test-only|007825/)
      return true
    })
  }
  assert.equal(sendMail.mock.callCount(),0)
})

test('巡检命令在游客模式和未填配置下给出安全错误并退出', () => {
  for (const [SMTP_ENABLED,hint] of [['false','游客模式'],['true','SMTP_FROM']]) {
    const result = spawnSync(process.execPath,['server/account/check-mail.js'],{
      env:{...env,SMTP_FROM:'',SMTP_ENABLED}, encoding:'utf8'
    })
    assert.equal(result.status,1)
    assert.match(result.stderr,new RegExp(hint))
    assert.doesNotMatch(result.stderr,/example\.test|test-only|007825/)
  }
})

test('--fresh 要求开启 auto，忽略已验证地址且不会覆盖，失败后原记录仍可用', t=>{
  const dir=mkdtempSync(resolve(tmpdir(),'mahjong-fresh-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=resolve(dir,'smtp-address.json')
  const saved=JSON.stringify({address:'1.1.1.1',verifiedAt:Date.now()})
  writeFileSync(file,saved)
  // Isolate the CLI from real network access, including a mistaken fallback.
  const isolate=`import https from 'node:https'
    import tls from 'node:tls'
    import {syncBuiltinESMExports} from 'node:module'
    https.get=()=>{throw Error('offline')}
    tls.connect=()=>{throw Error('unexpected connection')}
    syncBuiltinESMExports()`
  const check=(address,flag='--fresh')=>spawnSync(process.execPath,[
    '--import','data:text/javascript,'+encodeURIComponent(isolate),
    'server/account/check-mail.js',flag
  ],{env:{...linuxMail,MAHJONG_DATA_DIR:dir,SMTP_CONNECT_IP:address},encoding:'utf8'})
  for (const address of ['',linuxMail.SMTP_CONNECT_IP]) {
    const result=check(address)
    assert.equal(result.status,1)
    assert.match(result.stderr,/需要 SMTP_CONNECT_IP=auto/)
  }
  assert.match(check('auto','--frseh').stderr,/用法/)
  const result=check('auto')
  assert.equal(result.status,1)
  assert.match(result.stderr,/自动解析失败.*忽略备用地址/)
  assert.doesNotMatch(result.stdout+result.stderr,/1\.1\.1\.1|example\.test|test-only/)
  assert.equal(readFileSync(file,'utf8'),saved)
})
