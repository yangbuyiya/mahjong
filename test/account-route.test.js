import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createMailResolver } from '../server/account/mail-dns.js'
import { addressHistory, autoSocket, connectMail } from '../server/account/mail-route.js'

const ips = ['8.8.8.8','1.1.1.1','9.9.9.9']
function storage(t) {
  const directory = mkdtempSync(join(tmpdir(),'mahjong-mail-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  return directory
}
const offline = async () => { throw Object.assign(new Error(),{code:'EDNS'}) }
const connectWith = (history,options) => promisify(autoSocket(history,options))({})

test('仅切换握手失败的地址，全部失败后刷新一次并去重', async t=>{
  const attempted=[], refresh=[], history=addressHistory(storage(t))
  const chosen = await connectWith(history,{
    lookup:async force=>{refresh.push(force);return force ? ips : ips.slice(0,2)},
    open:async (ip,timeout)=>{
      attempted.push(ip)
      assert.ok(timeout>0 && timeout<10000)
      if (ip!==ips[2]) throw Object.assign(new Error(),{code:'ETIMEDOUT'})
      return {ip}
    },
  })
  assert.deepEqual(chosen,{connection:{ip:ips[2]},secured:true})
  assert.deepEqual(refresh,[false,true])
  assert.deepEqual(attempted,ips)
  assert.equal(history.last(),ips[2])
})

test('优先复用仍在解析结果中的成功地址，过期换址，断网明确标识备用来源',async t=>{
  const history=addressHistory(storage(t)), attempts=[], sources=[]
  let records=ips.slice(0,2)
  const getSocket=promisify(autoSocket(history,{
    lookup:async()=>records ?? offline(),
    open:async ip=>{
      attempts.push(ip)
      if (ip===ips[0]) throw new Error()
      return ip
    },
    selected:value=>sources.push(value)
  }))
  await getSocket({})
  await getSocket({})
  records=[ips[2]]
  await getSocket({})
  records=null
  await getSocket({})
  assert.deepEqual(sources,['doh','doh','doh','fallback'])
  assert.deepEqual(attempts,[ips[0],ips[1],ips[1],ips[2],ips[2]])
})

test('解析离线时跨进程继承备用地址，七天失效，坏缓存或私有地址不可用', async t=>{
  let clock=Date.now()
  const dir=storage(t), read=()=>addressHistory(dir,()=>clock)
  const open=async ip=>ip
  const history=read()
  history.remember('127.0.0.1')
  assert.deepEqual(readdirSync(dir),[])
  const other=read()
  history.remember(ips[1])
  assert.equal(other.last(),ips[1])
  const file=join(dir,'smtp-address.json')
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),{verifiedAt:clock,address:ips[1]})
  assert.equal((await connectWith(read(),{lookup:offline,open})).connection,ips[1])
  clock+=7*24*3600000
  await assert.rejects(connectWith(read(),{lookup:offline,open}),{code:'EDNS'})
  for(const text of ['not json',JSON.stringify({address:'::1',verifiedAt:clock}),
    JSON.stringify({address:ips[0],verifiedAt:clock+1})]){
    writeFileSync(file,text)
    assert.equal(read().last(),undefined)
  }
  const volatile=addressHistory(file)
  volatile.remember(ips[0])
  assert.equal(volatile.last(),ips[0])
})

test('超出建连总时限不再发起连接，证书失败不会保存地址', async t=>{
  const history=addressHistory(storage(t))
  let attempts=0
  let now=0
  const failure = Object.assign(new Error(),{code:'ETLS'})
  const open = async ()=>{attempts++;throw failure}
  await assert.rejects(connectWith(history,{lookup:async()=>ips,open}),{code:'ETLS'})
  assert.equal(history.last(),undefined)
  assert.equal(attempts,3)
  await assert.rejects(connectWith(history,{now:()=>now,lookup:async()=>{now=9000;return ips},open}),{code:'ETIMEDOUT'})
  assert.equal(attempts,3)
})

