const test=require('node:test')
const assert=require('node:assert/strict')
const {createCloudMock}=require('./helpers/mock-cloud')
const Skills=require('../cloudfunctions/game/skills')
const Bot=require('../cloudfunctions/game/bot')

const roster=Array.from({length:4},(_,i)=>({openid:'u'+i,nickname:'P'+i}))
const tiles=(ts,start=0)=>ts.map((t,i)=>({id:start+i,t}))
async function setup(t,players=roster,settings={}){
  const db=createCloudMock()
  t.after(db.restore)
  db.seedRoom('r',4,players,{skill:true,kuikae:true,thinkTime:30,...settings})
  const read=()=>db.docs.get('g_r')
  const call=(seat,action,data={})=>db.callAs('u'+seat,{roomId:'r',action,expectedVersion:read()?.version,...data})
  const init=await call(0,'init')
  assert.equal(init.code,0,init.msg)
  const g=read(),p=g.players[g.turn],q=g.players[(g.turn+1)%4]
  return {g,p,q,E:db.simulation,read,call,db,view:init.data}
}
test('四人试行设置和普通、三人、瓦西子互斥，房间用户无法覆盖数值',async t=>{
  const mock=createCloudMock()
  t.after(mock.restore)
  for(const [mode,settings,skill] of [[4,{},false],[3,{skill:true},false],[4,{skill:true,washizu:true},false],[4,{skill:true,wind:99999},true]]){
    const {data}=await mock.callRoomAs('u0',{action:'create',mode,settings})
    const room=mock.docs.get(data.roomId)
    assert.equal(!!room.settings.skill,skill)
    assert.equal(room.settings.wind,undefined)
  }
})
test('共享池校验身份、版本、断线、非法参数、重复提交，动作不重置倒计时',async t=>{
  const {g,p,q,read,call,view,db}=await setup(t)
  assert.equal(view.phase,'play')
  assert.equal(view.skills.items.length,5)
  const op={id:'scout',target:q.seat,slot:0,expectedVersion:g.version}
  assert.equal((await call(p.seat,'pickSkill',{id:'shield'})).code,1)
  assert.equal((await db.callAs('visitor',{action:'skill',roomId:'r',...op})).code,1)
  assert.equal((await call(q.seat,'skill',op)).code,1)
  for(const bad of [{slot:99},{slot:-1},{slot:0.1},{target:p.seat},{id:'constructor'},{id:'shield'},{expectedVersion:null}]){
    assert.equal((await call(p.seat,'skill',{...op,...bad})).code,1)
  }
  p.away=true
  assert.equal((await call(p.seat,'skill',op)).code,1)
  p.away=false
  const due=g.autoDeadline
  assert.equal(read().players[p.seat].magic.spent,0)
  const results=await Promise.all([call(p.seat,'skill',op),call(p.seat,'skill',op)])
  assert.equal(results.filter(x=>x.code===0).length,1)
  assert.equal(read().autoDeadline,due)
  assert.equal(read().players[p.seat].magic.spent,Skills.tuned.scout)
  assert.equal((await call(p.seat,'skill',{...op,expectedVersion:read().version,slot:1})).code,1)
  assert.equal((await call(p.seat,'get')).data.skills.marks.length,1)
})
test('超时自动行动，不提交客户端选牌，不扣款',async t=>{
  const {g,p,q,call,read}=await setup(t)
  g.autoDeadline=1
  await call(p.seat,'skill',{id:'scout',target:q.seat,slot:0})
  assert.equal(read().players[p.seat].magic.spent,0)
  assert(read().phase==='end'||read().discardCount>=1)
})
test('侦察绑定实体，重排不串牌，离手后失效，重铸暗弃不出现在他家视图或牌谱',async t=>{
  const {g,p,q,E}=await setup(t)
  const old=q.hand[0]
  assert(E.useSkill(g,p,{id:'scout',target:q.seat,slot:0}))
  q.hand.reverse()
  const mine=E.publicView(g,p.openid), other=E.publicView(g,q.openid)
  assert.deepEqual(mine.skills.marks,[{target:q.seat,slot:q.hand.length-1,t:old.t,red:!!old.red}])
  assert.equal(other.skills.marks.length,0)
  assert(!mine.players[q.seat].hand && !mine.wall && !other.buried)
  assert(!('slot' in other.log.at(-1)) && !('target' in other.log.at(-1)))
  p.magic.acted=false
  assert(!E.useSkill(g,p,{id:'scout',target:q.seat,slot:q.hand.length-1}))
  const seen=p.magic.seen
  p.magic.seen=q.hand.map(x=>({target:q.seat,id:x.id}))
  assert.equal(Skills.menu(g,p).targets.find(x=>x.seat===q.seat).slots.length,0)
  p.magic.seen=seen
  E.advanceTurn(g)
  assert(E.useSkill(g,q,{id:'reforge',ids:[old.id]}))
  assert.deepEqual(g.buried,[old])
  assert.deepEqual(p.magic.seen,[])
  q.hand.push(old)
  assert.deepEqual(Skills.known(g,p),[])
  q.hand.pop()
  g.phase='end'
  const event=E.publicView(g,p.openid).replay.at(-1)
  assert.deepEqual(event,{kind:'skill',seat:q.seat,name:'重铸'})
})
test('AI 不接触牌山、他家暗手、里宝及侦察实体 ID，置换未知牌不影响决策',async t=>{
  const {g,p,q,E}=await setup(t)
  assert(E.useSkill(g,p,{id:'scout',target:q.seat,slot:0}))
  p.magic.acted=false
  const old=Bot.strategy, snapshot=[]
  Bot.strategy=(own,table)=>{
    snapshot.push(JSON.stringify([own,table]))
    assert(!own.magic.seen && !table.wall && !table.uraIndicators && !table.deadWall)
    for(const o of table.opponents)assert(!o.hand && !o.magic)
    return old(own,table)
  }
  t.after(()=>{Bot.strategy=old})
  const a=E.botStrategy(g,p)
  ;[q.hand[1],g.wall[1]]=[g.wall[1],q.hand[1]]
  g.deadWall.reverse()
  g.uraIndicators=[32]
  const b=E.botStrategy(g,p)
  assert.equal(snapshot[0],snapshot[1])
  assert.deepEqual(a.skill(),b.skill())
  assert.deepEqual(a.discard(),b.discard())
})
test('原价与两种经济防透支，重铸按顺序补牌，不入河、不开窗、不振听、本巡禁和禁杠',async t=>{
  const {g,p,E}=await setup(t,roster,{economy:'B',initialPoints:1})
  assert.equal(p.score,40000)
  assert.equal(g.settings.rounds,'south')
  assert.deepEqual(Skills.original.reforge,[1500,3500,6000])
  g.settings.original=true
  const ids=p.hand.slice(0,3).map(x=>x.id),op={id:'reforge',ids}
  for(const bad of [[],[ids[0],ids[0]],[-1],ids.concat(p.hand[3].id),'str']){
    assert(!E.useSkill(g,p,{...op,ids:bad}))
  }
  g.wall=g.wall.slice(0,2)
  assert(!E.useSkill(g,p,op))
  g.wall.push({t:3,id:777})
  const next=g.wall.slice()
  p.score=5999
  assert(!E.useSkill(g,p,op))
  p.score=6000
  assert(E.useSkill(g,p,op))
  assert.equal(p.score,0)
  assert.deepEqual(p.hand.slice(-3),next)
  assert(!p.furiten && !p.discards.length && !g.callWindow && !g.wall.length)
  assert(!E.tsumoCheck(g,p))
  assert(E.applyKan(g,p,{action:'ankan',tileType:0}))
  assert(E.applyDiscard(g,p.seat,p.hand[0].id,true))
  assert(!E.applyDiscard(g,p.seat,p.hand[0].id,false))
})
test('回溯排除被鸣及宣言牌，历史新牌无响应，旧振听保留到下次正常摸牌',async t=>{
  const {g,p,E}=await setup(t)
  const wait=[0,1,2,3,4,5,11,12,13,23,24,25,31]
  p.hand=tiles([...wait,32])
  p.drawnId=13
  p.discards=[{t:31,id:42},{t:32,id:43,called:true},{t:33,id:44,riichi:true}]
  const op={id:'rollback',river:0,tileId:13}
  p.riichi=true
  assert(!E.useSkill(g,p,op))
  p.riichi=false
  for(const river of [1,2,-1,3])assert(!E.useSkill(g,p,{...op,river}))
  assert(E.useSkill(g,p,op))
  assert.equal(p.hand.at(-1).id,42)
  assert.equal(p.discards[0].t,32)
  assert.equal(g.phase,'play')
  assert.equal(g.callWindow,null)
  assert(p.magic.suspended)
  assert(!E.applyDiscard(g,p.seat,42,false))
  assert(!E.ronCheck(g,p,{t:31}))
  Skills.draw(g,p)
  assert(!p.magic.suspended)
  assert(!Skills.activate(g,p,op))
})
test('回溯替换牌计入舍牌振听，不能利用换牌消除新振听',async t=>{
  const {g,p,E}=await setup(t)
  p.hand=tiles([0,1,2,3,4,5,11,12,13,23,24,25,31,31])
  p.drawnId=13;p.discards=[{t:30,id:42}]
  assert(E.useSkill(g,p,{id:'rollback',river:0,tileId:13}))
  assert(!E.applyDiscard(g,p.seat,42,false))
  assert(p.furiten)
})
test('立直契约从下次摸牌起，真实杠先消耗并翻指示，第四格耗尽后恢复活牌',async t=>{
  const {g,p,q,E}=await setup(t)
  const op={id:'pact'}
  assert(!E.useSkill(g,p,op))
  p.riichi=true
  const dead=g.deadWall.slice(), count=g.wall.length
  assert(E.useSkill(g,p,op))
  assert(!p.magic.contractDraw)
  g.turn=q.seat
  q.hand=tiles([0,0,0,0,1,2,3,4,5,6,7,8,9,10],200)
  q.drawnId=200
  assert.equal(E.applyKan(g,q,{action:'ankan',tileType:0}),null)
  assert.equal(q.drawnId,dead[0].id)
  assert.equal(g.kanCount,1)
  assert.deepEqual(g.doraIndicators,[dead[4].t,dead[6].t])
  assert.deepEqual(g.uraIndicators,[dead[5].t,dead[7].t])
  assert(!E.useSkill(g,q,{id:'scout',target:p.seat,slot:0}))
  for(let i=1;i<4;i++)assert.equal(Skills.draw(g,p).id,dead[i].id)
  assert.equal(g.wall.length,count-4)
  assert.equal(g.rinshanUsed,4)
  assert.equal(p.magic.pact,0)
  assert(p.magic.contractDraw)
  assert.deepEqual(g.deadWall.slice(4),dead.slice(4))
  const first=g.wall[0]
  assert.equal(Skills.draw(g,p),first)
  assert(!p.magic.contractDraw)
  assert(E.applyKan(g,q,{action:'ankan',tileType:0}))
})
test('契约仅给立直改摸自摸加一番，真实和牌计分生效',async t=>{
  const {g,p,E}=await setup(t)
  p.hand=tiles([0,1,2,3,4,5,11,12,13,23,24,25,31,31])
  p.drawnId=13;p.riichi=true;p.discards=[{id:80,t:9}];g.discardCount=6
  const normal=E.tsumoCheck(g,p)
  p.magic.contractDraw=true
  const extra=E.tsumoCheck(g,p)
  assert.equal(extra.han,normal.han+1)
  assert(extra.yaku.some(x=>x.name==='岭上契约'))
  assert(!extra.yaku.some(x=>x.name==='岭上开花'))
})
test('强锁巡数、半庄用量、解除后重置，不能借技能绕过摸切',async t=>{
  const {g,p,q,E}=await setup(t,roster,{rescue:true})
  const op={id:'lock',target:q.seat}
  assert(!E.useSkill(g,p,op))
  p.magic.draws++
  q.riichi=true
  assert(!E.useSkill(g,p,op))
  q.riichi=false
  assert(E.useSkill(g,p,op))
  assert(q.magic.lock && p.lockUsed && !q.riichi && !q.ippatsu && q.score===25000)
  E.advanceTurn(g)
  assert(!E.useSkill(g,q,{id:'reforge',ids:[q.drawnId]}))
  assert(!E.useSkill(g,q,{id:'rollback',river:0,tileId:q.drawnId}))
  assert(E.applyDiscard(g,q.seat,q.hand[0].id,false))
  assert(E.applyDiscard(g,q.seat,q.drawnId,true))
  assert(E.useSkill(g,q,{id:'rescue'}))
  assert.equal(q.magic.lock,1)
  assert(!E.applyDiscard(g,q.seat,q.drawnId,false))
  assert(!q.magic.lock)
  E.dealRound(g)
  assert(!p.magic.acted && !q.magic.victim && !q.magic.lock && p.lockUsed)
  assert.equal(p.magic.energy,Skills.tuned.budget)
  assert.equal(Skills.menu(g,p).items.find(it=>it.id==='lock').left,0)
})
test('强锁允许有役荣和、自摸和摸成暗杠，不许碰吃补杠，流局只结听牌费',async t=>{
  const {g,p,q,E}=await setup(t)
  p.magic.lock=3
  p.hand=tiles([31,31,31,0,1,2,10,11,12,20,21,22,30])
  assert(E.ronCheck(g,p,{t:30}))
  const opts=E.callOptions(g,{seat:q.seat,tile:{t:31}})[p.seat]
  assert(!opts?.pon && !opts?.kan)
  p.hand.push({t:30,id:13});p.drawnId=13
  assert(E.tsumoCheck(g,p))
  assert(E.applyKan(g,p,{action:'kakan',meldIndex:0}))
  p.hand[13].t=31
  assert.equal(E.applyKan(g,p,{action:'ankan',tileType:31}),null)
  assert.equal(p.magic.lock,3)
  p.hand.pop()
  E.settle(g,'ryuukyoku',[])
  assert(Object.values(g.result.deltas).every(n=>Math.abs(n)<=3000))
  assert(!p.riichi && !p.ippatsu)
})
test('技能桌单人续局保留三个人机及难度，重置技力和计分',async t=>{
  const mock=createCloudMock()
  t.after(mock.restore)
  const room=async data=>{
    const r=await mock.callRoomAs('u0',data)
    assert.equal(r.code,0,r.msg)
    return r.data
  }
  const {roomId}=await room({action:'create',mode:4,settings:{skill:true}})
  const levels=['easy','normal','hard']
  for(let seat=1;seat<=3;seat++)await room({roomId,action:'addBot',seat,difficulty:levels[seat-1]})
  await room({action:'start',roomId})
  const game=(action,fields={})=>mock.callAs('u0',{action,roomId,...fields})
  await game('init')
  const g=mock.docs.get('g_'+roomId)
  g.round.kyoku=7
  g.dealer=1
  g.turn=0
  g.players[0].hand=tiles([0,1,2,3,4,5,11,12,13,23,24,25,31,31])
  g.players[0].drawnId=13
  assert.equal((await game('tsumo')).code,0)
  const final=(await game('next')).data
  assert.equal(final.status,'end')
  assert.equal(final.result.final.length,4)
  const again=await room({action:'rematch',roomId})
  const started=await room({action:'start',roomId:again.roomId})
  assert.deepEqual(started.players.slice(1).map(p=>p.difficulty),levels)
  const fresh=(await game('init',{roomId:again.roomId})).data
  assert.equal(fresh.phase,'play')
  assert(fresh.players.every(p=>!p.magic.usedLock && !p.magic.spent && p.score===25000))
})

