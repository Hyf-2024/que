const test=require('node:test')
const assert=require('node:assert/strict')
const {createCloudMock}=require('./helpers/mock-cloud')
const M=require('../cloudfunctions/game/mahjong')
const S=require('../miniprogram/utils/settings')
const tiles=(list,base=0)=>list.map((t,i)=>({t,id:base+i}))
async function table(t,settings={},mode=4){
  const mock=createCloudMock()
  t.after(mock.restore)
  mock.seedRoom('v',mode,Array.from({length:mode},(_,seat)=>({seat,openid:'u'+seat})),{...S.defaultsFor(mode),uniformTurns:false,...settings})
  const read=()=>mock.docs.get('g_v')
  const act=(seat,action,extra={})=>mock.callAs('u'+seat,{roomId:'v',action,expectedVersion:read()?.version,...extra})
  assert.equal((await act(0,'init')).code,0)
  return {read,act,mock}
}
async function open(t,eligible){
  const a=await table(t,{thinkTime:300,callTime:3,ronTime:10})
  const g=a.read(), d={seat:0,tile:{id:200,t:2}}
  Object.assign(g,{turn:0,phase:'call',lastDiscard:d,callWindow:{discard:d,eligible,passed:[],pendingRons:[],pendingCall:null}})
  g.players[0].discards=[d.tile]
  g.players[2].hand.splice(0,2,...tiles([2,2],201))
  await a.act(1,'get')
  return a
}
test('同一弃牌先过后碰，旧视图仍能响应，之后禁止跨窗口重放',async t=>{
  const {act,read}=await open(t,{1:{chi:[[0,1,2]]},2:{pon:true}})
  const expectedVersion=read().version
  const pon={type:'pon',ids:[201,202],expectedVersion}
  assert.equal((await act(1,'pass',{expectedVersion})).code,0)
  assert.equal((await act(2,'call',pon)).code,0)
  assert.equal(read().players[2].melds[0].type,'pon')
  assert.notEqual((await act(2,'call',pon)).code,0)
})
test('带版本的两次并发跳过都生效，仅摸一次',async t=>{
  const {act,read}=await open(t,{1:{chi:[[0,1,2]]},2:{pon:true}})
  const n=read().wall.length
  const r=await Promise.all([act(1,'pass'),act(2,'pass')])
  assert.deepEqual(r.map(x=>x.code),[0,0])
  assert.equal(read().wall.length,n-1)
})
test('鸣牌、荣和和旁观者使用相同出牌时限，不泄露其他响应者',async t=>{
  const {act,read}=await open(t,{1:{ron:true},2:{pon:true}})
  const g=read(), start=g.callWindow.startedAt
  assert.equal((await act(1,'get')).data.autoDeadline,start+300000)
  assert.equal((await act(2,'get')).data.autoDeadline,start+300000)
  g.callWindow.startedAt-=4000; g.autoDeadline-=4000
  const r=await act(1,'get')
  assert.deepEqual(r.data.callWaiting,[1])
  assert.equal(r.data.autoDeadline,start+296000)
  assert.equal((await act(1,'pass',{expectedVersion:g.version})).code,0)
})
test('本人碰一万后手中还有一万，流局不能听第五张或领取听牌费',async t=>{
  const {act,read}=await table(t)
  const g=read(),p=g.players[1]
  p.hand=tiles([0,9,10,11,12,13,14,24,25,26],20)
  p.melds=[{type:'pon',tiles:tiles([0,0,0],34),from:3}]
  assert.equal(M.isTenpai(p.hand,p.melds),false)
  g.players[0].hand=tiles([1,2,4,5,6,10,12,13,15,19,21,23,26,27])
  g.players[2].hand=tiles([1,3,4,5,8,9,10,12,13,15,20,22,28],40)
  g.players[3].hand=tiles([2,3,4,6,8,10,12,13,16,17,20,21,29],60)
  Object.assign(g,{turn:0,wall:[],autoSig:'',autoDeadline:0})
  const r=await act(0,'discard',{tileId:13})
  assert.equal(r.data.result.hands.length,4)
  assert.equal(r.data.result.hands[1].melds[0].length,3)
  assert.equal(r.data.result.tenpai[1],false)
  assert.equal(r.data.result.deltas[1],0)
})
test('托管不等长计时，取消可接管，同版本查询省去牌面',async t=>{
  const {read,act}=await table(t,{thinkTime:300})
  const g=read(), seat=g.turn
  assert.ok((await act(seat,'get',{knownVersion:g.version})).data.unchanged)
  await act(seat,'delegate',{enabled:true})
  assert.ok(read().players[seat].delegate)
  await act(seat,'delegate',{enabled:false})
  assert.ok(!read().players[seat].delegate)
  read().players[seat].away=true
  read().armedAt=Date.now()-600
  const r=await act((seat+1)%4,'get')
  assert.ok(r.data.discardCount===1 || r.data.phase==='end')
})

