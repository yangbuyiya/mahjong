import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { siteChannel } from '../server/site.js'

function channel(rooms={sessions:new Map()}) {
  const output=[]
  const ws={readyState:1,send(data){output.push(JSON.parse(data))}}
  const serviceMode={publicState:()=>({phase:'open',version:0,message:'',expectedAt:null}),healthy:()=>true}
  let notices=[]
  const site=siteChannel({hub:{clients:new Set([ws])},rooms,
    serviceMode,announcements:()=>notices})
  return {ws,output,site,serviceMode,publish(rows){notices=rows;site.changed()}}
}
const notices=Array.from({length:58},(_,n)=>({id:String(n),body:'牌'.repeat(300),title:'示例'}))

test('同一维护阶段内入口切换取代旧分批，正式维护和旧受限端不带许可',async()=>{
  let entries={version:1,matchEnabled:true,practiceEnabled:false}
  const {ws,output,site,serviceMode,publish}=channel({sessions:new Map(),entries:()=>entries})
  assert.deepEqual(site.welcome(ws).site.entries,entries)
  publish(notices)
  entries={version:2,matchEnabled:false,practiceEnabled:true}
  site.changed()
  await turn()
  assert.equal(output.filter(m=>m.site.entries.version===1).length,1)
  assert.deepEqual(output.at(-1).site.entries,entries)
  serviceMode.publicState=()=>({phase:'maintenance'})
  site.changed()
  assert.ok(!Object.hasOwn(output.at(-1).site,'entries'))
  serviceMode.publicState=()=>({phase:'open'})
  site.changed()
  assert.ok(!Object.hasOwn(output.at(-1).site,'entries'))
})

test('分批握手和重新同步使用递增序号，空集合覆盖尚未发送的旧版本',async()=>{
  const {ws,output,site,publish}=channel()
  publish(notices)
  assert.equal(output.length,0)
  const first=site.welcome(ws).site
  assert.ok(first.parts>1)
  assert.equal(first.part,0)
  for(let n=1;n<first.parts;n++) await turn()
  assert.deepEqual([first,...output.map(m=>m.site)].flatMap(p=>p.announcements),notices)
  assert.ok(output.every(m=>m.site.seq===first.seq))
  output.length=0
  assert.ok(site.intercept(ws,{type:'siteSync'}))
  publish([])
  await turn()
  assert.equal(output.length,2)
  assert.equal(output[0].site.part,0)
  assert.ok(output[1].site.seq>output[0].site.seq)
  assert.deepEqual(output[1].site.announcements,[])
})

test('维护后原通道不能重新取得游戏资格，旧账号和未完成的公告均失效',async()=>{
  const {ws,output,site,serviceMode,publish}=channel()
  ws.accountKey='disposable'
  ws.voiceEligible=true
  site.welcome(ws)
  publish(notices)
  serviceMode.publicState=()=>({phase:'maintenance',message:'演练',expectedAt:10000,version:1})
  site.changed()
  await turn()
  assert.equal(ws.accountKey,undefined)
  assert.equal(ws.voiceEligible,false)
  assert.deepEqual(output.at(-1).site.announcements,[])
  assert.equal(output.at(-1).site.mode.phase,'maintenance')
  assert.equal(site.epoch(),1)
  serviceMode.publicState=()=>({phase:'open',message:'',expectedAt:null,version:2})
  site.changed()
  assert.equal(site.intercept(ws,{type:'create'}),true)
  assert.equal(output.at(-1).type,'siteNotice')
})
