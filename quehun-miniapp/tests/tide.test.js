const test=require('node:test')
const assert=require('node:assert/strict')
const {start,pick}=require('./helpers/skill-room')
const practice=require('../preview/practice')

async function setup(t,economy='B'){
  const r=await start(t,pick,{economy,initialPoints:40000,uniformTurns:false})
  const {E,g}=r
  g.dealer=g.firstDealer=0
  let n=107063
  E.dealRound(g,()=>((n=(Math.imul(n,1664525)+1013904223)>>>0)/4294967296))
  return {...r,p:g.players[0],q:g.players[1]}
}

test('扣点听潮 · 购买前只用可见信息，两个听口按相同牌面估值',async t=>{
  const {E,g,p,q}=await setup(t)
  const inspect=()=>{
    const b=E.botStrategy(g,p)
    const v=E.publicView(g,p.openid)
    return [b.skill(),b.discard(),v.skills.tide,v.skills.tideGuide]
  }
  const before=inspect()
  assert.equal(before[0].id,'tide')
  assert.equal(p.hand.find(x=>x.id===before[1].tileId).t,4)
  assert.equal(before[2],null)
  assert.deepEqual(before[3],{kind:'before',usual:{t:4,red:false},other:{t:15,red:false},buy:true})
  ;[g.wall[3],q.hand[0]]=[q.hand[0],g.wall[3]]
  g.uraIndicators=[7]
  assert.deepEqual(inspect(),before)
  assert.equal(p.magic.spent,0)
  assert.equal(E.publicView(g,q.openid).skills.tideGuide,undefined)
  const wall=g.wall
  g.wall=new Proxy(wall,{get(a,k){assert.equal(k,'length');return a.length}})
  assert.deepEqual(inspect(),before)
})

test('扣点听潮 · 重连只恢复本人快照与建议，并发重复只扣一次，改打七筒才等赤五万',async t=>{
  const {g,call,read,E}=await setup(t)
  const version=g.version,wall=structuredClone(g.wall)
  const replies=await Promise.all([0,0,1].map(i=>call(i,'skill',{seat:0,id:'tide',expectedVersion:version})))
  assert.deepEqual(replies.map(x=>x.code).sort(),[0,1,1])
  const a=(await call(0,'init')).data
  const current=read(),p=current.players[0]
  assert.deepEqual(current.wall,wall)
  assert.equal(p.score,39900)
  assert.equal(p.magic.spent,100)
  assert.equal(p.magic.uses.tide,1)
  assert.deepEqual(a.skills.tide,{t:4,red:true})
  assert.equal(a.skills.tideGuide.kind,'wait')
  assert.equal(a.skills.tideGuide.cut.t,15)
  assert.equal(a.skills.tideGuide.riichi,true)
  assert.equal(a.skills.tideGuide.furiten,false)
  const suggested=E.botStrategy(current,p).discard()
  assert.equal(p.hand.find(x=>x.id===suggested.tileId).t,15)
  assert(suggested.riichi)
  for(const i of [1,2,3]){
    const v=(await call(i,'init')).data
    assert(!v.skills.tide && !v.skills.tideGuide && !v.players[0].magic.tide)
    assert(v.log.every(x=>x.skill!=='tide'||!('tile' in x || 'cut' in x || 'tideGuide' in x)))
  }
  assert(!('tile' in current.record.at(-1)) && !('tideGuide' in current.record.at(-1)))
  current.wall.reverse()
  const same=E.publicView(current,p.openid)
  assert.deepEqual(same.skills.tide,a.skills.tide)
  assert.deepEqual(same.skills.tideGuide,a.skills.tideGuide)
  assert((await call(0,'skill',{id:'tide'})).code)
  assert.equal(read().players[0].score,39900)
})