test('禁止食替覆盖吃牌原张和筋，合法出牌后解除',async t=>{
  const {act,read}=await open(t,{1:{chi:[[2,3,4]]}})
  read().players[1].hand=tiles([3,4,2,5,6,8,11,13,15,18,19,21,33],150)
  const r=await act(1,'call',{type:'chi',ids:[150,151]})
  assert.equal(r.code,0,r.msg)
  assert.deepEqual(read().players[1].forbidden,[2,5])
  for(const tileId of [152,153])assert.notEqual((await act(1,'discard',{tileId})).code,0)
  assert.equal((await act(1,'discard',{tileId:154})).code,0)
  assert.deepEqual(read().players[1].forbidden,[])
})
test('三麻拔北补牌、打断一发、加一番并列出符数',async t=>{
  const {act,read}=await table(t,{nuki:true},3)
  const g=read(),p=g.players[0]
  g.turn=0
  p.hand[0]={t:30,id:180}
  p.drawnId=180
  g.players[1].ippatsu=true
  g.wall=[{t:9,id:191}]
  const r=await act(0,'north')
  assert.equal(r.code,0,r.msg)
  assert.equal(read().players[0].drawnId,191)
  assert.equal(read().players[0].north,1)
  assert.equal(read().players[1].ippatsu,false)
  assert.equal(read().wall.length,0)
  const score=north=>M.score({handTypes:[0,0,0,9,10,11,12,13,14,24,25,26,31,31],winTile:31,melds:[],ctx:{mode:3,north,riichi:true},tsumo:false})
  const sc=score(1)
  assert.equal(sc.han,score(0).han+1)
  assert.equal(sc.parts.reduce((sum,x)=>sum+x.fu,0),sc.fu)
})
test('回放过滤其他人暗牌、暗摸和十七步待打牌',()=>{
  const R=require('../cloudfunctions/game/replay')
  const Frame=require('../miniprogram/utils/replay')
  for(const mode of [2,4]){
    const g={mode,settings:{washizu:mode===4},doraIndicators:[],phase:'play',players:
      Array.from({length:mode},(_,seat)=>({seat,hand:[{t:8,hidden:true},{t:9}],melds:[],score:25000,queue:[{t:seat+1}]}))}
    R.start(g)
    R.event(g,'draw',g.players[1],{t:8,hidden:true})
    R.event(g,'discard',g.players[1],{t:9})
    if(mode===4){
      R.order(g,g.players[1])
      g.players[1].hand.reverse()
      R.order(g,g.players[1])
      assert.equal(g.record.length,4)
    }
    assert.equal(R.view(g,0),null)
    g.phase='end'
    const events=R.view(g,0)
    assert.deepEqual(events[0].hands[1],[null,mode===2?null:9])
    assert.equal(events[1].tile,null)
    assert.equal(events[1].queue,undefined)
    assert.deepEqual(events[0].queue,mode===2?[1]:[])
    const f=Frame.frame({events},2,0)
    assert.deepEqual(f.rivers[1],[9])
    assert.equal(f.hands[1][0],null)
    if(mode===4)assert.deepEqual(Frame.frame({events},3,0).hands[1],[9,null])
    assert.equal(R.view(g,1)[1].tile,76)
  }
})
test('本地战绩按账号隔离、同步不重复计数，保留最后 48 局并清理旧牌谱',()=>{
  const H=require('../miniprogram/utils/history')
  const db=new Map(), wx={setStorageSync:db.set.bind(db),getStorageSync:db.get.bind(db),removeStorageSync:db.delete.bind(db)}
  const g={roomId:'r',mode:3,recordNo:1,settings:{},meSeat:0,players:[0,1,2].map(seat=>({seat,nickname:'p'+seat,isBot:seat===2})),
    result:{type:'ron',winnerSeat:1,fromSeat:0},replay:[{kind:'deal'}]}
  H.archive(wx,'me',g)
  g.result.final=[{seat:1,rank:1},{seat:0,rank:2}]
  H.archive(wx,'me',g)
  H.archive(wx,'me',g)
  assert.equal(H.list(wx,'other').length,0)
  const rows=H.stats(H.list(wx,'me'))
  assert.equal(rows.length,2)
  assert.equal(rows[0].lost,1)
  assert.equal(rows[1].first,1)
  for(let i=2;i<=49;i++)H.archive(wx,'me',{...g,recordNo:i})
  assert.equal(H.list(wx,'me').length,48)
  assert.ok(!H.load(wx,'me','r_1'))
  assert.ok(H.load(wx,'me','r_2'))
})
test('选牌预览区分无役、振听、瓦西子明牌耗尽',()=>{
  const Coach=require('../miniprogram/utils/coach')
  const players=[0,1,2,3].map(seat=>({seat,discards:[],melds:[],visibleHand:[]}))
  const me=players[0],g={players,mode:4,minHan:0,settings:{washizu:true},round:{bakaze:0},dealer:0,doraIndicators:[]}
  me.hand=tiles([0,1,2,3,4,5,10,11,12,21,22,31,31,33])
  const analyze=()=>Coach.analyze(g,me,me.hand[13],false)
  assert.deepEqual(analyze().rows.map(r=>[r.t,r.state]),[[20,'无役'],[23,'无役']])
  me.discards=[{t:20}]
  players[1].visibleHand=tiles([23,23,23])
  players[2].discards=[{t:23}]
  assert.deepEqual(analyze().rows.map(r=>r.state),['振听','绝张'])
})

