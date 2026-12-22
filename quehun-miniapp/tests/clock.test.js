const test = require('node:test')
const assert = require('node:assert/strict')
const { createCloudMock } = require('./helpers/mock-cloud')
const M = require('../cloudfunctions/game/mahjong')
const { YAKU } = require('../miniprogram/utils/yaku')
const { groups, scores } = require('../miniprogram/utils/examples')

async function table(t, mode=4, thinkTime=3, washizu=false) {
  const mock = createCloudMock()
  t.after(mock.restore)
  const roomId = 'clock'
  const players = Array.from({length: mode}, (_,i)=>({openid:'p'+i}))
  mock.seedRoom(roomId,mode,players,{thinkTime,washizu})
  const act = (i,action,data={})=>mock.callAs('p'+i,{roomId,action,...data})
  const tick = ()=>mock.callAs('',{Type:'Timer',TriggerName:'friendRoomClock'})
  assert.equal((await act(0,'init')).code,0)
  return {act,tick,room:()=>mock.docs.get(roomId),game:()=>mock.docs.get('g_clock'),mock}
}
for(const sec of [3,5,10,60,300]) test('按设置限时 '+sec+' 秒，超时点击不会重复打牌',async t=>{
  const {game,act} = await table(t,4,sec)
  const g=game()
  assert.ok(Math.abs(g.autoDeadline-Date.now()-sec*1000)<300)
  const p=g.players[g.turn]
  p.hand=[0,2,4,6,8,9,11,13,15,17,27,28,29,30].map((t,id)=>({id,t}))
  p.drawnId=13
  g.autoDeadline=Date.now()-1
  const r=await act(g.turn,'discard',{tileId:0})
  assert.equal(r.code,0)
  assert.equal(game().discardCount,1)
  assert.equal(game().players[p.seat].discards[0].id,13)
  assert.equal(game().lastHumanAt,g.lastHumanAt)
})
test('所有人离线时自动组牌，保持实体牌唯一', async t=>{
  const {game,tick}=await table(t,2)
  game().buildDeadline=Date.now()-1
  await tick()
  assert.equal(game().phase,'play')
  for(const p of game().players){
    assert.equal(p.hand.length,13)
    assert.ok(M.isTenpai(p.hand,[]))
    assert.equal(new Set(p.queue.concat(p.hand).map(t=>t.id)).size,34)
  }
})
test('等待、牌局均在十分钟无真人操作后解散；查询与托管不续期',async t=>{
  const {game,tick,act,room,mock}=await table(t)
  const old=Date.now()-601000
  mock.docs.set('waiting',{_id:'waiting',updatedAt:old,status:'waiting'})
  room().updatedAt=old
  game().lastHumanAt=old
  const result=await act(0,'get')
  assert.equal(result.data.result.type,'aborted')
  await tick()
  assert.equal(mock.docs.get('waiting').endedReason,'idle')
  assert.equal(room().endedReason,'idle')
  assert.equal(game().status,'end')
})
test('近十分钟有人出牌时保留旧房间，客户端不能触发全局时钟',async t=>{
  const {game,tick,act,room}=await table(t)
  room().updatedAt=Date.now()-900000
  const g=game()
  await act(g.turn,'discard',{tileId:g.players[g.turn].hand[0].id})
  await tick()
  assert.equal(room().status,'playing')
  assert.notEqual((await act(0,undefined,{Type:'Timer',TriggerName:'friendRoomClock'})).code,0)
})
test('待打区空时流局，不会打出底牌',async t=>{
  const {game,tick}=await table(t,2)
  game().buildDeadline=1
  await tick()
  const seat=game().turn
  game().players[seat].queue=[]
  await tick()
  assert.equal(game().phase,'end')
  assert.equal(game().players[seat].hand.length,13)
})
test('所有役有示例牌，杠子折算为刻子后牌型成立',()=>{
  for (const y of YAKU) {
    if(scores[y.id]) continue
    const sets=groups(y.id)
    assert.ok(sets.length,y.id)
    if(y.id==='ryuukyokuMangan') continue
    const hand=sets.flatMap(a=>a.length===4 && new Set(a).size===1?a.slice(0,3):a)
    assert.ok(M.isWin(hand,0),y.id)
  }
})

