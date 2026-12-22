const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const {createRequire} = require('node:module')

// 运行真实页面事件处理函数，只替换微信接口、网络和画布。
function launch(mode,phase,washizu=false) {
  const entry = path.resolve(__dirname,'../miniprogram/game.js')
  const imports = createRequire(entry)
  const handlers = {}, texts = []
  const ctx = new Proxy({measureText:s=>({width:String(s).length*10}),
    createLinearGradient:()=>({addColorStop(){}}),fillText:s=>texts.push(s)},
    {get:(target,k)=>target[k]||(()=>{})})
  const wx = new Proxy({getSystemInfoSync:()=>({windowWidth:568,windowHeight:320}),
    createCanvas:()=>({getContext:()=>ctx}),showModal:o=>o.success({confirm:true})},
    {get:(target,k)=>target[k]||(fn=>{handlers[k]=fn})})
  const env = {wx,console,requestAnimationFrame(){},setTimeout(fn,ms){ if(ms===0) fn() },clearTimeout(){},
    require:name=>name.endsWith('game-cloud') ? {
      state:{openid:'u0'},initCloud:async()=>{},getProfile:()=>({nickname:'test'}),
      callGame:()=>Promise.reject(Error('offline')),callRoom:()=>Promise.reject(Error('offline'))
    } : imports(name)}
  const example = {}
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../preview/scenarios.js'),'utf8'),
    {module:example,require:()=>imports('./utils/mahjong')})
  env.g=example.exports.makeGame(mode,phase,washizu)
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

test('十七步保存和使用方案、撤销、重置均保留实体牌',()=>{
  const {run,tap}=launch(2,'build')
  tap(205,292)
  const saved=run("buildSelection.join(',')")
  tap(148,20)
  assert.equal(run('overlay'),'plans')
  tap(422,90)
  tap(520,24)
  tap(340,292)
  assert.equal(run('buildSelection.length'),0)
  tap(148,20)
  tap(501,90)
  assert.equal(run("buildSelection.join(',')"),saved)
  assert.equal(run("new Set(buildSelection.concat(buildOrder)).size"),34)
  tap(210,20)
  assert.equal(run('buildSelection.length'),0)
})

test('点击摸牌查看听牌和未见数，横向手动排序不出牌',()=>{
  const {run,tap,move,texts}=launch(4,'play')
  const row=run('handRects')
  const d=row[13]
  tap(d.x+5,d.y+20)
  assert.ok(texts.some(s=>/听 .*未见/.test(s)))
  assert.equal(run('focusType'),33)
  run('prefs.sort=false')
  try {
    move(row[0].x+5,row[0].y+20,row[2].x+5,row[2].y+20)
    assert.equal(run('handOrder[2]'),row[0].id)
    assert.equal(run('pendingDiscard'),null)
  } finally { run('prefs.sort=true') }
})

test('结算显示和牌、宝牌分类和终局续局入口',()=>{
  const {run,texts}=launch(4,'end')
  run("g.status='end'; render()")
  assert.ok(texts.some(s=>s.includes('赤 1')))
  assert.ok(texts.includes('原班再来一局'))
})

test('拖动预览不动原始队列，满 13 张可换入换出，撤销恢复顺序',()=>{
  const {run,move,tap}=launch(2,'build')
  tap(205,292)
  const original=run("buildSelection.join(',')")
  const [a,b]=run('[buildRects[0],buildRects.find(r=>r.y>trayY)]')
  run('relocated(buildOrder[0],true,buildSelection[0])')
  assert.equal(run("buildSelection.join(',')"),original)
  move(a.x+3,a.y+3,b.x+3,b.y+3)
  assert.equal(run('buildSelection[0]'),a.id)
  assert.equal(run('buildOrder[0]'),b.id)
  tap(210,20)
  assert.equal(run("buildSelection.join(',')"),original)
})

