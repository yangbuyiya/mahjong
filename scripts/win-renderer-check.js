// node scripts/win-renderer-check.js
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from '../server/index.js'

const server = createServer()
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader', '--no-proxy-server'] })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  // Isolate the real board from the lobby, timers, network updates and other animation loops.
  await page.route('**/', route => route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><script type="importmap">{"imports":{"three":"/vendor/three.module.js"}}</script>
    <div id="board" style="width:640px;height:360px"></div>` }))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const result = await page.evaluate(async () => {
    const { createBoard } = await import('/board.js')
    const T = await import('three')
    const contexts = new Set()
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      const context = getContext.call(this, type, ...args)
      if (context && type.includes('webgl')) contexts.add(context)
      return context
    }
    const request = window.requestAnimationFrame.bind(window)
    const nextFrame = () => new Promise(request)
    let ticks = 0
    window.requestAnimationFrame = fn => request(time => {
      ticks++
      fn(time)
    })
    let scene, renders = 0
    T.Scene.prototype.onBeforeRender = function() {
      scene = this
      renders++
    }
    function check(ok, message) {
      if (!ok) throw new Error(message)
    }
    async function checkIdle() {
      const before = [ticks, renders]
      await nextFrame()
      await nextFrame()
      check(ticks === before[0] && renders === before[1], '停止后仍在调度动画或重绘牌桌')
    }

    const root = document.querySelector('#board')
    const board = createBoard(root, false)
    const players = Array.from({ length: 4 }, () => ({ count: 13, melds: [], discards: [] }))
    board.show({ id: 1, seat: 0, variant: 'sichuan', game: { players, remaining: 55 } })
    await board.ready
    check(board.canAnimate(), '未能启动 WebGL 牌桌')
    await checkIdle()
    const canvas = root.firstElementChild
    const pieces = scene.children.find(node => node.isGroup)
    check(pieces.children.length === 55 + 3 * 13, '牌墙或对手手牌不完整')
    function snapshot() {
      const meshes = []
      pieces.traverseVisible(node => {
        if (node.isMesh) meshes.push([node.id, node.geometry.id, node.material.id, ...node.matrixWorld.elements])
      })
      return JSON.stringify(meshes)
    }
    const initial = snapshot()
    const disposed = []
    const updates = {}
    function stub({ name, camera, canvas: target, frames = Infinity }) {
      check(target === canvas && camera.parent === scene, '特效未复用牌桌画布与场景')
      const marker = new T.Group()
      camera.add(marker)
      updates[name] = 0
      return {
        resize() {},
        update() { return ++updates[name] < frames },
        dispose() {
          marker.removeFromParent()
          disposed.push(name)
        }
      }
    }
    function checkTable() {
      check(pieces.parent === scene && initial === snapshot(), '演出改变了牌墙或手牌')
      check(root.childElementCount === 1 && root.firstElementChild === canvas, '牌桌画布被替换或新增')
    }
    check(board.startEffect(stub, { name: 'first' }), '首次演出未启动')
    await nextFrame()
    check(updates.first >= 2, '演出未逐帧更新')
    checkTable()
    const firstUpdates = updates.first
    check(board.startEffect(stub, { name: 'second' }), '未能替换演出')
    check(disposed.join() === 'first', '替换时未释放旧演出')
    await nextFrame()
    check(updates.first === firstUpdates && updates.second === 2, '旧演出仍在更新或出现重复动画循环')
    board.stopEffect()
    board.stopEffect()
    await checkIdle()
    checkTable()
    check(board.startEffect(stub, { name: 'timed', frames: 2 }), '限时演出未启动')
    await nextFrame()
    await checkIdle()
    checkTable()
    // Check actual winners from all four viewpoints for the two composable effects.
    const { createEffect } = await import('/win/effects/index.js')
    const camera = scene.children.find(node=>node.isCamera)
    const axes = [[0,-1],[1,0],[0,1],[-1,0]]
    for(const [type,winners] of [['hu',[1,2,3]],['qiangganghu',[1,3]]]){
      for(let seat=0;seat<4;seat++){
        const win = {type,winners,from:0,tile:4}
        check(board.startEffect(createEffect,{win,seat,stage:root,remaining:()=>480}), '真实演出未启动')
        const rays = []
        const resources = new Set()
        camera.traverseVisible(node=>{
          if(node.geometry?.type==='ConeGeometry') rays.push(node.position.clone().normalize())
        })
        camera.traverse(node=>{
          if(!node.material)return
          for(const item of [node.geometry,node.material,node.material.map,node.material.matcap]){
            if(!item || resources.has(item))continue
            resources.add(item)
            item.addEventListener('dispose',()=>resources.delete(item))
          }
        })
        check(rays.length===winners.length,'多响指向数量错误')
        winners.forEach((winner,i)=>{
          const [dx,dy]=axes[(winner-seat+4)%4]
          check(dx*rays[i].x+dy*rays[i].y>.95,'多响未指向胡家的相对方位')
        })
        board.stopEffect()
        check(camera.children.length===0 && resources.size===0,'演出对象或纹理未释放')
        checkTable()
      }
    }
    await checkIdle()
    check(board.startEffect(stub, { name: 'leaving' }), '离桌前演出未启动')
    board.destroy()
    await checkIdle()
    check(!root.childElementCount && !board.canAnimate(), '销毁后仍保留牌桌')
    return { contexts: contexts.size, disposed }
  })
  assert.deepEqual(result, { contexts: 1, disposed: ['first', 'second', 'timed', 'leaving'] })
  assert.deepEqual(errors, [])
  console.log('✓ 复用单个 WebGL 上下文，牌墙保持原样，替换、停止、播完和离桌均释放演出并停止绘制')
} finally {
  await browser?.close()
  server.close()
}
