const test=require('node:test')
const assert=require('node:assert/strict')
const S=require('../cloudfunctions/game/skills')
const {remaining}=require('../miniprogram/utils/suggest')
const {start,pick,swap,tiles}=require('./helpers/skill-room')
const ring=(i,d=1)=>(i+d)%4
const menu=(g,p,id)=>S.menu(g,p).items.find(x=>x.id===id)
test('燕返在摸前取回红牌，历史留河，明示不重复计数，跳摸不触海底或岭上',async t=>{
  const {E,g,p,q}=await start(t,[pick,swap,pick,swap])
  const red={id:777,t:4,red:true}
  p.hand=p.hand.slice(0,13)
  p.drawnId=null
  p.discards=[...tiles([2,3],711),red,{id:730,t:2,called:true}]
  p.tempFuriten=true
  g.wall=[g.wall[0]]
  const last=g.wall[0],dead=g.deadWall.slice()
  g.turn=ring(p.seat,3)
  E.advanceTurn(g)
  assert.equal(g.phase,'before')
  assert.equal(E.publicView(g,p.openid).players[p.seat].hand.length,13)
  assert.deepEqual(S.menu(g,p).recent,[1,2])
  for(const river of [0,3,-1,4])assert(!E.useSkill(g,p,{id:'swallow',river}))
  assert(E.useSkill(g,p,{id:'swallow',river:2}))
  assert.equal(p.magic.energy,2900)
  assert.equal(g.wall[0],last)
  assert.deepEqual(g.deadWall,dead)
  assert.equal(p.drawnId,null)
  assert(p.tempFuriten && p.discards[2].returned && p.hand.includes(red))
  assert.equal(E.tsumoCheck(g,p),null)
  assert(E.applyKan(g,p,{action:'ankan',tileType:4}))
  assert(E.applyDiscard(g,p.seat,red.id,true))
  assert(!E.useSkill(g,p,{id:'seal',ids:[red.id]}))
  const v=E.publicView(g,q.openid),shown=v.players[p.seat].shown
  assert.deepEqual(shown,{slot:13,t:4,red:true})
  assert(!v.skills.targets.find(x=>x.seat===p.seat).slots.includes(13))
  assert.equal(remaining(v,v.players[q.seat])[4],Math.max(0,3-q.hand.filter(t=>t.t===4).length-g.doraIndicators.filter(x=>x===4).length))
  assert.equal(E.applyDiscard(g,p.seat,red.id,false),null)
  assert(!S.exposed(p))
  assert.equal(p.discards.at(-1).id,red.id)
  assert.equal(p.discards[2].id,undefined)
  assert.equal(g.rinshanUsed,0)
})
test('摸前可以放弃或超时，不重复摸牌，立直、锁定、无活牌、近三张全无效均不可燕返',async t=>{
  for(const skip of [false,true]){
    const {E,g,p,call,read}=await start(t)
    p.discards=[...tiles([10,11,12,13],614)]
    for(const d of p.discards.slice(-3))d.called=true
    assert(!S.before(g,p))
    p.discards.at(-1).called=false
    p.riichi=true;assert(!S.before(g,p));p.riichi=false
    p.magic.lock=2;assert(!S.before(g,p));p.magic.lock=0
    assert(!S.before({...g,wall:[]},p))
    p.hand.pop();p.drawnId=null;g.turn=ring(p.seat,3)
    E.advanceTurn(g);E.maybeAutoAct(g)
    const top=g.wall[0].id,version=g.version
    if(skip)g.autoDeadline=1
    const r=await call(p.seat,skip?'get':'draw')
    assert.equal(r.data.phase,'play')
    assert.equal(read().players[p.seat].drawnId,top)
    assert.equal(read().players[p.seat].magic.spent,0)
    assert.equal((await call(p.seat,'draw',{expectedVersion:version})).code,1)
  }
})
test('人机决策看不到未查暗牌、暗市报价和牌山，已购听潮只给本人',async t=>{
  const {g,p,q,E}=await start(t)
  const B=require('../cloudfunctions/game/bot'),original=B.strategy
  t.after(()=>{B.strategy=original})
  const inputs=[]
  B.strategy=(player,table)=>{
    inputs.push(structuredClone({player,table}))
    return original(player,table)
  }
  const a=E.botStrategy(g,p).skill()
  const forecast=g.wall[3]
  ;[g.wall[3],q.hand[3]]=[q.hand[3],g.wall[3]]
  q.magic.offer=q.hand[0].id
  q.magic.tide={t:23,red:false}
  assert.deepEqual(E.botStrategy(g,p).skill(),a)
  assert.deepEqual(inputs[0],inputs[1])
  assert(!inputs[0].table.opponents.some(o=>o.hand || o.loadout || o.poolIds || o.magic))
  ;[g.wall[3],q.hand[3]]=[q.hand[3],g.wall[3]]
  delete q.magic.offer
  assert(E.useSkill(g,p,{id:'tide'}))
  E.botStrategy(g,p)
  assert.deepEqual(inputs[2].table.skills.tide,{t:forecast.t,red:!!forecast.red})
  assert.equal(E.publicView(g,q.openid).skills.tide.t,23)
})
test('听潮只给本人快照，改变牌序不更新，不从王牌补位，断线和牌谱不见他家预测',async t=>{
  const {g,p,q,call,read,E}=await start(t)
  const top={...g.wall[3]},version=g.version
  const [a,b]=await Promise.all([1,2].map(()=>call(p.seat,'skill',{id:'tide',expectedVersion:version})))
  assert.equal([a,b].filter(r=>!r.code).length,1)
  const r=read(),player=r.players[p.seat]
  assert.equal(player.magic.spent,1300)
  r.wall.shift()
  const v=(await call(p.seat,'init')).data
  assert.deepEqual(v.skills.tide,{t:top.t,red:!!top.red})
  const other=(await call(q.seat,'get')).data
  assert.equal(other.skills.tide,null)
  assert(!other.players[p.seat].magic.tide)
  assert(!('tile' in other.log.at(-1)))
  assert(!('tide' in r.record.at(-1)))
  r.turn=ring(p.seat,3);player.drawnId=null;player.hand.pop()
  E.advanceTurn(r)
  assert(!player.magic.tide)
  r.wall.length=3;player.magic.uses={}
  assert(!E.useSkill(r,player,{id:'tide'}))
  r.wall.push(top);player.magic.pact=1
  assert(!E.useSkill(r,player,{id:'tide'}))
  player.magic.pact=0
  assert(E.useSkill(r,player,{id:'tide'}))
  E.settle(r,'ryuukyoku',[])
  for(const seat of [p,q])assert(!E.publicView(r,seat.openid).skills.tide)
})
test('借东风只可指定下家或对家，过牌后到摸牌前失效，燕返也不延长',async t=>{
  const {g,p,E}=await start(t)
  for(const d of [0,3,9])assert(!E.useSkill(g,p,{id:'wind',target:d===9?9:ring(p.seat,d)}))
  const target=ring(p.seat,2)
  assert(E.useSkill(g,p,{id:'wind',target}))
  assert.equal(E.publicView(g,g.players[target].openid).players[p.seat].magic.wind,target)
  p.hand=tiles([1,2,6,7,8,9,10,11,14,16,17,27,31],200)
  p.drawnId=null
  const discard={tile:{t:0,id:600},seat:target}
  assert(E.callOptions(g,discard,false)[p.seat].chi)
  assert(!E.callOptions(g,{...discard,seat:ring(p.seat)},false)[p.seat]?.chi)
  p.discards=[{t:29,id:601}]
  g.turn=ring(p.seat,3)
  E.advanceTurn(g)
  assert.equal(g.phase,'before')
  assert.equal(p.magic.wind,undefined)
  assert.equal(p.magic.spent,1400)
  assert(!E.callOptions(g,discard,false)[p.seat]?.chi)
})
for(const kind of ['chi','pon','kan','pass'])test('借吃先响应，普通 '+kind+' 后响应仍按优先级裁定',async t=>{
  const {g,p,q,call,read,E}=await start(t)
  const other=g.players[ring(p.seat,2)]
  p.hand=tiles([1,2,7,8,9,10,13,19,20,21,26,27,31],300)
  p.drawnId=null;p.magic.wind=q.seat
  other.hand=tiles((kind==='pon'||kind==='kan'?[0,0,0]:[1,2,4]).concat([7,8,11,12,19,20,21,26,27,31]),400)
  g.players[ring(p.seat,3)].hand=tiles([7,8,9,10,11,12,19,20,21,24,26,27,31],500)
  q.hand=tiles([0,4,7,8,9,10,13,17,20,21,23,26,27,31],600)
  q.drawnId=600;g.turn=q.seat
  assert.equal(E.applyDiscard(g,q.seat,600,false),null)
  g.callWindow.showUntil=0;E.maybeAutoAct(g)
  const early=await call(p.seat,'call',{type:'chi',ids:[300,301]})
  assert.equal(early.code,0,early.msg)
  assert.equal(read().phase,'call')
  const late=await call(other.seat,kind==='pass'?'pass':'call',{type:kind,ids:kind==='kan'?[400,401,402]:[400,401]})
  assert.equal(late.code,0,late.msg)
  const winner=kind==='pass'?p.seat:other.seat
  assert.equal(read().turn,winner)
  const after=read().players[winner]
  assert.equal(after.melds[0].type,kind==='pass'?'chi':kind)
  if(winner===p.seat)assert(!after.magic.wind && after.magic.borrowed && after.drawnId==null)
})
test('两家同时借吃，按弃牌后较近者优先，先到的远家不得抢走',async t=>{
  const {g,p,q,E,call,read}=await start(t)
  const near=g.players[ring(q.seat,2)],next=g.players[ring(q.seat)]
  p.hand=tiles([1,2,7,8,9,10,13,19,20,21,26,27,31],300)
  p.drawnId=null;p.magic.wind=q.seat
  near.hand=tiles([1,2,7,8,9,10,13,19,20,21,26,27,31],400)
  near.magic.wind=q.seat
  next.hand=tiles([7,8,9,10,11,12,19,20,21,24,26,27,31],500)
  q.hand=tiles([0,4,7,8,9,10,13,17,20,21,23,26,27,31],600)
  q.drawnId=600;g.turn=q.seat
  assert.equal(E.applyDiscard(g,q.seat,600,false),null)
  g.callWindow.showUntil=0;E.maybeAutoAct(g)
  assert.equal((await call(p.seat,'call',{type:'chi',ids:[300,301]})).code,0)
  assert.equal(read().phase,'call')
  assert.equal((await call(near.seat,'call',{type:'chi',ids:[400,401]})).code,0)
  assert.equal(read().turn,near.seat)
  assert(read().players[near.seat].magic.borrowed)
  assert.equal(read().players[p.seat].magic.wind,q.seat)
})
const readyHand=[0,1,2,9,10,11,18,19,20,31,31,31,32]
function danger(g,p,q){
  p.hand=tiles([32,28,3,4,5,9,10,11,21,22,23,24,25,29],100)
  p.drawnId=113
  q.hand=tiles(readyHand,200)
  for(const r of g.players)if(r!==p && r!==q)r.hand=tiles([1,2,7,8,9,10,13,19,20,21,26,27,31],r.seat*100+600)
}
test('暗市成交不占首巡，6500 预算下重铸一张后不够燕返或金蝉',async t=>{
  const ids=['market','reforge','swallow','scout','cicada']
  const {E,g,read,call}=await start(t,ids)
  for(const p of g.players)assert.equal((await call(p.seat,'market',{tileId:p.hand[0].id})).code,0)
  const game=read(),me=game.players[game.dealer]
  assert.equal(me.magic.energy,5700)
  assert(E.useSkill(game,me,{id:'reforge',ids:[me.hand[0].id]}))
  assert.equal(me.magic.energy,2100)
  assert(!E.useSkill(game,me,{id:'scout',target:ring(me.seat),slot:0}))
  me.discards.push(me.hand.pop())
  game.turn=ring(me.seat,3)
  E.advanceTurn(game)
  assert.equal(game.phase,'play')
  assert.equal(menu(game,me,'cicada').reason,'还差 1900')
  assert(!E.useSkill(game,me,{id:'cicada',ids:me.hand.slice(0,2).map(x=>x.id)}))
  assert.equal(me.magic.spent,4400)
})
test('封鸣同时挡住正常吃与借东风，下一张不受影响',async t=>{
  const {g,p,q,E}=await start(t)
  const other=g.players[ring(p.seat,2)]
  other.magic.wind=p.seat
  for(const r of g.players)r.hand=tiles([1,2,7,8,9,10,13,19,20,21,26,27,31],100*r.seat)
  const tile={t:0,id:999}
  p.hand.push(tile);p.drawnId=tile.id
  const offer=()=>E.callOptions(g,{tile,seat:p.seat},false)
  assert(offer()[q.seat].chi && offer()[other.seat].chi)
  g.settings.uniformTurns=true
  assert(E.useSkill(g,p,{id:'seal',ids:[tile.id]}))
  assert.deepEqual(g.callWindow.eligible,{})
  assert(offer()[q.seat].chi && offer()[other.seat].chi)
})
test('封鸣只封这张，碰杠不可选，仍可荣和',async t=>{
  const {g,p,q,E}=await start(t)
  danger(g,p,q)
  const third=g.players[ring(p.seat,2)]
  third.magic.wind=p.seat
  third.hand=tiles([32,32,32,8,9,10,13,19,20,21,26,27,31],400)
  assert(E.callOptions(g,{seat:p.seat,tile:p.hand[0]},false)[third.seat].kan)
  assert(!E.useSkill(g,p,{id:'seal',ids:[9999]}))
  assert(E.useSkill(g,p,{id:'seal',ids:[100]}))
  assert.deepEqual(g.callWindow.eligible,{[q.seat]:{ron:true}})
  assert.equal(g.lastDiscard.tile.id,100)
  assert.equal(p.magic.spent,1200)
  assert(E.callOptions(g,g.lastDiscard,false)[third.seat].pon)
})
test('金蝉主牌有合法荣和则只出备牌，备牌也能放铳，不会制造振听或公开威胁',async t=>{
  const {E,call,g,p,q,read}=await start(t,pick,{economy:'B'})
  danger(g,p,q)
  const another=g.players[ring(p.seat,2)]
  another.hand=tiles(readyHand.slice(0,-1).concat(28),400)
  for(const ids of [[100,100],[999,100],[100],null]){
    assert(!E.useSkill(g,p,{id:'cicada',ids}))
    assert.equal(p.score,40000)
    assert(!p.cicadaUsed)
  }
  p.forbidden=[28]
  assert(!E.useSkill(g,p,{id:'cicada',ids:[100,101]}))
  p.forbidden=[]
  const requests=await Promise.all([0,1].map(()=>call(p.seat,'skill',{id:'cicada',ids:[100,101],expectedVersion:g.version})))
  assert.equal(requests.filter(r=>!r.code).length,1)
  const after=read(),owner=after.players[p.seat]
  assert.equal(owner.score,40000-S.direct.cicada)
  assert.deepEqual(owner.discards.map(t=>t.id),[101])
  assert(!after.players[q.seat].tempFuriten)
  assert(after.callWindow.eligible[another.seat].ron)
  const view=E.publicView(after,q.openid)
  assert(!view.players[p.seat].hand)
  const skill=view.log.find(e=>e.skill==='cicada')
  assert.deepEqual(Object.keys(skill).sort(),['at','cost','name','seat','seq','skill','type'])
  assert(!JSON.stringify(view.log).includes('ids'))
  after.phase='end';after.result={type:'ryuukyoku',abortive:true}
  assert(E.nextRound(after))
  assert.equal(menu(after,owner,'cicada').reason,'半庄已用')
  assert.deepEqual(owner.loadout,pick)
})
for(const rule of ['furiten','tempFuriten','minHan','suspended'])test('金蝉真实校验 '+rule+' 不构成威胁时打主牌',async t=>{
  const {E,g,p,q}=await start(t)
  danger(g,p,q)
  assert(E.ronCheck(g,q,p.hand[0]))
  if(rule==='minHan')g.minHan=30
  else if(rule==='suspended')q.magic.suspended=true
  else q[rule]=true
  assert(!E.ronCheck(g,q,p.hand[0]))
  assert(E.useSkill(g,p,{id:'cicada',ids:[100,101]}))
  assert.equal(p.discards[0].id,100)
  assert.equal(p.magic.energy,2500)
})
