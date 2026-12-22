import assert from 'node:assert/strict'

import {readFileSync} from 'node:fs'
import vm from 'node:vm'

function compareShanten() {
  const load=(name,require)=>{
    const module={exports:{}}
    const source=readFileSync('server/game/'+name+'.js','utf8')
    vm.runInNewContext(source,{module,require})
    return module.exports
  }
  const M=load('mahjong')
  const {makeShanten}=load('bot',()=>M)
  const fast=makeShanten()
  let seed=73561
  const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
  const check=(types,count)=>assert.equal(fast(types,count),M.shantenOf(types,count),types.join(','))
  check([0,8,9,17,18,26,27,28,29,30,31,32,33,33],0)
  check([0,0,1,1,2,2,3,3,4,4,5,5,6,6],0)
  check([0,0,0,0,1,2,3,4,5,6,7,7,8],0)
  for(let i=0;i<1000;i++){
    const open=i%5, n=13-3*open+(i%2)
    const wall=M.buildWall(i%3===0?3:4,true,rnd)
    check(M.typesOf(wall.slice(0,n)),open)
  }
  console.log('Shanten comparison PASS (1003 hands)')
}
compareShanten()

// 直接通过对局接口出牌，固定牌例只写入内存测试库。所有牌都从同一副 136 张牌分配。
export async function botCases(room,game,sql) {
  const {roomId}=await room(1,'create',{mode:4,settings:{thinkTime:40}})
  const ref={roomId}
  await room(1,'addBot',{roomId,seat:1})
  await room(2,'join',ref)
  await room(2,'ready',{...ref,ready:true})
  await room(1,'addBot',{roomId,seat:3})
  await room(1,'start',ref)
  await game(1,'init',ref)
  const read=()=>JSON.parse(sql.prepare('SELECT payload FROM tables_live WHERE id=?').get(roomId).payload)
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
    sql.prepare('UPDATE tables_live SET payload=? WHERE id=?').run(JSON.stringify(data),roomId)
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
    sql.prepare('UPDATE tables_live SET payload=? WHERE id=?').run(JSON.stringify(data),roomId)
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
  console.log('Bot calls, priority, chankan, yaku and defense PASS')
}
