const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const {createRequire} = require('node:module')

// 运行真实页面事件处理函数，只替换微信接口、网络和画布。
function launch(mode,phase) {
  const entry = path.resolve(__dirname,'../miniprogram/game.js')
  const imports = createRequire(entry)
  const handlers = {}, texts = []
  const ctx = new Proxy({measureText:s=>({width:String(s).length*10}),
    createLinearGradient:()=>({addColorStop(){}}),fillText:s=>texts.push(s)},
    {get:(target,k)=>target[k]||(()=>{})})
  const wx = new Proxy({getSystemInfoSync:()=>({windowWidth:568,windowHeight:320}),
    createCanvas:()=>({getContext:()=>ctx}),showModal:o=>o.success({confirm:true})},
    {get:(target,k)=>target[k]||(fn=>{handlers[k]=fn})})
  const env = {wx,console,requestAnimationFrame(){},setTimeout(){},clearTimeout(){},
    require:name=>name.endsWith('game-cloud') ? {
      state:{openid:'u0'},initCloud:async()=>{},getProfile:()=>({nickname:'test'}),
      callGame:()=>Promise.reject(Error('offline')),callRoom:()=>Promise.reject(Error('offline'))
    } : imports(name)}
  const example = {}
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../preview/scenarios.js'),'utf8'),
    {module:example,require:()=>imports('./utils/mahjong')})
  env.g=example.exports.makeGame(mode,phase)
  env.r=example.exports.makeRoom(mode,true)
  vm.createContext(env)
  const run=code=>vm.runInContext(code,env)
  run(fs.readFileSync(entry,'utf8'))
  run("room=r; gameRoomId=g.roomId; gameState=g; setScreen('gameplay'); render()")
  const touch=(type,x,y)=>handlers['onTouch'+type]({changedTouches:[{clientX:x,clientY:y}]})
  function move(x,y,u,v) {
    touch('Start',x,y)
    if(u!==x||v!==y) touch('Move',u,v)
    touch('End',u,v)
    run('render()')
  }
  return {run,move,tap:(x,y)=>move(x,y,x,y),texts}
}

test('十七步可拖入、重排、拖出和自动组牌，保留全部实体牌',()=>{
  const {run,move,tap}=launch(2,'build')
  move(30,60,141,190)
  assert.equal(run('buildSelection.length'),1)
  tap(30,60)
  const id=run('buildSelection[0]')
  const [a,b]=run('buildRects.filter(r=>r.y>trayY)')
  move(a.x+5,a.y+5,b.x+5,b.y+5)
  assert.equal(run('buildSelection[1]'),id)
  move(b.x+5,b.y+5,30,60)
  assert.equal(run('buildSelection.length'),1)
  tap(205,292)
  assert.ok(run('buildSelection.length===13 && buildHint.waits.length'))
  assert.equal(run('new Set(buildOrder.concat(buildSelection)).size'),34)
  tap(340,292)
  assert.equal(run('buildSelection.length'),0)
})

test('局内查看番型和牌河；退出和被解散都返回首页',async()=>{
  const {run,tap,texts}=launch(4,'play')
  tap(90,18)
  assert.ok(texts.includes('可做番型 · 估算'))
  tap(520,22)
  tap(148,20)
  assert.equal(run('overlay'),'river')
  tap(520,22)
  tap(24,20)
  tap(270,151)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(run('screen'),'home')
  const second=launch(2,'build')
  second.run("acceptRoom({...r,status:'ended',endedReason:'dissolved'})")
  assert.equal(second.run('screen'),'home')
})

test('出牌先反馈，网络失败撤销临时显示，不改真实手牌',async()=>{
  const {run}=launch(4,'play')
  const request=run("gameAction({action:'discard',tileId:g.players[0].hand[0].id})")
  run('render()')
  assert.equal(run('handRects.length'),13)
  await request
  run('render()')
  assert.equal(run('handRects.length'),14)
})