test('五张模式卡片和说明覆盖真实规则，A、B 价格与服务器一致',()=>{
  const {guide,prices,modes}=require('../miniprogram/utils/mode-help')
  assert.deepEqual(modes.map(m=>m.value),[2,3,4,'washizu','skill'])
  for(const mode of modes){
    assert(mode.hint && mode.label)
    assert(guide(mode.value,{}).length>=4)
  }
  for(const [economy,model] of [['A',Skills.tuned],['B',Skills.direct]]){
    for(const [key,n] of Object.entries(prices[economy]))assert.deepEqual(n,model[key])
    const text=guide('skill',{economy,rescue:true}).flat().join(' ')
    for(const name of ['侦察','重铸','回溯','岭上契约','强锁','解围开',model.reforge.join(' / ')])assert(text.includes(name))
  }
})
test('重铸每次正常摸牌只增加一个可换名额，超额不扣费，共用房间不接受实验配置',async t=>{
  const {g,p,E}=await setup(t,roster,{previous:true,legacyBot:true,original:true})
  const ids=p.hand.slice(0,3).map(x=>x.id)
  const cap=()=>Skills.menu(g,p).items.find(x=>x.id==='reforge').max
  assert.equal(g.settings.legacyBot,false)
  for(let i=1;i<=3;i++){
    p.magic.draws=i
    assert.equal(cap(),i)
    if(i<3)assert(!E.useSkill(g,p,{id:'reforge',ids}))
    assert.equal(p.magic.spent,0)
  }
  p.magic.energy=4999
  assert.equal(cap(),1)
  p.magic.energy=5000
  assert.equal(cap(),2)
  assert(E.useSkill(g,p,{id:'reforge',ids:ids.slice(0,2)}))
  assert.equal(p.magic.energy,0)
})
test('侦察反馈用于防守，手里的一万不等于可放心打出相邻二万；安全牌不额外惩罚',()=>{
  const hand=tiles([7,16,1,5,28,30,17,17,27,20,21,24,9,32])
  const p={hand,discards:[],score:25000,magic:{},melds:[],seat:0}
  const mark={target:1,t:0,slot:3}
  const choose=(marks,river=[])=>Bot.strategy(p,{
    mode:4,bakaze:0,jikaze:0,indicators:[],fantaan:true,minHan:0,wallCount:30,
    opponents:[{seat:1,score:25000,riichi:true,river}],
    visible:hand.map(x=>x.t).concat(0,river),skills:{marks}
  }).discard().tileId
  assert.equal(choose([]),2)
  assert.equal(choose([mark]),4)
  assert.equal(choose([mark],[1]),2)
})