test('TLS 仅交付获授权的 socket，按原域名校验，超时或失败均销毁连接',async()=>{
  for (const outcome of ['success','unauthorized','timeout','closed','badcert']) {
    const socket=new EventEmitter()
    socket.destroy=()=>{socket.destroyed=true}
    socket.authorized=outcome==='success'
    const pending=connectMail(ips[0],25,undefined,opts=>{
      assert.equal(opts.host,ips[0])
      assert.equal(opts.port,465)
      assert.equal(opts.rejectUnauthorized,true)
      assert.equal(opts.minVersion,'TLSv1.2')
      assert.equal(opts.servername,undefined)
      assert.ok(opts.checkServerIdentity(ips[0],{subjectaltname:'DNS:other.example'}))
      assert.equal(opts.checkServerIdentity(ips[0],{subjectaltname:'DNS:mail.linux.do'}),undefined)
      return socket
    })
    if (outcome==='closed') socket.emit('close')
    else if (outcome==='badcert') socket.emit('error',{code:'ERR_TLS_CERT_ALTNAME_INVALID'})
    else if (outcome!=='timeout') socket.emit('secureConnect')
    if (outcome==='success') {
      assert.equal(await pending,socket)
      assert.ok(!socket.destroyed)
    } else {
      await assert.rejects(pending,{code:outcome==='timeout'?'ETIMEDOUT':outcome==='closed'?'ESOCKET':'ETLS'})
      socket.emit('secureConnect')
      assert.ok(socket.destroyed)
    }
  }
})

test('空缓存下只有国内解析可达，慢地址不会阻塞可用连接，未选中的握手及时释放',async t=>{
  const history=addressHistory(storage(t)), sockets=[]
  const lookup=createMailResolver({fetchImpl:async url=>{
    const provider=new URL(url).hostname
    if (!['doh.pub','dns.alidns.com'].includes(provider)) throw Error('offline')
    const q={name:'mail.linux.do.',type:1}
    const ali=provider==='dns.alidns.com'
    return Response.json({Status:0,Question:ali?q:[q],Answer:[{...q,data:ips[Number(ali)],TTL:60}]})
  }})
  const open=(ip,timeout,signal)=>connectMail(ip,timeout,signal,()=>{
    const socket=new EventEmitter()
    socket.destroy=()=>{socket.destroyed=true}
    socket.authorized=true
    sockets.push(socket)
    if(ip===ips[1]) queueMicrotask(()=>socket.emit('secureConnect'))
    return socket
  })
  const {connection}=await connectWith(history,{lookup,open})
  assert.equal(sockets.length,2)
  assert.equal(connection,sockets[1])
  assert.equal(sockets[0].destroyed,true)
  assert.equal(sockets[0].listenerCount('secureConnect'),0)
  assert.ok(!connection.destroyed)
  assert.equal(history.last(),ips[1])
})

test('同一轮两条 TLS 连接同时成功，只保留并记录一条', async t=>{
  const history=addressHistory(storage(t)), sockets=[]
  const open=async ip=>{
    const socket={ip,destroy(){this.closed=true}}
    sockets.push(socket)
    return socket
  }
  const {connection}=await connectWith(history,{lookup:async()=>ips,open})
  assert.equal(sockets.length,2)
  assert.deepEqual(sockets.filter(s=>!s.closed),[connection])
  assert.equal(history.last(),connection.ip)
})

test('公共解析返回多个不可达地址时为备用地址保留完整握手时间，并标识来源',async t=>{
  const history=addressHistory(storage(t)), selected=[], attempts=[]
  history.remember(ips[2])
  let clock=0
  const lookup=async()=>{clock+=2200;return [ips[0],ips[1],'8.8.4.4','1.0.0.1']}
  const open=async (ip,timeout)=>{
    attempts.push([ip,timeout])
    if(ip===ips[2]) return ip
    if(ip===ips[1]) clock+=timeout
    throw Object.assign(Error(),{code:'ETIMEDOUT'})
  }
  const {connection}=await connectWith(history,{now:()=>clock,lookup,open,selected:s=>selected.push(s)})
  assert.equal(connection,ips[2])
  assert.deepEqual(attempts[2],[ips[2],3000])
  assert.deepEqual(selected,['fallback'])
})

test('大量无效 IPv4 不耗尽 IPv6 的机会，快速失败也限制每次尝试的地址总数',async()=>{
  const v6='2606:4700:4700::1111'
  const many=Array.from({length:14},(_,i)=>'1.1.1.'+(i+1))
  const calls=[]
  const open=async ip=>{
    calls.push(ip)
    if(ip===v6) return ip
    throw Object.assign(Error(),{code:'ESOCKET'})
  }
  const lookup=async()=>[...many,v6]
  assert.equal((await connectWith(undefined,{lookup,open})).connection,v6)
  assert.ok(calls.length<=4)
  calls.length=0
  await assert.rejects(connectWith(undefined,{lookup:async()=>many,open}),{code:'ESOCKET'})
  assert.equal(calls.length,8)
})
