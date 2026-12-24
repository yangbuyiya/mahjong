import { constants } from 'node:fs'
import { lstat,open } from 'node:fs/promises'

const source='/run/mahjong-monitor/snapshot.json'
const maxBytes=16*1024
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const metric=(value,max=Number.MAX_SAFE_INTEGER)=>Number.isFinite(value) && value>=0 && value<=max ? value : null
const integer=value=>Number.isSafeInteger(value)?metric(value):null

// Check before opening, and check the open descriptor too. Never follow a
// replaced link or wait for a pipe, even if the sample changes during open.
export async function readSnapshot(path=source) {
  const info=await lstat(path)
  if (!info.isFile() || info.nlink!==1 || info.size>maxBytes) throw Error()
  const file=await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0))
  try {
    const opened=await file.stat()
    if (!opened.isFile() || opened.nlink!==1 || opened.size>maxBytes ||
        opened.dev!==info.dev || opened.ino!==info.ino) throw Error()
    const buf=Buffer.alloc(opened.size+1)
    const {bytesRead}=await file.read(buf,0,buf.length,0)
    if (bytesRead!==opened.size) throw Error()
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,bytesRead)))
  } finally { await file.close() }
}

function hostData(host,sampledAt) {
  if (!object(host)) return {status:'error',sampledAt}
  const memoryTotal=integer(host.memoryTotal) || null
  const diskTotal=integer(host.diskTotal) || null
  const network=['unset','waiting','ok'].includes(host.network)?host.network:'error'
  return {status:'ok',sampledAt,network,cpuPercent:metric(host.cpuPercent,100),cores:integer(host.cores)||null,
    memoryTotal,memoryAvailable:memoryTotal===null?null:metric(host.memoryAvailable,memoryTotal),
    diskTotal,diskAvailable:diskTotal===null?null:metric(host.diskAvailable,diskTotal),
    load1:metric(host.load1),load5:metric(host.load5),load15:metric(host.load15),
    rxBps:network==='ok'?metric(host.rxBps):null,txBps:network==='ok'?metric(host.txBps):null,
    uptimeSeconds:metric(host.uptimeSeconds)}
}
function turnData(status,sampledAt,receivedBytes=null,sentBytes=null) {
  return {status,sampledAt,receivedBytes,sentBytes}
}
function traffic(turn,at) {
  if (turn?.status==='off') return turnData('off',null)
  if (!['ok','reset'].includes(turn?.status) ||
      integer(turn.receivedBytes)===null || integer(turn.sentBytes)===null) return turnData('error',at)
  return turnData(turn.status,at,turn.receivedBytes,turn.sentBytes)
}

export function hostSampler(now,read=readSnapshot) {
  let busy=false,sampledAt=null,status='off',host,turn
  async function poll() {
    if (busy) return
    busy=true
    let expired=false
    const timer=setTimeout(()=>{ expired=true; status='error' },2000).unref()
    try {
      const data=await read()
      const at=data.sampledAt
      if (expired || data.version!==1 || !integer(at) || at>now()+2000) throw Error()
      sampledAt=at
      host=hostData(data.host,at)
      turn=traffic(data.turn,at)
      status='ok'
    } catch (error) {
      status=error.code==='ENOENT' && !sampledAt?'off':'error'
    } finally {
      clearTimeout(timer)
      busy=false
    }
  }
  function state() {
    if (sampledAt && now()-sampledAt>30000) return 'stale'
    if (sampledAt && sampledAt>now()+2000) return 'error'
    return status
  }
  return {
    poll,
    host:()=>state()==='ok'?{...host}:{status:state(),sampledAt},
    turn:()=>state()==='ok' || turn?.status==='off'?{...turn}:turnData(state(),sampledAt),
  }
}
