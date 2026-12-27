// node scripts/loadout-arena.js 首种子 种子数 A|B 输出.json [并行数] [full|quick|natural|cycle|tide]
// 使用真实服务端发牌、技能、响应、计分和人机。观察器只采样，不向决策函数传送真值。
const fs=require('node:fs')
const assert=require('node:assert/strict')
const {createCloudMock}=require('../tests/helpers/mock-cloud')
const {defaultsFor}=require('../miniprogram/utils/settings')
const {simulation:E,restore}=createCloudMock()
restore()
const S=require('../cloudfunctions/game/skills')
const O=require('../cloudfunctions/game/opening')
const M=require('../cloudfunctions/game/mahjong')
const Bot=require('../cloudfunctions/game/bot')
const extra=S.pool.slice(6)
const [first,size,economy,file,threads='3',suite='full']=process.argv.slice(2)
assert(['A','B'].includes(economy) && ['full','quick','natural','cycle','tide'].includes(suite))
assert(Number.isSafeInteger(+first) && Number.isSafeInteger(+size) && +size>0 && Number.isInteger(+threads) && +threads>0)
function random(seed){
  let n=seed>>>0
  return ()=>{
    n=(n+0x6D2B79F5)>>>0
    let z=Math.imul(n^n>>>15,n|1)
    z^=z+Math.imul(z^z>>>7,z|61)
    return ((z^z>>>14)>>>0)/4294967296
  }
}
// 每个种子只复用完全相同的向听数输入。照常重跑每个禁用半庄，不缓存人机决策或局面。
const distances=new Map()
if(suite==='tide'){
  const shanten=M.shantenOf
  M.shantenOf=(types,count)=>{
    const key=String.fromCharCode(count||0,...types)
    if(!distances.has(key))distances.set(key,shanten(types,count))
    return distances.get(key)
  }
}
let audit,order
const wall=M.buildWall
M.buildWall=(...args)=>{
  const w=wall(...args)
  order=w.map(t=>t.id).join(',')
  return w
}
function mark(seat,k,field){
  const m=audit[seat][k] ||= {}
  m[field]=1
  // 鸣牌改序后，同一次借东风可能见到目标多次出牌。分别记录触及的发动次数和真实窗口数。
  if(k==='wind' && field!=='chance')m[field+'Events']=(m[field+'Events']||0)+1
}
const strategy=Bot.strategy
Bot.strategy=(p,t)=>{
  const bot=strategy(p,t)
  if(audit){
    const skill=bot.skill
    if(t.skills?.tide){
      const discard=bot.discard
      bot.discard=()=>{
        const choice=discard()
        const blind=strategy(p,{...t,skills:{...t.skills,tide:null}}).discard()
        if(blind.tileId!==choice.tileId)mark(p.seat,'tide','changed')
        return choice
      }
    }
    bot.skill=()=>{
      for(const item of t.skills.items)if(!item.reason)mark(p.seat,item.id,'chance')
      return skill()
    }
  }
  return bot
}
const market=O.market
O.market=g=>{
  const opened=market(g)
  if(opened && audit)for(const p of g.players)if(p.magic.market){
    mark(p.seat,'market','chance')
    if(p.magic.offer!=null)mark(p.seat,'market','submit')
  }
  return opened
}
const activate=S.activate,draw=S.draw
S.activate=(g,p,event)=>{
  const done=activate(g,p,event)
  if(!audit || !done)return done
  const k=event.id,i=p.seat
  if(k==='seal'){
    const tile=p.hand.find(t=>t.id===event.ids[0])
    const options=E.callOptions({...g,players:g.players.map(q=>({...q}))},{seat:i,tile},false)
    if(Object.values(options).some(o=>o.chi||o.pon||o.kan))mark(i,k,'success')
    if(Object.keys(options).some(s=>g.players[s].magic.wind===i && options[s].chi))mark(i,k,'blockedWind')
  }
  if(k==='cicada'){
    const [bad,backup]=event.ids.map(id=>g.players.some(q=>q!==p && E.ronCheck(g,q,p.hand.find(t=>t.id===id))))
    if(bad)mark(i,k,backup?'both':'success')
  }
  if(k==='tide')audit[i].forecast=g.wall[3].id
  if(k==='swallow'){
    const old=p.hand.at(-1)
    audit[i].before=M.shantenOf(M.typesOf(p.hand.slice(0,-1)),p.melds.length)
    delete audit[i].forecast
    audit[i].taken=old.id
  }
  return done
}
S.draw=(g,p)=>{
  const t=draw(g,p)
  if(audit && audit[p.seat].forecast!=null){
    if(t.id===audit[p.seat].forecast)mark(p.seat,'tide','success')
    delete audit[p.seat].forecast
  }
  return t
}
const discarded=S.discarded
S.discarded=(g,p,...args)=>{
  if(audit && audit[p.seat].taken!=null){
    if(M.shantenOf(M.typesOf(p.hand),p.melds.length)<audit[p.seat].before)mark(p.seat,'swallow','success')
    delete audit[p.seat].taken
  }
  return discarded(g,p,...args)
}
// 保留响应前的手牌，防止自动吃碰已移走牌张。封鸣另算，过牌与被高顺位截走分开。
function observeWind(g){
  if(!audit || g.phase!=='play' || g.autoDeadline!==1)return
  const actor=g.players[g.turn]
  const borrowers=g.players.filter(p=>p.magic.wind===g.turn)
  if(!borrowers.length)return
  const before=actor.discards.length,wasSealed=actor.magic.uses.seal
  const copy={...g,wall:{length:g.wall.length},players:borrowers.map(p=>({...p,
    hand:p.hand.slice(),melds:p.melds.slice(),magic:{...p.magic}}))}
  return ()=>{
    if(actor.discards.length===before)return
    const tile=actor.discards.at(-1)
    const opts=E.callOptions(copy,{seat:actor.seat,tile},false)
    for(const p of borrowers){
      mark(p.seat,'wind','targetDiscard')
      if(!opts[p.seat]?.chi)continue
      mark(p.seat,'wind','eligible')
      const event=g.log.at(-1)
      if(actor.magic.uses.seal!==wasSealed)mark(p.seat,'wind','sealed')
      else if(!p.magic.borrowed){
        if(g.result?.type==='ron' || event.type==='call')mark(p.seat,'wind','intercepted')
        else mark(p.seat,'wind','pass')
      }
    }
  }
}
function verify(g,total){
  const physical=[...g.wall,...g.deadWall,...g.buried]
  for(const p of g.players){
    physical.push(...p.hand,...p.discards.filter(t=>!t.called),...p.melds.flatMap(m=>m.tiles))
    assert.equal(p.hand.length+3*p.melds.length,g.phase==='play' && p.seat===g.turn ||
      g.result?.type==='tsumo' && g.result.winnerSeat===p.seat?14:13)
    assert(p.magic.energy>=0)
  }
  const robbed=g.result?.type==='ron' && g.record.at(-1).kind==='robbed'
  assert.equal(physical.length,robbed?135:136)
  assert.equal(new Set(physical.map(t=>t.id)).size,physical.length)
  assert(physical.every(t=>t.t===Math.floor(t.id/4)))
  assert.equal(g.rinshanUsed,g.kanCount+g.players.reduce((a,p)=>a+p.magic.swaps,0))
  assert.equal(g.players.reduce((a,p)=>a+p.score+(economy==='B'?p.magic.spent:0),0)
    +1000*g.round.riichiSticks,total)
}
function play(seed,format,orders,rotation,off,expected){
  const initial=economy==='A'?25000:40000
  const g={version:0,status:'playing',mode:4,minHan:0,dealer:seed%4,firstDealer:seed%4,log:[],
    settings:{...defaultsFor(4),skill:true,uniformTurns:false,economy,format,
      initialPoints:initial,returnPoints:initial+5000,rounds:'south'},
    round:{kyoku:0,bakaze:0,honba:0,riichiSticks:0},
    skillRandom:{draft:random(seed^0x4932aa3)},
    players:[0,1,2,3].map(i=>E.newPlayer({isBot:true,openid:String(i)},i,initial))}
  if(S.custom(g)){
    assert.equal(O.draft(g),false)
    if(rotation){
      // 仅在轮座复核中，令同一套候选及带技整组沿四座轮换。庄家、洗牌和起始点不变。
      const builds=g.players.map(({loadout,poolIds,recommended})=>({loadout,poolIds,recommended}))
      for(const [i,b] of builds.entries())Object.assign(g.players[(i+rotation)%4],b)
    }
  }
  const seats=g.players.map(p=>({ids:p.loadout||S.pool.slice(0,5),hands:0,win:0,deal:0,spent:0,skills:{}}))
  if(off){
    assert.deepEqual(seats.map(x=>x.ids),expected.map(x=>x.ids))
    const {i,id}=off,p=g.players[i]
    if(p.loadout)p.loadout=p.loadout.filter(x=>x!==id)
    else p.omit=id
  }
  const original=Math.random
  let cost=0
  try{
    for(let h=0;h<80;h++){
      audit=off?null:seats.map(()=>({}))
      Math.random=random(Math.imul(seed,65537)+h)
      g.skillRandom.market=random(Math.imul(seed,4099)+h+0xc347)
      if(!h)E.dealRound(g)
      else if(!E.nextRound(g))break
      if(orders[h])assert.equal(order,orders[h])
      else orders[h]=order
      const total=4*initial-cost
      for(let step=0;g.phase!=='end';step++){
        const observe=observeWind(g)
        assert(step<620 && E.maybeAutoAct(g),'停滞 '+[seed,format,h,g.phase,g.turn])
        if(observe)observe()
        if(g.autoDeadline)g.autoDeadline=1
        if(+size<=2 || g.phase==='end')verify(g,total)
      }
      for(const p of g.players){
        const i=p.seat,x=seats[i],m=p.magic
        x.hands++
        x.win+=Number(g.result.winnerSeat===i)
        x.deal+=Number(g.result.fromSeat===i)
        x.spent+=m.spent
        if(economy==='B')cost+=m.spent
        if(off)continue
        if(m.borrowed){
          mark(i,'wind','success')
          assert(audit[i].wind.eligible)
        }
        if(m.uses.market)mark(i,'market','success')
        for(const id of x.ids){
          const stats=x.skills[id] ||= {chance:0,used:0,uses:0,success:0}
          const times=m.uses[id]||0
          if(times)assert(audit[i][id]?.chance,id+' no chance')
          stats.used+=Number(!!times)
          stats.uses+=times
          for(const [key,value] of Object.entries(audit[i][id]||{}))stats[key]=(stats[key]||0)+value
        }
      }
    }
    assert.equal(g.status,'end')
    for(const p of g.players){
      const x=seats[p.seat]
      x.net=p.score-initial
      x.rank=g.result.final.find(r=>r.seat===p.seat).rank
    }
    assert.equal(seats.reduce((s,x)=>s+x.net,0),0-cost)
    return seats
  }finally{Math.random=original;audit=null}
}
function sample(seed,orders,rotation){
  const modes={}
  let matches=0,hands=0
  for(const format of suite==='tide'?['free','arena']:['classic','free','arena']){
    const seats=play(seed,format,orders,rotation)
    matches++
    hands+=seats[0].hands
    const comparisons=[]
    if(suite!=='natural')for(const id of suite==='tide'?['tide']:['scout',...extra]){
      const owned=seats.flatMap((x,i)=>x.ids.includes(id)?[i]:[])
      if((suite==='quick'||suite==='cycle') && owned.length>1){
        owned.sort((a,b)=>(a+4-rotation)%4-(b+4-rotation)%4)
        owned.splice(0,owned.length,owned[(seed>>>2)%owned.length])
      }
      for(const i of owned){
        const others=play(seed,format,orders,rotation,{i,id},seats)
        const off=others[i]
        hands+=off.hands
        matches++
        comparisons.push({i,id,...(suite==='tide'?{first:i===owned[(seed>>>2)%owned.length]}:{}),net:off.net,rank:off.rank,deal:off.deal,hands:off.hands,
          ...(id==='market'?{table:others.map(x=>x.net)}:{})})
      }
    }
    modes[format]={seats,comparisons}
  }
  return {seed,modes,matches,hands,orders:orders.length,...(suite==='cycle'?{rotation}:{})}
}
if(process.send){
  process.on('message',seed=>{
    distances.clear()
    const orders=[]
    const rows=Array.from({length:suite==='cycle'?4:1},(_,r)=>sample(seed,orders,r))
    if(suite==='cycle')for(const format of ['classic','free','arena']){
      const first=rows[0].modes[format]
      for(const row of rows){
        const {seats,comparisons}=row.modes[format]
        for(const [i,p] of first.seats.entries())assert.deepEqual(seats[(i+row.rotation)%4].ids,p.ids)
        for(const [i,x] of first.comparisons.entries())assert.equal(comparisons[i].i,(x.i+row.rotation)%4)
      }
    }
    process.send({seed,rows})
  })
}else{
  const groups=[]
  let next=0,done=0
  for(let i=0;i<Math.min(+size,Math.floor(+threads),4);i++){
    const child=require('node:child_process').fork(__filename,process.argv.slice(2))
    const dispatch=()=>next<+size?child.send(+first+next++):child.disconnect()
    child.on('message',r=>{
      groups[r.seed-first]=r.rows
      dispatch()
      if(++done%32===0 && suite==='tide')console.log(new Date().toISOString(),done,'of',+size)
      if(done===+size){
        const data=groups.flat()
        fs.writeFileSync(file,JSON.stringify({economy,suite,first:+first,data})+'\n',suite==='tide'?{flag:'wx'}:{})
        console.log(file,done,'seeds',data.reduce((s,x)=>s+x.matches,0),'matches',
          data.reduce((s,x)=>s+x.hands,0),'hands')
      }
    })
    child.on('exit',code=>{if(code)process.exitCode=1})
    dispatch()
  }
}
