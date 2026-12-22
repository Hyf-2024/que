const test=require('node:test')
const assert=require('node:assert/strict')
const {createCloudMock}=require('./helpers/mock-cloud')

async function table(t,people=4,mode=4) {
  const mock=createCloudMock()
  t.after(mock.restore)
  mock.seedRoom('r',mode,Array.from({length:mode},(_,i)=>({seat:i,openid:'u'+(i+1),isBot:i>=people})),{thinkTime:60})
  const read=()=>mock.docs.get('g_r')
  const call=(n,action,options={})=>mock.callAs('u'+n,{roomId:'r',action,expectedVersion:read()?.version,...options})
  const act=async (n,action,options,bad=false)=>{
    const result=await call(n,action,options)
    assert.equal(result.code,bad?1:0,action+' '+result.msg)
    return result.data
  }
  await act(1,'init')
  async function end(){
    const g=read()
    g.turn=g.dealer=0
    g.autoDeadline=0
    g.players[0].hand=[0,8,9,17,18,26,27,28,29,30,31,32,33,4].map((t,id)=>({t,id}))
    g.players[0].drawnId=13
    return act(1,'kyuushu')
  }
  return {mock,call,act,read,end}
}

test('途中流局、荣和优先、供托、振听和抢杠固定牌例',async t=>{
  const {mock,act,read}=await table(t)
  const snapshot=()=>({game:structuredClone(read())})
  const start=snapshot()
  async function confirmAll(){
    for(const seat of [1,2,3])await act(seat,'next')
    return act(4,'next')
  }
  const filler=[2,4,6,8,9,11,14,17,18,20,23,26,30]
  const wait=[0,1,2,9,10,11,18,19,20,31,31,31,32]
  const ron=[1,2,9,10,11,12,13,14,18,19,20,29,29]
  const orphans=[8,9,17,18,26,27,28,29,30,31,32,33,33]
  function setup(a,b=filler,adjust=()=>{}) {
    const data=structuredClone(start),g=data.game
    Object.assign(g,{dealer:0,turn:0,autoDeadline:0,autoSig:''})
    let id=0
    const tiles=types=>types.map(t=>({t,id:id++}))
    for(const [i,types] of [a,b,filler,filler].entries()){
      const p=g.players[i]
      p.hand=tiles(types)
      p.drawnId=i===0?p.hand.at(-1).id:null
    }
    adjust(g,tiles)
    mock.docs.set('g_r',g)
    mock.docs.get('r').nextDeadline=0
    return g.players[0].drawnId
  }
  setup([...orphans,5])
  await act(2,'kyuushu',{},true)
  assert.ok((await act(1,'get')).players[0].canAbortNine)
  let view=await act(1,'kyuushu')
  function abort(reason){
    assert.equal(view.result?.reason,reason)
    assert.ok(Object.values(view.result.deltas).every(v=>v===0))
  }
  abort('九种九牌')
  view=await confirmAll()
  assert.equal(view.dealer,0)
  assert.equal(view.round.honba,1)
  assert.equal(view.round.kyoku,0)
  setup([...filler,2])
  await act(1,'kyuushu',{},true)
  let tileId=setup([...filler,27],filler,(g,tiles)=>{
    for(const p of g.players.slice(1))p.discards=tiles([27])
    g.discardCount=3
  })
  view=await act(1,'discard',{tileId})
  abort('四风连打')
  function threeRiichi(g){
    g.round.riichiSticks=3
    for(const p of g.players.slice(1)){p.riichi=true;p.score-=1000}
  }
  tileId=setup([...wait,7],filler,threeRiichi)
  view=await act(1,'discard',{tileId,riichi:true})
  abort('四家立直')
  assert.equal((await confirmAll()).round.riichiSticks,4)
  tileId=setup([...wait,0],ron,threeRiichi)
  view=await act(1,'discard',{tileId,riichi:true})
  assert.equal(view.phase,'call')
  assert.equal(view.callDiscard.tile.id,undefined)
  view=await act(2,'call',{type:'ron'})
  assert.equal(view.result.type,'ron')
  assert.equal(view.players[0].riichi,false)
  assert.equal(Object.values(view.result.deltas).reduce((a,b)=>a+b,0),3000)
  assert.equal(view.players.reduce((s,p)=>s+p.score,0),100000)
  tileId=setup([...wait,7],filler,g=>{g.wall.length=3})
  assert.equal((await act(1,'get')).players[0].canRiichi,false)
  await act(1,'discard',{tileId,riichi:true},true)
  for(const single of [true,false]){
    tileId=setup([32,33],filler,(g,tiles)=>{
      g.kanCount=4
      for(let i=0;i<4;i++)g.players[single?0:i].melds.push({type:'ankan',tiles:tiles([i,i,i,i])})
    })
    view=await act(1,'discard',{tileId})
    if(single)assert.equal(view.phase,'play')
    else abort('四杠散了')
  }
  const concealed=[0,0,0,0,3,4,5,6,7,8,9,10,11,12]
  setup(concealed,orphans)
  view=await act(1,'ankan',{tileType:0})
  assert.ok(view.chankan)
  assert.equal(view.players[0].melds.length,0)
  view=await act(2,'call',{type:'ron'})
  assert.ok(view.result.yaku.some(y=>y.name==='国士无双'))
  assert.equal(view.doraIndicators.length,1)
  setup(concealed,ron)
  view=await act(1,'ankan',{tileType:0})
  assert.equal(view.phase,'play')
  assert.equal(view.doraIndicators.length,2)
  for(const pass of [true,false]){
    setup([...filler.slice(0,10),0],ron,(g,tiles)=>{
      g.players[0].melds=[{type:'pon',from:3,tiles:tiles([0,0,0])}]
    })
    view=await act(1,'kakan',{meldIndex:0})
    assert.equal(view.players[0].melds[0].type,'pon')
    view=await act(2,pass?'pass':'call',{type:'ron'})
    assert.equal(view.players[0].melds[0].type,pass?'kakan':'pon')
    assert.equal(view.doraIndicators.length,pass?2:1)
    if(pass)assert.ok(view.players[1].furiten)
    else assert.equal(view.result.type,'ron')
  }
  for(const riichi of [false,true]){
    tileId=setup([...filler,0],ron,g=>{g.players[1].riichi=riichi})
    await act(1,'discard',{tileId})
    view=await act(2,'pass')
    assert.equal(view.turn,1)
    assert.equal(view.players[1].furiten,riichi)
  }
  // 放弃和牌选择吃，未实际摸牌时同巡振听仍有效。
  tileId=setup([...filler,0],ron)
  await act(1,'discard',{tileId})
  const ids=snapshot().game.players[1].hand.slice(0,2).map(t=>t.id)
  view=await act(2,'call',{type:'chi',ids})
  assert.ok(view.players[1].furiten)
  view=await act(2,'discard',{tileId:view.players[1].hand.at(-1).id})
  assert.ok(view.players[1].furiten)
})