test('各模式、鸣牌、组牌、弹窗均显示当前计时任务',()=>{
  for(const mode of [2,3,4]){
    const {tap,texts}=launch(mode,'play')
    assert.ok(texts.includes('你出牌'))
    texts.length=0
    tap(25,22)
    assert.ok(texts.includes('你出牌'))
  }
  assert.ok(launch(2,'build').texts.includes('组牌'))
  assert.ok(launch(4,'call').texts.includes('请响应'))
})
test('瓦西子允许横向拖入摸牌和一键整理，横拖不触发打牌',()=>{
  const {run,move,tap,texts}=launch(4,'play',true)
  const [a,b]=run('[handRects[13],handRects[0]]')
  move(a.x+4,a.y+30,b.x+6,b.y+30)
  assert.equal(run('handOrder[0]'),a.id)
  assert.equal(run('pendingDiscard'),null)
  tap(422,20)
  assert.ok(run('displayedHand(g,meOf(g)).every((t,i,a)=>!i||a[i-1].t<=t.t)'))
  tap(490,55)
  assert.equal(run('overlay'),'exposed')
  assert.ok(texts.includes('他人看我'))
  assert.ok(texts.includes('你出牌'))
})
test('十七步锁牌后推荐保留指定实体牌',()=>{
  const {run,tap}=launch(2,'build')
  tap(205,292)
  tap(52,251)
  const first=run('buildRects.find(r=>r.y>trayY)')
  tap(first.x+5,first.y+5)
  assert.equal(run('locks[0]'),first.id)
  tap(52,251)
  tap(516,251)
  assert.ok(run('recommendations.length===3 && recommendations.every(row=>row.hand.some(t=>t.id===locks[0]))'))
})

test('本地演示可调人机座位，最后一人离开后清空房间',async t=>{
  const storage = new Map()
  global.wx={getStorageSync:key=>storage.get(key),setStorageSync:(key,value)=>storage.set(key,value)}
  t.after(()=>{delete global.wx})
  const {callRoom,initCloud}=require('../miniprogram/utils/game-cloud')
  await initCloud()
  const {roomId}=await callRoom({action:'create',mode:3})
  const add=()=>callRoom({action:'addBot',roomId,seat:2,difficulty:'hard'})
  const room=await add()
  assert.equal(room.players[1].difficulty,'hard')
  const target=room.players[1].openid
  const updated=await callRoom({action:'setBotLevel',roomId,target,difficulty:'easy'})
  assert.equal(updated.players[1].difficulty,'easy')
  assert.equal((await callRoom({action:'removePlayer',roomId,target})).players.length,1)
  await add()
  await callRoom({action:'leave',roomId})
  await assert.rejects(callRoom({action:'get',roomId}),/房间不存在/)
})

test('房主点击空位可新增、改档、确认移除人机，访客不显示入口',async()=>{
  const {run,tap,texts}=launch(4,'play')
  run(`setScreen('room')
    room={...r,status:'waiting',ownerOpenid:'u0',players:[{seat:0,openid:'u0'}]}
    let sheet, sent
    wx.showActionSheet=o=>{sheet=o}
    act=payload=>{sent=payload}
    render()`)
  assert.equal(texts.filter(v=>v==='＋ 添加人机').length,3)
  tap(474,195)
  assert.equal(run("sheet.itemList.join('/')"),'简单/普通/困难')
  await run('sheet.success({tapIndex:2})')
  assert.equal(run('sent.action+sent.seat+sent.difficulty'),'addBot3hard')
  run("room.players.push({seat:3,openid:'bot:q',isBot:true,ready:true,difficulty:'hard',nickname:'人机·青竹'});render()")
  tap(474,195)
  assert.equal(run('sheet.itemList[2]'),'困难（当前）')
  await run('sheet.success({tapIndex:1})')
  assert.equal(run('sent.action+sent.target+sent.difficulty'),'setBotLevelbot:qnormal')
  tap(474,195)
  run('wx.showModal=o=>o.success({confirm:false}); sent=null')
  await run('sheet.success({tapIndex:3})')
  assert.equal(run('sent'),null)
  run('wx.showModal=o=>o.success({confirm:true})')
  await run('sheet.success({tapIndex:3})')
  assert.equal(run('sent.action+sent.target'),'removePlayerbot:q')
  texts.length=0
  run("room.ownerOpenid='other';render()")
  assert.ok(!texts.includes('＋ 添加人机'))
})
