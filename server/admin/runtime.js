import { lengths,seconds } from '../series.js'
import { fail } from './errors.js'
import { connections } from './metrics.js'

function flag(value) {
  if (value!=='1' && value!=='0') fail('invalid')
  return value==='1'
}

function integer(value) {
  if (!/^[1-9]\d{0,3}$/.test(value)) fail('invalid')
  return Number(value)
}

function parseSettings(body) {
  const {rounds,turnSeconds,matchEnabled,practiceEnabled,maintenanceMinutes,maintenanceMessage}=body
  return {
    rounds:integer(rounds),turnSeconds:integer(turnSeconds),
    matchEnabled:flag(matchEnabled),practiceEnabled:flag(practiceEnabled),
    maintenanceMessage,maintenanceMinutes:maintenanceMinutes===''?null:integer(maintenanceMinutes),
  }
}

// Do not expose TURN addresses, deployment origins or credentials.
export function deploymentInfo(options,audio,enabled) {
  if (audio) return {deployment:'ok',policy:audio.policy,turnConfigured:audio.turn}
  const policy=options?.policy ?? (options?'auto':null)
  const deployment=options ? policy==='relay' && !options.turnUrls?.length?'relay_missing':'invalid'
    : enabled===undefined?'missing':enabled==='false'?'off':'invalid'
  return {deployment,policy:['auto','relay'].includes(policy)?policy:null,turnConfigured:false}
}

export function runtimeServices({rooms,serviceMode,metrics,now,hub,voiceInfo}) {
  const {runtime,monitor}=rooms
  const healthy=()=>!rooms.failed && serviceMode.healthy()
  function notify(kind,previous) {
    try { rooms.runtimeChanged(kind,previous) }
    catch {
      // The commit is final. A failed push must not turn it into a failed
      // mutation or replay old side effects on a later client retry.
      monitor.fault('game')
      console.error('运营设置已保存，部分连接需要重新同步')
    }
  }
  function commit(ctx,scope,data) {
    return ctx.mutate({},()=>runtime.write(scope,ctx.body.version,data,notify))
  }
  return {
    settings:{
      list:()=>({...runtime.read(),roundOptions:lengths,turnOptions:seconds}),
      save:ctx=>commit(ctx,'settings',parseSettings(ctx.body)),
    },
    monitoring:{
      list() {
        let counts={onlineAccounts:null,onlineGuests:null}
        try { if (!rooms.failed && metrics) counts=metrics.online() }
        catch { /* Keep independent process metrics when player stats are unavailable. */ }
        return {
          ...monitor.summary(),...counts,service:healthy()?'ok':'unavailable',
          gameConnections:connections(hub),voiceConnections:connections(rooms.voice?.hub),
        }
      },
    },
    voice:{
      list() {
        const state=runtime.voice()
        const reason=!healthy() || !state.available?'unavailable'
          :serviceMode.publicState().phase==='maintenance'?'maintenance'
          :voiceInfo.deployment!=='ok'?'deployment':!state.enabled?'disabled':'ok'
        return {now:now(),...state,...voiceInfo,reason,voiceConnections:connections(rooms.voice?.hub),
          ...(rooms.voice?.summary() ?? {participants:0,rooms:0}),turn:monitor.turn()}
      },
      toggle(ctx) {
        const enabled=flag(ctx.body.enabled)
        if (enabled && voiceInfo.deployment!=='ok') fail('voice_unavailable')
        return commit(ctx,'voice',{enabled})
      },
    },
  }
}
