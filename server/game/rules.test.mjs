import assert from 'node:assert/strict'

// 使用正式路由、内存数据库和四个独立座位。只替换测试局中的牌面与轮次。
export async function rules(room,game,DB,app) {
  const {roomId}=await room(1,'create',{mode:4,settings:{thinkTime:60}})
  const ref={roomId}
  const live=(i,kind='room',origin='https://game.test')=>app.fetch(new Request('https://game.test/api/live',{
    method:'POST',headers:{origin,'x-seat':String(i).padStart(64,'0'),'content-type':'application/json'},
    body:JSON.stringify({kind,roomId})
  }),{DB})
  assert.equal((await live(1,'room','https://foreign.test')).status,403)
  assert.equal(await (await live(2)).text(),'')
  const reader=(await live(1)).body.getReader()
  async function read(reader) {
    const {value,done}=await reader.read()
    assert.equal(done,false)
    return JSON.parse(new TextDecoder().decode(value)).data
  }
  try {
    assert.equal((await read(reader)).players.length,1)
    await room(2,'join',ref)
    assert.equal((await read(reader)).players.length,2)
  } finally { await reader.cancel() }
  for(const i of [2,3,4]) {
    if(i!==2)await room(i,'join',ref)
    await room(i,'ready',{roomId,ready:true})
  }
  await room(1,'start',ref)
  await game(1,'init',ref)
  assert.equal(await (await live(5,'game')).text(),'')
  const seat=(await live(2,'game')).body.getReader()
  try {
    const g=await read(seat)
    assert.equal(g.meSeat,1)
    assert.ok(g.players[1].hand.length)
    assert.ok(g.players.every(p=>p.seat===1 || !p.hand))
  } finally {await seat.cancel()}
  console.log('Live stream membership, updates and seat privacy PASS')
  const sql=DB.sql
  const snapshot=()=>JSON.parse(sql.prepare('SELECT payload FROM tables_live WHERE id=?').get(roomId).payload)
  const start=snapshot()
  const act=(i,action,params={},bad=false)=>game(i,action,{roomId,expectedVersion:snapshot().game.version,...params},bad)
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
    sql.prepare('UPDATE tables_live SET payload=? WHERE id=?').run(JSON.stringify(data),roomId)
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
  view=await act(1,'next')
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
  assert.equal((await act(1,'next')).round.riichiSticks,4)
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
  console.log('Abortive draws, ron priority, deposits, kan and furiten PASS')
}