test('瓦西子每类三明一暗，四份视图按发牌顺序展示，暗牌不传编号或红五信息',async t=>{
  const {game,act,mock}=await table(t,4,10,true)
  const g=game()
  const all=g.wall.concat(g.deadWall,...g.players.map(p=>p.hand))
  assert.equal(all.length,136)
  assert.equal(new Set(all.map(x=>x.id)).size,136)
  assert.equal(g.wall.length,69)
  for(let i=0;i<34;i++){
    assert.equal(all.filter(x=>x.t===i && x.hidden).length,1)
    assert.equal(all.filter(x=>x.t===i && !x.hidden).length,3)
  }
  for(const viewer of g.players){
    const v=(await act(viewer.seat,'get')).data
    assert.equal(v.settings.washizu,true)
    assert.equal(v.wall,undefined)
    assert.equal(v.deadWall,undefined)
    assert.deepEqual(mock.docs.get('v_clock_'+viewer.openid).view.players,v.players)
    for(const p of g.players) {
      const row=v.players[p.seat]
      if(p===viewer) assert.deepEqual(row.hand,p.hand)
      else {
        assert.equal(row.hand,undefined)
        assert.equal(row.drawnId,undefined)
        assert.deepEqual(row.visibleHand,p.hand.map(x=>x.hidden?null:{t:x.t,red:x.red}))
      }
    }
  }
})
test('瓦西子横拖可移动摸牌，顺序同步给其他座位，非法排列被拒绝且不续倒计时',async t=>{
  const {game,act}=await table(t,4,10,true)
  const {turn,players,autoDeadline,version}=game()
  const me=players[turn],ids=me.hand.map(x=>x.id).reverse()
  const next=(turn+1)%4
  for(const bad of [ids.slice(1),ids.slice(1).concat(ids[1]),ids.slice(1).concat(players[next].hand[0].id)]) {
    assert.equal((await act(turn,'reorder',{ids:bad,expectedVersion:version})).code,1)
  }
  const r=await act(turn,'reorder',{ids,expectedVersion:version})
  assert.equal(r.code,0,r.msg)
  assert.equal(game().autoDeadline,autoDeadline)
  assert.equal(r.data.players[turn].hand[0].id,me.drawnId)
  const view=(await act(next,'get')).data
  assert.deepEqual(view.players[turn].visibleHand,me.hand.slice().reverse().map(x=>x.hidden?null:{t:x.t,red:x.red}))
  assert.equal((await act(turn,'reorder',{ids,expectedVersion:version})).code,1)
  game().autoDeadline=Date.now()-1
  await act(next,'get')
  assert.equal(game().players[turn].discards[0].id,me.drawnId)
})
test('多人同时理牌不使有效出牌过期，重复出牌仍被拒绝',async t=>{
  const {game,act}=await table(t,4,10,true)
  const {players,turn,version}=game()
  const results=await Promise.all(players.map(p=>act(p.seat,'reorder',{ids:p.hand.map(t=>t.id).reverse(),expectedVersion:version})))
  results.forEach(r=>assert.equal(r.code,0,r.msg))
  const discard={expectedVersion:version,tileId:players[turn].drawnId}
  assert.equal((await act(turn,'discard',discard)).code,0)
  assert.equal((await act(turn,'discard',discard)).code,1)
  assert.equal(game().discardCount,1)
  assert.equal(game().wall.length,game().phase==='play'?68:69)
})
test('普通模式隐藏对手整手牌，不接受公开理牌，辅助操作不续期',async t=>{
  const {game,act}=await table(t)
  const {turn,players}=game()
  const p=players[turn],old=Date.now()-50000
  game().lastHumanAt=old
  const v=(await act(turn,'get')).data
  assert.equal(v.players[(turn+1)%4].visibleHand,undefined)
  assert.equal((await act(turn,'reorder',{expectedVersion:0,ids:p.hand.map(x=>x.id)})).code,1)
  const r=await act(turn,'discard',{assisted:true,trace:true,tileId:p.drawnId})
  assert.equal(r.code,0)
  assert.ok(r.timing.serverAt && r.timing.total>=r.timing.read)
  assert.equal(game().lastHumanAt,old)
})

test('瓦西子续摸从剩余池抽取，打出的牌进入公开牌河',async t=>{
  const random=t.mock.method(require('crypto'),'randomInt',n=>n-1)
  const {game,act}=await table(t,4,10,true)
  const g=game(),p=g.players[g.turn],tile=g.wall[g.wall.length-1]
  assert.equal(random.mock.calls.filter(c=>c.arguments[0]===4).length,34)
  const discard=p.hand.find(t=>t.hidden) || p.hand[0]
  const result=await act(g.turn,'discard',{tileId:discard.id})
  assert.equal(result.code,0,result.msg)
  for(const q of g.players) {
    if(game().phase!=='call') break
    const mine=(await act(q.seat,'get')).data.players[q.seat]
    if(mine.options) await act(q.seat,'pass')
  }
  const next=game().players[game().turn]
  assert.equal(next.drawnId,tile.id)
  assert.equal(random.mock.calls.at(-1).arguments[0],69)
  assert.equal(game().wall.length,68)
  const rival=(await act((g.turn+1)%4,'get')).data.players[g.turn]
  assert.equal(rival.discards[0].t,discard.t)
  assert.equal(rival.visibleHand.length,13)
})
