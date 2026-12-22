const test = require('node:test')
const assert = require('node:assert/strict')
const { createCloudMock } = require('./helpers/mock-cloud')
const M = require('../cloudfunctions/game/mahjong')
const { YAKU } = require('../miniprogram/utils/yaku')
const { groups, scores } = require('../miniprogram/utils/examples')

async function table(t, mode=4, thinkTime=3) {
  const mock = createCloudMock()
  t.after(mock.restore)
  const roomId = 'clock'
  const players = Array.from({length: mode}, (_,i)=>({openid:'p'+i}))
  mock.seedRoom(roomId,mode,players,{thinkTime})
  const act = (i,action,data={})=>mock.callAs('p'+i,{roomId,action,...data})
  const tick = ()=>mock.callAs('',{Type:'Timer',TriggerName:'friendRoomClock'})
  assert.equal((await act(0,'init')).code,0)
  return {act,tick,room:()=>mock.docs.get(roomId),game:()=>mock.docs.get('g_clock'),mock}
}
for(const sec of [3,5,10]) test('按设置限时 '+sec+' 秒，超时点击不会重复打牌',async t=>{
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
