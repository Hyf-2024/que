const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const {createRequire} = require('node:module')

// 运行真实页面事件处理函数，只替换微信接口、网络和画布。
function launch(mode,phase,washizu=false,cloud={}) {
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
      callGame:()=>Promise.reject(Error('offline')),callRoom:e=>e.action==='exitGame'?Promise.resolve({status:'playing'}):Promise.reject(Error('offline')),...cloud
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
  return {run,handlers,move,tap:(x,y)=>move(x,y,x,y),texts}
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
  tap(31,22)
  tap(148,20)
  assert.equal(run('overlay'),'river')
  tap(31,22)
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
  tap(31,24)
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
  assert.ok(texts.includes('听'))
  assert.ok(run('readyDiscards(g,g.players[0]).has(33)'))
  tap(d.x+5,d.y+20)
  assert.ok(texts.some(s=>/听 .*未见/.test(s)))
  assert.equal(run('focusType'),33)
  assert.ok(run('waitInfo.rows.length>0'))
  assert.ok(texts.some(s=>/^×[0-4]$/.test(s)))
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
  const call=launch(4,'call')
  assert.ok(call.texts.includes('你来响应'))
  assert.match(call.run('responseInfo(g,g.players[0]).tip'),/打.*你可选.*荣和.*碰.*吃/)
  call.run('g.players[0].options=null;g.callWaiting=[1,2]')
  assert.doesNotMatch(call.run('responseInfo(g,g.players[0]).tip'),/响应|吃|碰|杠|荣和/)
})
test('瓦西子允许横向拖入摸牌和一键整理，横拖不触发打牌',()=>{
  const {run,move,tap,texts}=launch(4,'play',true)
  const [a,b]=run('[handRects[13],handRects[0]]')
  move(a.x+4,a.y+30,b.x+6,b.y+30)
  assert.equal(run('handOrder[0]'),a.id)
  assert.equal(run('pendingDiscard'),null)
  tap(run('layout().sortX')+12,20)
  assert.ok(run('displayedHand(g,meOf(g)).every((t,i,a)=>!i||a[i-1].t<=t.t)'))
  tap(68,92)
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

test('微信常亮跟随对局和前后台，旧机型缺少接口或抛错仍可继续',()=>{
  const {run,handlers}=launch(4,'play')
  run("let lights=[];wx.setKeepScreenOn=o=>lights.push(o.keepScreenOn);setScreen('home');setScreen('gameplay')")
  handlers.onHide()
  handlers.onShow()
  run("setScreen('home')")
  assert.equal(run("lights.join()"),'false,true,false,true,false')
  run("wx.setKeepScreenOn=()=>{throw Error('unsupported')};setScreen('gameplay');setScreen('home')")
  run("wx.setKeepScreenOn={};setScreen('gameplay')")
  assert.equal(run('screen'),'gameplay')
})

test('掉线关闭旧的房间监听，恢复时重建，过期推送和错误回调不得影响新连接',()=>{
  const {run,handlers}=launch(4,'play')
  run(`
    let streams=[],closes=0
    wx.cloud={database:()=>({collection:()=>({doc:()=>({watch(opts){
      streams.push(opts)
      return {close(){closes++}}
    }})})})}
    setTimeout=(fn,ms)=>{if(ms===100)fn()}
    room.players[0].openid='u0'
    room.roomId=gameRoomId
    gamePollAlive=true
    watchRoom(gameRoomId)
  `)
  assert.equal(run('streams.length'),1)
  handlers.onNetworkStatusChange({isConnected:false})
  assert.equal(run('closes===1 && !roomWatch && reconnecting'),true)
  handlers.onNetworkStatusChange({isConnected:true})
  assert.equal(run('streams.length'),2)
  run(`
    let snap={docs:[{openid:'u0',roomId:gameRoomId,view:{...room,version:1234}}]}
    streams[0].onChange(snap)
    streams[0].onError()
  `)
  assert.equal(run('!!roomWatch && room.version!==1234'),true)
  run('streams[1].onChange(snap)')
  assert.equal(run('roomLive && room.version===1234'),true)
  run('streams[1].onError();watchRoom(gameRoomId)')
  assert.equal(run('!roomLive && streams.length===2 && !roomWatch'),true)
  run('retryRoomWatch=0;watchRoom(gameRoomId);streams[1].onError()')
  assert.equal(run('streams.length===3 && !!roomWatch'),true)
})

test('四方弃牌从一张到三行大小固定，红五和重复宝牌指示累计',()=>{
  const {run}=launch(4,'play')
  assert.equal(run(`(()=>{
    const L=layout(),drawn=[]
    drawTileFace=(x,y,w,h)=>drawn.push([x,y,w,h])
    for(const pos of ['me','top','left','right']){
      for(const n of [1,6,7,12,13,18]){
        drawn.length=0
        g.players[0].discards=Array.from({length:n},(_,i)=>({t:i,riichi:i===1}))
        drawRiver(g,0,pos,L)
        if(drawn.length!==n || drawn.some(([x,y,w,h])=>w!==L.rtw || h!==L.rth || x<0 || x+w>GW || y<37 || y+h>GH-L.th-20))return false
      }
    }
    return true
  })()`),true)
  assert.equal(run('bonusOf({...g,doraIndicators:[3,3]},{t:4,red:true})'),3)
})

test('昵称冷启动按账号恢复，换设备可读取，离线改名在重新登录时补写',async t=>{
  const id=require.resolve('../miniprogram/utils/game-cloud')
  const storage=new Map(),server=new Map()
  let account='a'
  global.wx={
    getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),
    cloud:{init(){},async callFunction({data}){
      if(data.action==='setNickname')server.set(account,data.nickname)
      return {result:{code:0,data:{openid:account,nickname:server.get(account)||''}}}
    }}
  }
  t.after(()=>{delete global.wx;delete require.cache[id]})
  async function launchAgain(){
    delete require.cache[id]
    const api=require(id)
    await api.initCloud()
    await api.ensureOpenid()
    return api
  }
  let api=await launchAgain()
  assert.ok(await api.saveNickname('小林'))
  assert.equal(storage.get('que_profile_a').nickname,'小林')
  storage.clear()
  api=await launchAgain()
  assert.equal(api.getProfile().nickname,'小林')
  account='b'
  assert.equal((await launchAgain()).getProfile().nickname,'雀士')
  account='a'
  storage.set('que_profile_a',{nickname:'新名字',unsynced:true})
  api=await launchAgain()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(api.getProfile().nickname,'新名字')
  assert.equal(server.get('a'),'新名字')
  assert.equal(storage.get('que_profile_a').unsynced,false)
})

test('横屏变更后铺满整个画布，胶囊仅影响顶栏，按新坐标点按钮与手牌',()=>{
  const {run,tap,handlers}=launch(4,'play')
  run(`wx.getWindowInfo=()=>({windowWidth:812,windowHeight:375,pixelRatio:2,
    safeArea:{left:46,right:766,top:0,bottom:354}})
    wx.getMenuButtonBoundingClientRect=()=>({left:715,top:6,height:32})
    drag={};press={};flight={}`)
  handlers.onWindowResize({size:{windowWidth:812,windowHeight:375}})
  assert.ok(run('!drag && !press && !flight && !handRects.length && !regions.length'))
  run('const fills=[];ctx.fillRect=(...args)=>fills.push(args);render()')
  assert.ok(run('canvas.width===1624 && canvas.height===750 && GW===720 && GH===354'))
  assert.ok(run('fills.some(([x,y,w,h])=>x<=-46 && y<=0 && x+w>=766 && y+h>=375)'))
  assert.ok(run('layout().quickX+layout().quick<=view.barEnd && layout().sideStart>view.barBottom'))
  assert.ok(run('handRects.length===14 && handRects.every(r=>r.x>=0 && r.x+r.w<=GW && r.y+r.h<=GH)'))
  tap(46+run('layout().quickX')+6,20)
  assert.equal(run('overlay'),'quick')
  tap(46+35,25)
  assert.equal(run('overlay'),null)
  const r=run('handRects[13]')
  tap(46+r.x+5,r.y+22)
  assert.equal(run('selectedTileId'),r.id)
})

test('回前台兼容旧微信，平板缩放后可从菜单诊断重新适配',()=>{
  const {run,tap,handlers}=launch(4,'play')
  run(`wx.getWindowInfo=()=>{throw Error('unsupported')}
    wx.getSystemInfoSync=()=>({windowWidth:1024,windowHeight:768,pixelRatio:2})
    wx.getMenuButtonBoundingClientRect=()=>({left:920,top:10,height:32})`)
  handlers.onShow()
  run('render()')
  assert.ok(run('canvas.width===2048 && canvas.height===1536 && view.scale>1'))
  const s=run('view.scale')
  tap(22*s,20*s)
  tap(150*s,22*s)
  assert.equal(run('overlay'),'diagnose')
  run('wx.getSystemInfoSync=()=>({windowWidth:720,windowHeight:360,pixelRatio:2})')
  tap(1024-60*s,768-21*s)
  assert.ok(run('!overlay && canvas.width===1440 && canvas.height===720'))
})

test('振听按钮覆盖手牌扩展热区时，点击不会误选手牌',()=>{
  const {run,tap}=launch(4,'play')
  run('meOf(g).furiten=true;render()')
  tap(509,run('GH-layout().th-11'))
  assert.equal(run('overlay'),'details')
  assert.equal(run('selectedTileId'),null)
})

test('微信切回收到好友邀请时留在牌桌，二次确认取消不发送动作',async()=>{
  const {run,handlers}=launch(4,'play')
  handlers.onShow({query:{roomNo:'654321'}})
  assert.equal(run('pendingRoomNo'),'654321')
  assert.equal(run('screen'),'gameplay')
  run('display.confirm=true;wx.showModal=o=>{globalThis.title=o.title;o.success({confirm:false})}')
  assert.equal(await run("gameAction({action:'ankan'})"),null)
  assert.equal(run('title'),'确认杠牌')
  assert.equal(run('confirming || busy'),false)
  run("setScreen('home');room.roomNo='123456';inviteRoom({roomNo:'123456'})")
  assert.equal(run('pendingRoomNo'),'123456')
})
test('瓦西子仅更换顺序不让已提交的牌重新出现在手中',()=>{
  const {run}=launch(4,'play',true)
  const before=run('handRects.length')
  run('g.moveVersion=7;g.version=8;pendingDiscard={version:7,id:g.players[0].hand[0].id};render()')
  assert.equal(run('handRects.length'),before-1)
})

test('小屏切换偏好后保存，三人建房可打开规则解释并切换拔北',()=>{
  const {run,tap}=launch(4,'play')
  run("wx.setStorageSync=(k,v)=>{globalThis.saved=v};overlay='display';render()")
  tap(230,225)
  assert.equal(run('saved.confirm'),true)
  run("overlay=null;setScreen('create');createMode=3;createSettings=loadSettings(3);advanced=true;wx.showModal=o=>{globalThis.helpText=o.content};render()")
  tap(105,25)
  assert.match(run('helpText'),/拔北/)
  tap(217,240)
  assert.ok(run('createSettings.nuki'))
})

test('没有收到网络恢复通知也可以从左侧重连，断线前请求无法覆盖最新牌局',async()=>{
  const pending=[]
  const {run,tap,handlers}=launch(4,'play',false,{callGame:data=>new Promise((resolve,reject)=>pending.push({data,resolve,reject}))})
  run("gamePollAlive=true;gamePollLoop()")
  assert.equal(pending.length,1)
  handlers.onNetworkStatusChange({isConnected:false})
  run('render()')
  tap(run('layout().quickX+15'),18)
  assert.equal(pending.length,2)
  assert.equal(pending[1].data.action,'get')
  assert.equal(pending[1].data.knownVersion,undefined)
  pending[1].reject(Error('offline'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(run('gameFailCount'),1)
  tap(run('layout().quickX+15'),18)
  pending[2].resolve(run("({...g,version:17,turn:2})"))
  await new Promise(resolve=>setImmediate(resolve))
  pending[0].resolve(run("({...g,version:20,turn:3})"))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(run('gameState.version'),17)
  assert.equal(run('gameState.turn'),2)
  assert.ok(run('!netDown && !reconnecting && gamePollAlive && !busy'))
  assert.ok(pending.every(x=>x.data.action==='get'))
})
test('前台断网主动探测，保留原座位和房间',async()=>{
  let calls=0
  const {run,handlers}=launch(3,'play',false,{callGame:async()=>{calls++;return run('({...g,version:3})')}})
  run("gamePollAlive=true;let probe;setTimeout=(fn,ms)=>{if(ms===2500)probe=fn}")
  handlers.onNetworkStatusChange({isConnected:false})
  run('probe()')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  assert.ok(run("screen==='gameplay' && gameState.roomId===g.roomId && !netDown && !reconnecting"))
})
test('菜单进入规则和番型图鉴，半庄三麻、四麻按场风显示当前和总轮数',()=>{
  const {run,tap,texts}=launch(4,'play')
  tap(28,19);tap(155,201)
  assert.equal(run('overlay'),'rules')
  assert.ok(texts.includes('什么是役'))
  tap(196,65)
  assert.equal(run('ruleTab'),1)
  tap(158,295)
  assert.equal(run('rulePage'),1)
  tap(346,65)
  assert.ok(texts.includes('基本点'))
  assert.equal(run("g.settings.rounds='south';g.round={bakaze:1,kyoku:4};roundLabel(g)"),'南1局 · 第5/8轮')
  assert.equal(run("g.mode=3;roundLabel(g)"),'南2局 · 第5/6轮')
})
test('右上方不放操作按钮，小局流局和荣和均能从结算进入全员手牌',()=>{
  const {run,tap}=launch(4,'end')
  for(const type of ['ron','ryuukyoku']){
    run("g.result.type='"+type+"';render()")
    tap(154,25)
    assert.equal(run('overlay'),'hands')
    tap(22,25)
    assert.equal(run('overlay'),null)
  }
  const p=launch(4,'play',true)
  for(const panel of ['','menu','display','voices','exposed','rules','guide']){
    assert.ok(p.run("overlay='"+panel+"';render();regions.every(r=>r.y>=42 || r.x+r.w<=GW-120)"),panel)
  }
})

test('小屏重铸取消不提交，重选单张后快速连点确认不会选中底层手牌',()=>{
  const {run,tap,texts}=launch(4,'play')
  run(`
    g.settings.skill=true
    g.skills={marks:[],funds:6500,budget:6500,remaining:4,duration:3,items:[
      {id:'reforge',name:'重铸',reason:'',cost:[3600,5000,6200],max:1,left:1},
      {id:'rollback',name:'回溯',reason:'无可换河牌',cost:3000,left:1}
    ]}
    g.players.forEach(p=>p.magic={lock:0,pact:0})
    globalThis.sent=[]
    gameAction=data=>{sent.push(data)}
    openSkills()
    render()
  `)
  assert(texts.includes('无可换河牌'))
  const hit=expr=>{
    const r=run(expr)
    tap(r.x+r.w/2,r.y+r.h/2)
  }
  hit('regions[1]')
  hit('regions[1]')
  hit('regions.at(-2)')
  assert.equal(run('sent.length'),0)
  assert.equal(run('skillDraft'),null)
  hit('regions[1]')
  hit('regions[1]')
  hit('regions[2]')
  assert(run('skillDraft.ids.length===1 && skillDraft.ids[0]===g.players[0].hand[1].id'))
  const confirm=run('regions.at(-1)')
  const x=confirm.x+confirm.w/2,y=confirm.y+confirm.h/2
  tap(x,y)
  assert.equal(run('overlay'),null)
  assert(run('!!hitHand('+x+','+y+')'))
  tap(x,y)
  assert.equal(run('sent.length'),1)
  assert.equal(run('selectedTileId'),null)
  assert(run('sent[0].action==="skill" && sent[0].id==="reforge" && sent[0].expectedVersion===g.version'))
})

test('最小横屏、标准手机和桌面都给两侧三排牌河留出完整空间',()=>{
  const {run}=launch(4,'play')
  for(const [width,height] of [[568,320],[844,390],[1366,724]]){
    run('fitWindow({windowWidth:'+width+',windowHeight:'+height+'},true);render()')
    assert(run('layout().sideWidth>=72'))
    assert(run('38+layout().sideWidth<=layout().cx-103-3*(layout().rth+layout().riverGap)'))
    assert(run('handRects.length===14 && handRects.every(r=>r.x>=0 && r.x+r.w<=GW && r.y+r.h<=GH)'))
  }
})

test('小屏侦察预览回绕、取消不提交，解围前后按真实锁定状态显示舍牌后果',()=>{
  const {run,tap,texts}=launch(4,'play')
  run(`
    g.settings.skill=true
    g.players.forEach(p=>p.magic={lock:0,pact:0})
    g.skills={marks:[],funds:6500,budget:6500,duration:3,items:[
      {id:'scout',name:'侦察',reason:'',cost:700,left:null},
      {id:'rescue',name:'解围',reason:'未受锁',cost:1000,left:1}
    ],targets:[{seat:1,scan:2,slots:[0,1,2]}]}
    g.players[1].handCount=3
    globalThis.sent=[]
    gameAction=data=>{sent.push(data)}
    render()
  `)
  assert(texts.some(s=>s.startsWith('技力 65')),texts.slice(-20).join('|'))
  assert(!texts.includes('解围选牌 ›'))
  const hit=expr=>{
    const r=run(expr)
    tap(r.x+r.w/2,r.y+r.h/2)
  }
  run('openSkills();render()')
  hit('regions[1]')
  hit('regions[1]')
  hit('regions[4]')
  assert(texts.some(s=>String(s).includes('查第 3、1 张')))
  hit('regions.at(-2)')
  assert.equal(run('skillDraft'),null)
  hit('regions[0]')
  run("g.players[0].magic.lock=3;g.skills.items[1].reason='';render()")
  assert(texts.some(s=>s.startsWith('强锁 · 3')))
  hit("regions.find(r=>r.onClick.toString().includes('rescue'))")
  assert.equal(run('skillDraft.id'),'rescue')
  hit('regions.at(-2)')
  hit('regions[0]')
  assert.equal(run('sent.length'),0)
  run("g.skills.escaping=true;g.players[0].magic.lock=1;render()")
  assert(texts.includes('解围选牌 ›'))
  hit('handRects.find(r=>r.id!==g.players[0].drawnId)')
  assert(texts.includes('留摸牌 · 下巡摸切'))
  hit('handRects.find(r=>r.id===g.players[0].drawnId)')
  assert(texts.includes('打摸牌 · 立即解锁'))
})