test('瓦西子出牌先到也保留最后排列，迟到的理牌不覆盖出牌',async t=>{
  const {read,act}=await table(t,{washizu:true})
  const {turn,version}=read()
  const ids=read().players[turn].hand.map(x=>x.id).reverse()
  const tileId=ids[3]
  const send=handOrder=>act(turn,'discard',{tileId,handOrder,expectedVersion:version})
  assert.notEqual((await send(ids.map(()=>tileId))).code,0)
  assert.equal((await send(ids)).code,0)
  assert.notEqual((await act(turn,'reorder',{ids,expectedVersion:version})).code,0)
  assert.deepEqual(read().players[turn].hand.map(t=>t.id),ids.filter(id=>id!==tileId))
  assert.equal(read().players[turn].discards.length,1)
})

test('统一弃牌展示时间，不透露谁能鸣牌，不会在观察期内提前摸牌',async t=>{
  const {read,act}=await table(t,{uniformTurns:true,thinkTime:20})
  const g=read(),seat=g.turn,p=g.players[seat]
  for(const other of g.players)if(other!==p)other.hand=tiles([1,2,4,5,8,11,14,16,18,19,22,26,31],150)
  p.hand[0]={t:33,id:260}
  const count=g.wall.length
  const v=(await act(seat,'discard',{tileId:260})).data
  assert.equal(v.phase,'call')
  assert.equal(v.turn,(seat+1)%4)
  assert.deepEqual(v.callWaiting,[])
  assert.deepEqual(read().callWindow.eligible,{})
  assert.equal(read().wall.length,count)
  assert.ok(v.autoDeadline-v.syncDeadline>=19000)
  assert.ok(!v.result && !v.replay)
  read().callWindow.showUntil=Date.now()-1
  const after=(await act(seat,'get')).data
  assert.equal(after.phase,'play')
  assert.equal(read().wall.length,count-1)
})
test('同一张牌有多家可响应时仅本人知道，公示信息不暴露跳过和荣和意向',async t=>{
  const {act}=await open(t,{1:{chi:[[0,1,2]]},2:{pon:true},3:{ron:true}})
  const a=(await act(1,'get')).data
  const b=(await act(0,'get')).data
  assert.deepEqual(a.callWaiting,[1])
  assert.deepEqual(b.callWaiting,[])
  assert.equal(a.autoDeadline,b.autoDeadline)
  await act(1,'pass')
  const c=(await act(2,'get')).data
  assert.deepEqual(c.callWaiting,[2])
  assert.ok(!c.log.some(e=>e.type==='pass'||e.type==='ronPending'))
})
test('和牌与荒牌结束后都只公开最终牌面和副露，不包含牌池或手牌编号',async t=>{
  const {read,act}=await table(t)
  const g=read(),p=g.players[g.turn]
  p.hand=tiles([0,1,2,3,4,5,6,7,8,9,10,11,31,31],150)
  p.drawnId=163
  const r=await act(g.turn,'tsumo')
  assert.equal(r.code,0,r.msg)
  const result=(await act((g.turn+1)%4,'get')).data.result
  assert.equal(result.hands.length,4)
  assert.equal(result.hands[g.turn].hand.length,14)
  assert.ok(!/"(id|openid|pool|queue|wall|hidden)"/.test(JSON.stringify(result.hands)))
  for(let i=0;i<4;i++)await act(i,'next')
  const next=(await act(0,'get')).data
  assert.ok(!next.result && next.previous.result.hands.length===4)
  assert.ok(!next.players[1].hand)
})

test('展示期结束后仍有真人可碰，保持当前操作版本并受理此前点选',async t=>{
  const {read,act}=await open(t,{2:{pon:true}})
  const g=read(), expectedVersion=g.version
  g.callWindow.showUntil=Date.now()-1
  const current=await act(2,'get')
  assert.equal(current.data.moveVersion,g.moveVersion)
  assert.ok(current.data.players[2].options.pon)
  assert.equal((await act(2,'call',{type:'pon',ids:[201,202],expectedVersion})).code,0)
  assert.equal(read().players[2].melds[0].type,'pon')
})
