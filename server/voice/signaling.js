import { isIP } from 'node:net'

export function fields(value,...names) {
  return value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===names.length && names.every(name=>Object.hasOwn(value,name))
}

const hidden = new Set(['0.0.0.0','::'])

// Check trickled candidates and a=candidate lines inside the SDP equally.
function candidateLine(line, relay) {
  if (typeof line!=='string' || Buffer.byteLength(line)>2048 || !/^[ -~]+$/.test(line)) return false
  const [foundation,component,protocol,priority,address,port,typ,kind,...extra] = line.trim().split(/ +/)
  if (!/^candidate:\S+$/.test(foundation) || !/^[12]$/.test(component) ||
      !/^(udp|tcp)$/i.test(protocol) || !/^\d+$/.test(priority) || !/^\d+$/.test(port) ||
      !address || typ!=='typ' || !['host','srflx','prflx','relay'].includes(kind) || extra.length%2) return false
  if (!relay) return true
  if (kind!=='relay' || !isIP(address)) return false
  for (let i=0; i<extra.length; i+=2) {
    if (extra[i]==='raddr' && !hidden.has(extra[i+1])) return false
    if (extra[i]==='rport' && extra[i+1]!=='0') return false
  }
  return true
}

function validCandidate(value,relay) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value))>2048) return false
  if (Object.keys(value).some(key=>!['candidate','sdpMid','sdpMLineIndex','usernameFragment'].includes(key))) return false
  if (value.sdpMLineIndex!=null && value.sdpMLineIndex!==0) return false
  for (const part of [value.sdpMid,value.usernameFragment]) {
    if (part!=null && (typeof part!=='string' || !/^[a-zA-Z0-9+/_=-]{1,256}$/.test(part))) return false
  }
  return value.candidate==='' || candidateLine(value.candidate,relay)
}

function audioDescription(sdp,relay) {
  if (typeof sdp!=='string' || !/^v=0\r?\n/.test(sdp) || /[\0]|\r(?!\n)/.test(sdp)) return false
  let media = 0
  const addresses = new Set()
  const advertised = []
  for (const line of sdp.split(/\r?\n/)) {
    if (!line) continue
    if (!/^[a-z]=/.test(line)) return false
    if (line.startsWith('m=')) {
      if (++media>1 || !line.startsWith('m=audio ')) return false
    }
    if (line.startsWith('a=candidate:')) {
      if (!candidateLine(line.slice(2),relay)) return false
      addresses.add(line.split(/ +/)[4])
    }
    if (!relay) continue
    if (/^o=/.test(line) && !/ IN IP[46] (127\.0\.0\.1|::1|::|0\.0\.0\.0)$/.test(line)) return false
    if (/^(c=|a=rtcp:\d+ )/.test(line)) advertised.push(line.split(/ +/).at(-1))
    if (/^a=remote-candidates:/.test(line)) return false
  }
  return media===1 && advertised.every(a=>hidden.has(a) || addresses.has(a))
}

// One offerer per pair. A new offer supersedes delayed messages belonging
// to a previous negotiation. Each endpoint stores at most three pair records.
export function routeSignal(sender, target, message, relay) {
  const {type,gen,sdp,candidate} = message
  if (!Number.isSafeInteger(gen) || gen<1) return
  const offerer = sender.id < target.id
  const first = offerer ? sender : target
  const second = offerer ? target : sender
  const pair = first.pairs.get(second.id)
  const out = {type,gen,from:sender.id}
  if (type==='offer') {
    const rebuild=message.rebuild===true
    if (!offerer || gen <= (pair?.gen ?? 0) ||
        !fields(message,'type','to','gen','sdp',...(rebuild?['rebuild']:[])) || !audioDescription(sdp,relay)) return
    first.pairs.set(second.id,{gen,answered:false})
    return {...out,sdp,...(rebuild && {rebuild:true})}
  }
  if (!pair || gen!==pair.gen) return
  if (type==='answer') {
    if (offerer || pair.answered || !fields(message,'type','to','gen','sdp') || !audioDescription(sdp,relay)) return
    pair.answered=true
    return {...out,sdp}
  }
  if (type==='ice') {
    if ((!offerer && !pair.answered) || !fields(message,'type','to','gen','candidate') || !validCandidate(candidate,relay)) return
    return {...out,candidate}
  }
  if (type==='restart' && !offerer && fields(message,'type','to','gen')) return out
}
