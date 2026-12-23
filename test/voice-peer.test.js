import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { createPeer } from '../public/voice-chat/peer.js'

function pair(t) {
  const pcs=[], messages=[]
  class FakeRTC {
    signalingState='stable'
    candidates=[]
    constructor(config) { pcs.push(this); this.config=config }
    setConfiguration(config) {this.config=config}
    addTransceiver(kind) {
      assert.equal(kind,'audio')
      return {sender:{replaceTrack: async()=>{}}}
    }
    createOffer() {return {type:'offer',sdp:'audio-only'}}
    setLocalDescription(desc) {this.localDescription=desc;this.signalingState='have-local-offer'}
    setRemoteDescription(desc) {this.remote=desc;this.signalingState='stable'}
    addIceCandidate(data) {
      assert.ok(this.remote)
      this.candidates.push(data)
    }
    close(){this.signalingState='closed'}
  }
  globalThis.RTCPeerConnection=FakeRTC
  let credential=1
  const peer=createPeer({id:'a',remote:'b',config:()=>({iceTransportPolicy:'relay',credential}),
    send:msg=>messages.push(msg),input:()=>null,output:()=>{},changed:()=>{}})
  t.after(()=>{peer.close();delete globalThis.RTCPeerConnection})
  return {peer,pcs,messages,refresh(){credential++;peer.refresh()}}
}

test('早于应答到达的 ICE 候选按代暂存，超额与旧消息丢弃',async t=>{
  const {peer,pcs,messages}=pair(t)
  await flush()
  const first=pcs[0]
  assert.equal(messages[0].type,'offer')
  for(let i=0;i<55;i++) peer.signal({type:'ice',gen:1,candidate:i})
  await flush()
  assert.equal(first.candidates.length,0)
  peer.signal({type:'answer',sdp:'remote',gen:1})
  await flush()
  assert.deepEqual(first.candidates,Array.from({length:48},(_,i)=>i))
  peer.retry()
  await flush()
  peer.signal({type:'ice',gen:1,candidate:'late'})
  peer.signal({type:'answer',gen:2,sdp:'next'})
  await flush()
  assert.equal(first.candidates.length,48)
  assert.equal(messages.at(-1).gen,2)
})

test('强制中转丢弃非中转候选，更新凭据与重建后仍保持强制中转',async t=>{
  const {peer,pcs,messages,refresh}=pair(t)
  await flush()
  const emit=type=>pcs[0].onicecandidate({candidate:{type,candidate:'test',toJSON:()=>({type})}})
  emit('host')
  emit('srflx')
  emit('relay')
  assert.deepEqual(messages.filter(m=>m.type==='ice').map(m=>m.candidate.type),['relay'])
  peer.signal({type:'answer',gen:1,sdp:'remote'})
  await flush()
  refresh()
  await flush()
  assert.equal(pcs[0].config.credential,2)
  peer.retry()
  await flush()
  assert.equal(pcs[0].signalingState,'closed')
  assert.deepEqual(pcs[1].config,{credential:2,iceTransportPolicy:'relay'})
  const count=messages.length
  emit('relay')
  assert.equal(messages.length,count)
})

test('长局双方分批更新凭据时重复重启 ICE 不拆除正常连接',async t=>{
  const {peer,pcs,messages,refresh}=pair(t)
  await flush()
  pcs[0].connectionState='connected'
  for(let gen=1;gen<=5;gen++) {
    assert.equal(messages.at(-1).gen,gen)
    assert.equal(messages.at(-1).rebuild,undefined)
    peer.signal({type:'answer',gen,sdp:'remote'})
    await flush()
    assert.equal(peer.status,'connected')
    if (gen===5) break
    if (gen%2) refresh()
    else peer.signal({type:'restart',gen})
    await flush()
  }
  assert.equal(pcs.length,1)
  assert.equal(pcs[0].config.credential,3)
})
