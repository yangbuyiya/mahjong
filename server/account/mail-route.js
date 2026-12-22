import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, checkServerIdentity } from 'node:tls'
import { createMailResolver, isPublicAddress, MAIL_HOST } from './mail-dns.js'

const hour = 3600000
const maxAge = 7 * 24 * hour
const maxAttempts = 8
const handshakeTimeout = 3000
const failure = code => Object.assign(new Error('SMTP 连接失败'),{code})

// Direct connections omit SNI. Authenticate the original hostname as well as the CA chain.
export const directTls = {
  minVersion:'TLSv1.2', rejectUnauthorized:true,
  checkServerIdentity:(_, cert) => checkServerIdentity(MAIL_HOST,cert),
}

// Only a previously verified public address may outlive the DNS cache. The
// operator's separate check-mail process can also prime a running container.
export function addressHistory(directory, now = Date.now) {
  const file = join(directory,'smtp-address.json')
  let current
  function usable(entry) {
    const age = now() - entry?.verifiedAt
    return Number.isSafeInteger(entry?.verifiedAt) && age >= 0 && age < maxAge &&
      isPublicAddress(entry.address)
  }
  function last() {
    try {
      const stat = lstatSync(file)
      if (stat.isFile() && stat.size <= 512) {
        const saved = JSON.parse(readFileSync(file,'utf8'))
        if (usable(saved) && (!usable(current) || saved.verifiedAt > current.verifiedAt)) current = saved
      }
    } catch { /* A missing or corrupt cache is a cache miss. */ }
    return usable(current) ? current.address : undefined
  }
  function remember(address) {
    if (!isPublicAddress(address)) return
    if (current?.address === address && usable(current) && now() - current.verifiedAt < hour) return
    current = {address,verifiedAt:now()}
    const temp = file + '.' + randomUUID()
    try {
      mkdirSync(directory,{recursive:true,mode:0o700})
      writeFileSync(temp,JSON.stringify(current),{flag:'wx',mode:0o600})
      renameSync(temp,file)
    } catch {
      try { unlinkSync(temp) } catch { /* Keep using the in-memory entry. */ }
    }
  }
  return {last, remember}
}

export function connectMail(address, timeout, signal, dial = connect) {
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted()
    const socket = dial({host:address,port:465,...directTls})
    const timer = setTimeout(() => fail('ETIMEDOUT'),timeout)
    function cleanup() {
      clearTimeout(timer)
      socket.off('close',closed)
      socket.off('secureConnect',secured)
      socket.off('error',error)
      signal?.removeEventListener('abort',cancel)
    }
    function fail(code) {
      cleanup()
      socket.destroy()
      reject(failure(code))
    }
    function error(err) {
      fail(err.code === 'ETIMEDOUT' ? err.code : /CERT|TLS|SSL|ISSUER/.test(err.code) ? 'ETLS' : 'ESOCKET')
    }
    function closed() { fail('ESOCKET') }
    function cancel() { fail('ECANCELED') }
    function secured() {
      if (!socket.authorized) return fail('ETLS')
      cleanup()
      resolve(socket)
    }
    socket.once('error',error)
    socket.once('close',closed)
    socket.once('secureConnect',secured)
    signal?.addEventListener('abort',cancel,{once:true})
  })
}

// Race TLS handshakes only. A second socket can already have finished in the
// same turn, so dispose of it even if it missed the abort event.
async function firstVerified(batch,open,timeout) {
  const controller = new AbortController()
  try {
    return await Promise.any(batch.map(async ip=>{
      const connection = await open(ip,timeout,controller.signal)
      if (controller.signal.aborted) {
        connection.destroy()
        throw failure('ECANCELED')
      }
      controller.abort()
      return {ip,connection}
    }))
  } catch (err) {
    throw err.errors.find(error=>error?.code==='ETLS') ?? err.errors[0]
  }
}

function* handshakeBatches(addresses,last,tried) {
  const candidates = [...new Set(addresses)].filter(ip=>!tried.has(ip) && isPublicAddress(ip))
  const preferred = candidates.indexOf(last)
  // Avoid a second handshake on the common path. Otherwise try a pair of
  // fresh answers first, then reserve a slot for a verified fallback.
  if (preferred >= 0) yield candidates.splice(preferred,1)
  else {
    if (candidates.length) yield candidates.splice(0,2)
    if (last && !tried.has(last) && isPublicAddress(last)) candidates.unshift(last)
  }
  // A long list of IPv4 records must not consume the entire time budget.
  const v6 = candidates.findIndex(ip=>ip.includes(':'))
  if (v6>1) candidates.splice(1,0,...candidates.splice(v6,1))
  while (candidates.length) yield candidates.splice(0,2)
}

// Retry only here, before Nodemailer sees a socket. Authentication, SMTP
// commands and delivery are performed exactly once by the transport.
export function autoSocket(history, {lookup=createMailResolver(), open=connectMail, now=Date.now, selected} = {}) {
  async function choose(start) {
    const tried = new Set()
    const remaining = () => start + 8500 - now()
    let lastError = failure('EDNS')
    for (const force of [false,true]) {
      if (force && remaining() < handshakeTimeout) break
      let addresses
      try { addresses = await lookup(force) }
      catch { addresses = [] }
      for (const pair of handshakeBatches(addresses,history?.last(),tried)) {
        if (tried.size >= maxAttempts) throw lastError
        const timeout = Math.min(handshakeTimeout,remaining())
        if (timeout <= 0) throw failure('ETIMEDOUT')
        const batch = pair.slice(0,maxAttempts-tried.size)
        for (const ip of batch) tried.add(ip)
        let result
        try { result = await firstVerified(batch,open,timeout) }
        catch (err) { lastError = err; continue }
        history?.remember(result.ip)
        selected?.(addresses.includes(result.ip) ? 'doh' : 'fallback')
        return {connection:result.connection,secured:true}
      }
      if (!addresses.length || tried.size >= maxAttempts) break
    }
    throw lastError
  }
  return ({connectStartedAt=now()},done) => {
    choose(connectStartedAt).then(result=>done(null,result),error=>done(error))
  }
}