test('同一结算页并发确认按座位去重，人机自动确认，最后一次推进一次',async t=>{
  const {act,end,read}=await table(t,3)
  const v=await end()
  assert.deepEqual(v.nextReady,[3])
  const args={expectedVersion:v.version}
  await Promise.all([act(1,'next',args),act(2,'next',args)])
  assert.equal(read().phase,'end')
  assert.deepEqual([...read().nextReady].sort(),[0,1,3])
  const version=read().version
  await act(1,'next',args)
  assert.equal(read().version,version)
  assert.equal(read().nextDeadline,v.nextDeadline)
  await act(3,'next',args)
  assert.equal(read().round.honba,1)
  assert.equal(read().phase,'play')
  assert.equal(read().nextDeadline,0)
  await act(1,'next',args,true)
})

for(const path of ['next','get','timer'])test('120 秒后结算超时关闭房间和对局 '+path,async t=>{
  const {mock,end,read,act}=await table(t,2,3)
  const real=Date.now
  let now=real()
  Date.now=()=>now
  t.after(()=>{Date.now=real})
  const v=await end()
  assert.equal(v.nextDeadline,now+120000)
  now+=119999
  await act(1,'next')
  assert.equal(read().phase,'end')
  assert.equal(read().nextDeadline,v.nextDeadline)
  now++
  if(path==='timer') await mock.callAs('',{Type:'Timer',TriggerName:'friendRoomClock'})
  else await act(2,path)
  assert.equal(mock.docs.get('r').endedReason,'confirmation')
  assert.equal(read().result.type,'aborted')
  assert.equal(read().status,'end')
})
