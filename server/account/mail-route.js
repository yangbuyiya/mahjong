import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, checkServerIdentity } from 'node:tls'
import { createMailResolver, isPublicAddress, MAIL_HOST } from './mail-dns.js'

const hour = 3600000
const maxAge = 7 * 24 * hour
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

export function connectMail(address, timeout, dial = connect) {
  return new Promise((resolve,reject) => {
    const socket = dial({host:address,port:465,...directTls})
    const timer = setTimeout(() => fail('ETIMEDOUT'),timeout)
    function cleanup() {
      clearTimeout(timer)
      socket.off('close',closed)
      socket.off('secureConnect',secured)
      socket.off('error',error)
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
    function secured() {
      if (!socket.authorized) return fail('ETLS')
      cleanup()
      resolve(socket)
    }
    socket.once('error',error)
    socket.once('close',closed)
    socket.once('secureConnect',secured)
  })
}

// Retry only here, before Nodemailer sees a socket. Authentication, SMTP
// commands and delivery are performed exactly once by the transport.
export function autoSocket(history, {lookup=createMailResolver(), open=connectMail, now=Date.now, selected} = {}) {
  let preferred
  async function choose(start) {
    const tried = new Set()
    const remaining = () => start + 8500 - now()
    let lastError = failure('EDNS')
    for (const force of [false,true]) {
      if (force && remaining() < 2500) break
      let addresses
      try { addresses = await lookup(force) }
      catch { addresses = [] }
      const candidates = addresses.length ? [...addresses] : [history.last()]
      // Only prioritize a previously successful IP while DNS still lists it.
      if (addresses.includes(preferred)) candidates.unshift(preferred)
      for (const ip of candidates) {
        if (!ip || tried.has(ip) || !isPublicAddress(ip)) continue
        tried.add(ip)
        const timeout = Math.min(2600,remaining())
        if (timeout <= 0) throw failure('ETIMEDOUT')
        let connection
        try { connection = await open(ip,timeout) }
        catch (err) { lastError = err; continue }
        preferred = ip
        history.remember(ip)
        selected?.(addresses.length ? 'doh' : 'fallback')
        return {connection,secured:true}
      }
      if (!addresses.length) break
    }
    throw lastError
  }
  return ({connectStartedAt=now()},done) => {
    choose(connectStartedAt).then(result=>done(null,result),error=>done(error))
  }
}