test('独立技力下重铸和回溯互斥，余量不足显示差额，实扣与门槛一致',async t=>{
  const {g,p,E}=await setup(t)
  const reason=id=>Skills.menu(g,p).items.find(x=>x.id===id).reason
  assert.equal(reason('rollback'),'无可换河牌')
  assert.equal(reason('pact'),'需先立直')
  assert.equal(reason('lock'),'第 2 次摸牌起')
  p.discards=[{id:150,t:21}]
  assert(E.useSkill(g,p,{id:'reforge',ids:[p.drawnId]}))
  assert.equal(p.magic.energy,2900)
  assert.equal(reason('scout'),'本巡已发动')
  assert(!E.applyDiscard(g,p.seat,p.hand[0].id,false))
  p.hand.push(Skills.draw(g,p))
  p.drawnId=p.hand.at(-1).id
  g.turn=p.seat;g.phase='play'
  assert.equal(reason('rollback'),'还差 100')
  assert(!E.useSkill(g,p,{id:'rollback',tileId:p.drawnId,river:0}))
  assert.equal(p.magic.spent,3600)
  p.riichi=true
  assert.equal(reason('rollback'),'已立直')
  assert(E.useSkill(g,p,{id:'pact'}))
  assert.equal(p.magic.energy,1900)
})

