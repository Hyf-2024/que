const test = require('node:test')
const assert = require('node:assert/strict')
const {createCloudMock} = require('./helpers/mock-cloud')
const M = require('../cloudfunctions/game/mahjong')

function init(t,mode,players,washizu=false) {
  const mock=createCloudMock()
  t.after(mock.restore)
  const roomId='bot-test'
  mock.seedRoom(roomId,mode,players.map((p,seat)=>({...p,seat,nickname:p.openid})),{washizu,thinkTime:10})
  const read=()=>structuredClone(mock.docs.get('g_'+roomId))
  const write=g=>mock.docs.set('g_'+roomId,structuredClone(g))
  async function game(i,action,params={}) {
    const result=await mock.callAs('u'+i,{action,roomId,...params})
    assert.equal(result.code,0,action+' '+result.msg)
    return result.data
  }
  return {game,read,write,mock,roomId}
}
const bot=(id,difficulty='normal')=>({openid:'bot:'+id,isBot:true,difficulty})

test('不同难度的人机按规则鸣牌和防守，不能抢先覆盖真人荣和',async t=>{
  const {game,read:gameDoc,write,roomId}=init(t,4,[{openid:'u1'},bot(1),{openid:'u2'},bot(3)])
  const ref={roomId}
  await game(1,'init')
  const read=()=>({game:gameDoc()})
  const seed=read()
  const filler=[0,8,9,10,14,16,17,18,23,26,27,28,30]
  const tail=[11,12,13,20,21,22,5,6,15,15,31]
  const chi=[1,2,...tail]
  const kan=[31,31,31,11,12,13,20,21,22,5,6,15,28]
  const ron=[1,2,9,10,11,12,13,14,18,19,20,29,29]
  const added=[11,12,13,20,21,22,5,6,15,15,3]
  const fixed=({hand,offer,other=filler,last=filler,pon,settings={},minHan=0,threat=false,river=[],kanCount=0,difficulty="normal"})=>{
    const data=structuredClone(seed),g=data.game
    const wall=Array.from({length:136},(_,id)=>({id,t:Math.floor(id/4),red:false}))
    function take(t){
      const i=wall.findIndex(x=>x.t===t)
      assert.ok(i>=0,'too many copies of '+t)
      return wall.splice(i,1)[0]
    }
    const turn=offer===undefined?1:0
    Object.assign(g,{turn,dealer:0,kanCount,minHan,autoDeadline:0,autoSig:''})
    Object.assign(g.settings,settings)
    const [a,b,c,d]=g.players
    a.hand=filler.map(take)
    if(!turn) a.hand.push(take(offer))
    b.difficulty=difficulty
    b.hand=hand.map(take)
    if(pon!=null)b.melds=[{type:'pon',from:0,tiles:[pon,pon,pon].map(take)}]
    c.hand=other.map(take)
    c.riichi=threat
    c.discards=river.map(take)
    d.hand=last.map(take)
    for(const p of g.players) p.drawnId=p.seat===turn?p.hand.at(-1).id:null
    const ind=take(33)
    g.doraIndicators=[ind.t]
    g.deadWall=wall.splice(-13)
    g.deadWall.splice(4,0,ind)
    g.wall=wall
    write(data.game)
    return a.hand.at(-1).id
  }
  async function offer(params) {
    const tileId=fixed(params)
    const view=await game(1,'get',ref)
    return game(1,'discard',{roomId,tileId,expectedVersion:view.version})
  }
  async function step(){
    const v=await game(1,'get',ref)
    assert.equal(v.turn,1)
    const data=read()
    data.game.autoDeadline=Date.now()-1
    write(data.game)
    return game(1,'get',ref)
  }
  let v=await offer({offer:3,hand:chi})
  assert.equal(v.players[1].melds[0]?.type,'chi')
  assert.ok(v.players[0].discards[0].called)
  v=await step()
  assert.equal(v.players[1].discards[0].t,31)
  assert.ok(!v.players[1].riichi)
  for(const rule of [{settings:{fantaan:false}},{minHan:4}]){
    v=await offer({offer:3,hand:chi,...rule})
    assert.equal(v.players[1].melds.length,0)
  }
  v=await offer({offer:31,hand:[31,31,...tail.slice(0,-1),28]})
  assert.equal(v.players[1].melds[0]?.type,'pon')
  v=await offer({offer:31,hand:kan})
  assert.equal(v.players[1].melds[0]?.type,'kan')
  assert.equal(v.doraIndicators.length,2)
  assert.ok(read().game.players[1].rinshan)
  fixed({hand:[...kan,31]})
  v=await step()
  assert.equal(v.players[1].melds[0]?.type,'ankan')
  assert.equal(v.doraIndicators.length,2)
  fixed({hand:[...kan,31],kanCount:4})
  v=await step()
  assert.equal(v.players[1].melds.length,0)
  fixed({hand:added,pon:3})
  v=await step()
  assert.equal(v.players[1].melds[0]?.type,'kakan')
  assert.equal(v.doraIndicators.length,2)

  // 真人可抢人机补杠。有人能荣和时，人机不能提前吃掉牌。
  fixed({hand:added,pon:3,other:ron})
  v=await step()
  assert.equal(v.phase,'call')
  assert.equal(v.doraIndicators.length,1)
  v=await game(2,'call',{roomId,expectedVersion:v.version,type:'ron'})
  assert.equal(v.result.winnerSeat,2)
  assert.ok(v.result.yaku.some(y=>y.name==='抢杠'))
  const winning=[1,2,32,32,32,12,13,14,18,19,20,29,29]
  v=await offer({offer:3,hand:chi,other:winning})
  assert.equal(v.phase,'call')
  v=await game(2,'call',{roomId,expectedVersion:v.version,type:'ron'})
  assert.equal(v.result.winnerSeat,2)
  assert.equal(v.players[1].melds.length,0)

  // 同一张牌可吃可碰，碰优先。立直对手打过的牌是现物。
  v=await offer({offer:3,hand:chi,last:[3,3,...tail.slice(0,-1),28]})
  assert.equal(v.players[3].melds[0]?.type,'pon')
  assert.equal(v.players[1].melds.length,0)
  for(const difficulty of ['easy','normal','hard']){
    fixed({hand:[0,2,4,6,8,10,12,14,16,18,20,24,28,30],threat:true,river:[4],difficulty})
    v=await step()
    assert.equal(v.players[1].difficulty,difficulty)
    const discarded=v.players[1].discards[0].t
    if(difficulty==='easy')assert.notEqual(discarded,4)
    else assert.equal(discarded,4)
  }
})

