import { createHmac, randomBytes } from 'node:crypto'
import { isIPv6 } from 'node:net'

export function voiceEnvironment(env = process.env) {
  if (env.VOICE_ENABLED !== 'true') return null
  return {
    origin:env.VOICE_ORIGIN, policy:env.VOICE_POLICY,
    stunUrls:env.VOICE_STUN_URLS?.split(',').filter(Boolean),
    turnUrls:env.VOICE_TURN_URLS?.split(',').filter(Boolean),
    turnSecret:env.VOICE_TURN_SECRET,
  }
}

function validIceURL(url, kind) {
  if (typeof url !== 'string' || url.length > 512) return false
  const match = /^(stun|turn|turns):(\[[a-fA-F0-9:.]+\]|[a-zA-Z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(url)
  if (!match) return false
  const [, scheme, host, port, transport] = match
  if (port && (+port < 1 || +port > 65535)) return false
  if (kind === 'stun' ? scheme !== 'stun' || transport : scheme === 'stun') return false
  if (scheme === 'turns' && transport === 'udp') return false
  if (host.startsWith('[')) return isIPv6(host.slice(1,-1))
  return host.length <= 253 && host.split('.').every(part =>
    part.length && part.length <= 63 && !part.startsWith('-') && !part.endsWith('-'))
}

// Invalid or incomplete relay configuration must never silently expose a
// direct route. Callers disable voice without changing the game service.
export function voiceConfig(options) {
  if (!options) return null
  const { origin, policy='auto', stunUrls=[], turnUrls=[], turnSecret='' } = options
  if (!URL.canParse(origin)) return null
  const site = new URL(origin)
  const local = site.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(site.hostname)
  if (site.origin !== origin || (!local && site.protocol !== 'https:')) return null
  if (!['auto','relay'].includes(policy) || (policy === 'relay' && !turnUrls.length)) return null
  for (const [kind,urls] of [['stun',stunUrls],['turn',turnUrls]]) {
    if (!Array.isArray(urls) || urls.length > 8 || !urls.every(url=>validIceURL(url,kind))) return null
  }
  if (turnUrls.length && !/^[a-zA-Z0-9+/=_-]{32,256}$/.test(turnSecret)) return null
  return {
    policy, turn:!!turnUrls.length,
    allowed(req) {
      // A loopback server may listen on an ephemeral test port.
      const expected = local && !site.port ? new URL(origin+':'+req.socket.localPort).origin : origin
      return req.headers.origin === expected && req.headers.host?.toLowerCase() === new URL(expected).host
    },
    iceServers(now) {
      const servers = []
      if (policy === 'auto' && stunUrls.length) servers.push({urls:stunUrls})
      if (turnUrls.length) {
        // Coturn REST authentication. The ephemeral identity is unrelated
        // to any account, screen name, game credential or seat.
        const username = Math.floor(now/1000)+600 + ':' + randomBytes(12).toString('hex')
        const credential = createHmac('sha1',turnSecret).update(username).digest('base64')
        servers.push({urls:turnUrls,username,credential})
      }
      return servers
    },
  }
}
