import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nodemailer from 'nodemailer'
import { accountConfig } from '../server/account/mail.js'

const settings = {
  SMTP_ENABLED:'true', GAME_ORIGIN:'https://mj.example.test', SMTP_HOST:'mail.linux.do',
  SMTP_USER:'private-login', SMTP_PASSWORD:'private-secret', SMTP_TO:'other@example.test',
  SMTP_FROM:'owner@example.test', MAHJONG_DATA_DIR:'unused'
}
const target='external+alias@example.test'
const secret=/private-login|private-secret|owner@example|other@example|external\+alias|123456/

test('脱敏配置不解析地址或连接 SMTP，系统和固定模式拒绝无缓存巡检',async t=>{
  const verify=t.mock.fn(async()=>true), close=t.mock.fn(), sendMail=t.mock.fn()
  t.mock.method(nodemailer,'createTransport',()=>({verify,close,sendMail}))
  for (const [address,mode] of [['','system'],['192.0.2.1','fixed']]) {
    const {mail} = accountConfig({...settings,SMTP_CONNECT_IP:address})
    assert.deepEqual(mail.config,{host:'mail.linux.do',port:465,tls:'TLS',mode,from:'o***@example.test'})
    assert.doesNotMatch(JSON.stringify(mail.config),secret)
    await assert.rejects(mail.check('fresh'),/auto/)
    assert.equal(verify.mock.callCount(),mode==='system'?0:1)
    assert.deepEqual(await mail.check('normal'),{source:mode})
  }
  assert.equal(sendMail.mock.callCount(),0)
  assert.equal(close.mock.callCount(),2)
})

test('自动巡检与验证码并发时分别记录来源，无缓存巡检只用新解析器且不污染备用记录',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-auto-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'smtp-address.json')
  const saved=JSON.stringify({address:'1.1.1.1',verifiedAt:Date.now()})
  writeFileSync(file,saved)
  const routes=[],closed=[],fresh=[[],['8.8.8.8']]
  let created=0,lookups=0,release
  const first=new Promise(resolve=>{ release=resolve })
  const resolver=()=>{
    if (++created===1) return async()=>++lookups===1 ? [] : ['9.9.9.9']
    const answers=fresh.shift()
    return async()=>answers
  }
  const open=async ip=>{routes.push(ip);return {destroy(){closed.push(ip)}}}
  const sent=[]
  t.mock.method(nodemailer,'createTransport',opts=>{
    const socket=()=>new Promise((resolve,reject)=>opts.getSocket({},(err,res)=>err?reject(err):resolve(res.connection)))
    return {
      async verify() {
        const connection=await socket()
        if (routes[0]==='1.1.1.1' && routes.length===1) await first
        connection.destroy()
        return true
      },
      async sendMail(message) {
        const connection=await socket()
        sent.push(message)
        connection.destroy()
        return {accepted:message.envelope.to}
      }
    }
  })
  const {mail,sendCode}=accountConfig({...settings,MAHJONG_DATA_DIR:dir,SMTP_CONNECT_IP:'auto'},{open,resolver})
  assert.equal(lookups,0)
  await assert.rejects(mail.check('fresh'),{reason:'dns',source:null})
  assert.equal(routes.length,0)
  assert.deepEqual(await mail.check('fresh'),{source:'doh'})
  assert.equal(readFileSync(file,'utf8'),saved)
  assert.equal(lookups,0)
  routes.length=0
  const check=mail.check('normal')
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(routes,['1.1.1.1'])
  const result=await sendCode({email:target,code:'123456',purpose:'register'})
  release()
  assert.deepEqual(await check,{source:'fallback'})
  assert.deepEqual(result,{source:'doh'})
  assert.equal(sent.length,1)
  assert.equal(created,3)
  assert.deepEqual(closed,['8.8.8.8','9.9.9.9','1.1.1.1'])
})

test('固定测试和提醒模板只使用一个信封地址，提醒正文仅允许分类和任务信息',async t=>{
  const sent=[]
  t.mock.method(nodemailer,'createTransport',()=>({async sendMail(message){
    sent.push(message);return {accepted:message.envelope.to}
  }}))
  const {mail} = accountConfig(settings)
  for (const email of ['', ' '+target, target+'\n',target+',other@example.test','Name <'+target+'>',
    target+'\r\nCc:abc@example.test',target+';other@example.test']) {
    await assert.rejects(mail.test(email))
  }
  await mail.test(target)
  await mail.alert('receiver@example.test',{jobId:'b_1',at:Date.UTC(2026,11,21),reason:'secret/path'})
  assert.equal(sent.length,2)
  for (const [index,message] of sent.entries()) {
    const email=index ? 'receiver@example.test' : target
    assert.deepEqual(message.envelope,{from:settings.SMTP_FROM,to:[email]})
    assert.deepEqual(message.to,{address:email})
    assert.deepEqual(Object.keys(message).sort(),['envelope','from','subject','text','to'])
    assert.doesNotMatch(message.text,secret)
    assert.doesNotMatch(message.text,/http|secret|path|验证码|密码|登录/)
  }
  assert.match(sent[1].text,/2026-12-21 08:00:00\n任务编号 b_1/)
})

test('连接和提交分类受控，接受地址不匹配、提交后断线均不重发，检查和发信均释放连接',async t=>{
  let result
  const invoke=t.mock.fn(async()=>{
    if (result.code) throw Object.assign(new Error('private-login 123456 external+alias'),result)
    return result
  })
  const close=t.mock.fn()
  t.mock.method(nodemailer,'createTransport',()=>({verify:invoke,sendMail:invoke,close}))
  const {mail} = accountConfig(settings)
  for (const [code,reason] of [['ETIMEDOUT','timeout'],['EAUTH','auth'],['EDNS','dns'],['ESOCKET','connect'],
    ['ERR_TLS_CERT_ALTNAME_INVALID','tls']]) {
    result={code}
    await assert.rejects(mail.check('normal'),{reason})
  }
  for (const [value,reason] of [
    [{code:'ETIMEDOUT',command:'DATA'},'unknown'],[{code:'ECONNECTION',command:'CONN'},'unknown'],
    [{code:'ESOCKET',originalCode:'CERT_HAS_EXPIRED'},'tls'],[{code:'ETIMEDOUT',timeoutType:'CONNECT_TIMEOUT'},'timeout'],
    [{code:'EMESSAGE',command:'DATA',responseCode:550},'rejected'],[{accepted:[],rejected:[target]},'rejected'],
    [{accepted:['other@example.test']},'unknown']
  ]) {
    result=value
    await assert.rejects(mail.test(target),error=>{
      assert.doesNotMatch(error.stack+JSON.stringify(error),secret)
      return error.reason===reason
    })
  }
  assert.equal(invoke.mock.callCount(),12)
  assert.equal(close.mock.callCount(),12)
})
