import metadata from '../../package.json' with { type:'json' }
import { hostSampler } from './host-snapshot.js'

const categories=['gameConnection','voiceConnection','game','storage','affected']
const minute=60000
const slot=time=>Math.floor(time/minute)
function measure() {
  const {user,system}=process.cpuUsage()
  return {cpuMicros:user+system,elapsedMicros:Number(process.hrtime.bigint()/1000n),
    rssBytes:process.memoryUsage.rss(),uptimeSeconds:Math.floor(process.uptime())}
}

export function createMonitor({now=Date.now,sample=measure,read,interval=5000}={}) {
  const started=now()
  const buckets=new Array(60)
  const host=hostSampler(now,read)
  let previous,processData
  function poll() {
    const current=sample()
    const elapsed=current.elapsedMicros-previous?.elapsedMicros
    const used=current.cpuMicros-previous?.cpuMicros
    const cpuPercent=elapsed>0 && used>=0?Math.round(10000*used/elapsed)/100:null
    processData={sampledAt:now(),cpuPercent,rssBytes:current.rssBytes,uptimeSeconds:current.uptimeSeconds}
    previous=current
    return host.poll()
  }
  poll()
  const timer=interval?setInterval(poll,interval).unref():null

  function fault(name) {
    if (!categories.includes(name)) return
    const at=now(),id=slot(at),index=id%60
    if (buckets[index]?.id!==id) buckets[index]={id}
    const counter=buckets[index][name] ??= {count:0,lastAt:null}
    counter.count++
    counter.lastAt=at
  }
  const reasons=new WeakMap()
  function mark(ws,reason) {
    if (!reasons.has(ws)) reasons.set(ws,reason)
  }
  function track(ws,kind) {
    ws.monitor=monitor
    ws.once('error',error=>mark(ws,error?.code?.startsWith?.('WS_ERR_')?'normal':'transport'))
    ws.once('close',code=>{
      const reason=reasons.get(ws)
      if (reason==='storage') fault('affected')
      else if (reason && reason!=='normal' || !reason && code===1006) fault(kind+'Connection')
      reasons.delete(ws)
    })
  }
  function summary() {
    const at=now(),first=slot(at)-59
    const faults={}
    for (const name of categories) {
      const result=faults[name]={count:0,lastAt:null}
      for (const bucket of buckets) {
        if (!bucket?.[name] || bucket.id<first || bucket.id>slot(at)) continue
        result.count+=bucket[name].count
        result.lastAt=Math.max(result.lastAt,bucket[name].lastAt)
      }
    }
    return {now:at,since:Math.max(started,first*minute),version:metadata.version,
      process:{...processData},host:host.host(),faults}
  }
  const monitor={track,mark,fault,summary,poll,turn:host.turn,close:()=>clearInterval(timer)}
  return monitor
}