for (const [mode,washizu] of [[2,false],[3,false],[4,false],[4,true]]) {
  test('一位真人和人机可打完一局，推送只发真人 '+mode+(washizu?' 瓦西子':''), async t=>{
    const players=[{openid:'u1'},bot(1,'hard'),bot(2,'easy'),bot(3)].slice(0,mode)
    const {game,read,write,mock}=init(t,mode,players,washizu)
    let v=await game(1,'init')
    for (let i=1;i<mode;i++){
      assert.ok(v.players[i].isBot)
      assert.equal(v.players[i].difficulty,players[i].difficulty)
      assert.equal(v.players[i].hand,undefined)
      assert.equal(v.players[i].pool,undefined)
    }
    if (mode===2) {
      assert.equal(v.phase,'build')
      assert.ok(v.players[1].buildDone)
      assert.ok(M.isTenpai(read().players[1].hand,[]))
      const tiles=M.pickTenpai(v.players[0].pool)
      assert.ok(tiles)
      v=await game(1,'build',{tiles:tiles.map(x=>x.id),expectedVersion:v.version})
    }
    for(let step=0;step<260 && v.phase!=='end';step++){
      const g=read()
      if (v.phase==='call'){
        // 人机已当场表态，只有真人有资格响应时才会等待。
        assert.ok(v.players[0].options)
        v=await game(1,'pass',{expectedVersion:v.version})
      } else if (v.turn===0) {
        const p=v.players[0]
        v=await game(1,'discard',{tileId:mode===2?p.queue[0].id:p.drawnId,expectedVersion:v.version})
      } else {
        // 首次发牌前已记录 updatedAt，计时从发牌完成才开始。
        assert.ok(g.autoDeadline>0 && g.autoDeadline<=Date.now()+500)
        g.autoDeadline=Date.now()-1
        write(g)
        v=await game(1,'get')
        assert.equal(read().lastHumanAt,g.lastHumanAt)
        assert.ok(v.phase==='end'||v.discardCount>g.discardCount||v.doraIndicators.length>g.doraIndicators.length||v.chankan)
      }
    }
    assert.equal(v.phase,'end')
    assert.deepEqual([...mock.docs.keys()].filter(k=>k.startsWith('v_')),['v_bot-test_u1'])
  })
}