test('扣点听潮 · 余量、振听、立直现物、番缚、余额和终盘名次保护',async t=>{
  const {g,p,q,E}=await setup(t)
  const buy=()=>E.botStrategy(g,p).skill()?.id==='tide'
  const guide=()=>E.publicView(g,p.openid).skills.tideGuide
  q.riichi=true
  assert(!buy())
  q.discards.push({t:15})
  assert(!buy()) // 本来就应打唯一的安全听口，无需为此买信息
  q.discards.push({t:4})
  assert.equal(guide().other.t,15)
  assert(!buy()) // 两个听口都安全，但有一张五万已经可见
  g.doraIndicators.push(...g.doraIndicators)
  assert(buy())
  p.discards.push({t:4})
  assert(!buy())
  g.doraIndicators.pop()
  p.discards=[];q.riichi=false
  q.discards=[{t:4},{t:4},{t:4}]
  assert(!buy())
  q.discards=[]
  g.minHan=99
  assert(!buy())
  g.minHan=0
  g.round.kyoku=7
  q.score=p.score-100
  assert(!buy())
  assert.equal(guide().buy,false)
  g.round.kyoku=0
  p.score=1099
  assert(!buy())
  p.score=99
  assert(!guide() && !E.useSkill(g,p,{id:'tide'}))
  p.score=40000
  p.magic.lock=2
  assert(!buy())
  assert.equal(guide().kind,'forced')
  p.magic.lock=0
  g.wall.length=3
  assert(!buy() && !guide() && !E.useSkill(g,p,{id:'tide'}))
})

test('扣点听潮 · 预报无关时保留原选，舍后撤建议，重铸改序清除旧预报',async t=>{
  const {E,g,p,q}=await setup(t)
  const usual=E.botStrategy(g,p).discard()
  const i=g.wall.findIndex(x=>x.t>=27)
  ;[g.wall[3],g.wall[i]]=[g.wall[i],g.wall[3]]
  assert(E.useSkill(g,p,{id:'tide'}))
  assert.deepEqual(E.botStrategy(g,p).discard(),usual)
  assert.equal(E.publicView(g,p.openid).skills.tideGuide.kind,'keep')
  assert.equal(E.applyDiscard(g,0,usual.tileId,false),null)
  assert(!E.publicView(g,p.openid).skills.tideGuide)
  if(g.phase==='call')E.advanceTurn(g)
  assert.equal(g.turn,1)
  q.loadout=['reforge',...pick.slice(1)]
  assert(E.useSkill(g,q,{id:'reforge',ids:[q.hand[0].id]}))
  assert(!E.publicView(g,p.openid).skills.tide && !p.magic.tide)
})

test('扣点听潮 · 固定练习只在本机人机桌，选立直换听后按原牌序自摸',async t=>{
  const {g,E,p}=await setup(t)
  g.version=0
  g.phase='draft'
  assert(!practice.prepare(E,g,p.openid,'tide'))
  for(const q of g.players.slice(1))q.isBot=true
  const v=practice.prepare(E,g,p.openid,'tide')
  assert.equal(v.skills.tideGuide.kind,'before')
  assert(!v.skills.tide && !p.magic.spent)
  const expected=g.wall[3]
  assert(E.useSkill(g,p,{id:'tide'}))
  const move=E.botStrategy(g,p).discard()
  assert.equal(E.applyDiscard(g,0,move.tileId,move.riichi),null)
  for(let j=0;j<35 && !(g.phase==='play' && g.turn===0);j++){
    if(g.autoDeadline)g.autoDeadline=1
    E.maybeAutoAct(g)
  }
  assert.equal(p.drawnId,expected.id)
  assert(!p.magic.tide && !E.publicView(g,p.openid).skills.tideGuide)
  assert(E.tsumoCheck(g,p))
  assert.equal(p.magic.spent,100)
})

test('独立技力听潮保留 1300 费用、原快照和旧舍牌选择',async t=>{
  const {g,p,E}=await setup(t,'A')
  const old=E.botStrategy(g,p).discard()
  assert.notEqual(E.botStrategy(g,p).skill()?.id,'tide')
  assert(E.useSkill(g,p,{id:'tide'}))
  const v=E.publicView(g,p.openid)
  assert.deepEqual(v.skills.tide,{t:4,red:true})
  assert(!v.skills.tideGuide)
  assert.equal(v.skills.funds,5200)
  assert.equal(p.magic.spent,1300)
  assert.deepEqual(E.botStrategy(g,p).discard(),old)
})