test('解围后同一人本局免受第二次强锁，另一人可选，换局清除保护',async t=>{
  const {g,p,q,E}=await setup(t,roster,{rescue:true})
  p.magic.draws=2
  assert(E.useSkill(g,p,{id:'lock',target:q.seat}))
  E.advanceTurn(g)
  assert(E.useSkill(g,q,{id:'rescue'}))
  assert.equal(q.magic.energy,5900)
  assert(E.applyDiscard(g,q.seat,q.hand[0].id,false))
  assert(!E.applyDiscard(g,q.seat,q.drawnId,false))
  const r=g.players[(q.seat+1)%4]
  g.turn=r.seat;g.phase='play';r.magic.draws=2
  r.hand.push(g.wall.shift());r.drawnId=r.hand.at(-1).id
  const target=()=>Skills.menu(g,r).targets.find(x=>x.seat===q.seat)
  assert.equal(target().reason,'本局已受锁')
  assert(!E.useSkill(g,r,{id:'lock',target:q.seat}))
  assert(!r.lockUsed && !r.magic.spent)
  assert(E.useSkill(g,r,{id:'lock',target:p.seat}))
  E.dealRound(g)
  assert(target().lock)
  assert(r.lockUsed && p.lockUsed)
})

test('侦察只修正本人进张提示，牌入河时不重复扣除',async t=>{
  const {g,p,q,E}=await setup(t)
  const Table=require('../miniprogram/utils/table')
  const info=seat=>{
    const view=E.publicView(g,seat.openid)
    return Table.remaining(view,view.players[seat.seat])
  }
  const mine=info(p),other=info(q),tile=q.hand[0]
  assert(E.useSkill(g,p,{id:'scout',target:q.seat,slot:0}))
  assert.equal(info(p)[tile.t],mine[tile.t]-1)
  assert.deepEqual(info(q),other)
  q.discards.push(q.hand.shift())
  Skills.prune(g,q)
  assert.equal(Skills.known(g,p).length,0)
  assert.equal(info(p)[tile.t],mine[tile.t]-1)
})

test('扣点桌按真实余额拦截透支，结算净额包括侦察且无重复扣款',async t=>{
  const {g,p,q,E}=await setup(t,roster,{economy:'B'})
  const op={id:'scout',target:q.seat,slot:0}
  p.score=149
  assert(!E.useSkill(g,p,op))
  assert.equal(p.magic.spent,0)
  p.score=p.magic.opening
  assert(E.useSkill(g,p,op))
  assert(!E.useSkill(g,p,op))
  assert.equal(p.score,39850)
  E.settle(g,'ryuukyoku',[])
  const row=g.result.skills[p.seat]
  assert.equal(row.opening,40000)
  assert.equal(row.spent,150)
  assert.equal(p.score-row.opening,g.result.deltas[p.seat]-150)
  assert.equal(g.players.reduce((a,x)=>a+x.score+x.magic.spent,0),160000)
  assert(!Object.hasOwn(row,'seen'))
})
