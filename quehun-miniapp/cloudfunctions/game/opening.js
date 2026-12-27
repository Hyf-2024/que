// 同一半庄只发一次候选。部署时使用服务端随机，模拟器可给选技和换牌各自注入独立随机流。
const {randomInt}=require('crypto')
const Skills=require('./skills')
const M=require('./mahjong')
function rand(g,key,n){
  return g.skillRandom ? Math.floor(g.skillRandom[key]()*n) : randomInt(n)
}
function shuffle(g,xs,key){
  const a=xs.slice()
  for(let i=a.length-1;i>0;i--){
    const j=rand(g,key,i+1)
    ;[a[i],a[j]]=[a[j],a[i]]
  }
  return a
}
function recommend(g,choices){
  // 在自己的候选中兼顾费用和搭配。不同人机独立选择，不看他家候选和未发的手牌。
  const order=shuffle(g,choices,'draft')
  const selected=[]
  const weights={scout:2,reforge:2,market:1,swallow:1,cicada:2,lock:1,rescue:-1}
  while(selected.length<5){
    const score=id=>(weights[id]||0)+
      Number(id==='wind' && selected.includes('seal'))+
      Number(id==='tide' && selected.includes('swallow'))*2+
      Number(selected.filter(k=>Skills.config(g)[k]>=3000 || k==='reforge').length>=2 &&
        Skills.config(g)[id]<2000)*2
    const next=order.filter(k=>!selected.includes(k)).map(id=>({id,value:score(id)+rand(g,'draft',12)}))
    selected.push(next.sort((a,b)=>b.value-a.value)[0].id)
  }
  return selected
}
function draft(g){
  g.phase='draft'
  g.setupVersion=g.version||0
  for(const p of g.players){
    p.poolIds=g.settings.format==='arena'?shuffle(g,Skills.pool,'draft').slice(0,8):Skills.pool.slice()
    p.recommended=recommend(g,p.poolIds)
    if(p.isBot || p.away || p.delegate)p.loadout=p.recommended.slice()
  }
  return g.players.some(p=>!p.loadout)
}
function valid(p,ids){
  return Array.isArray(ids) && ids.length===5 && new Set(ids).size===5 && ids.every(k=>p.poolIds.includes(k))
}
function chooseOffer(hand,indicators){
  const counts=M.countsOf(hand)
  const bonuses=indicators.map(i=>M.doraOf(i,4))
  const isolated=hand.filter(t=>!t.red && !bonuses.includes(t.t) && counts[t.t]===1 &&
    (t.t>=27 || ![-2,-1,1,2].some(d=>Math.floor((t.t+d)/9)===Math.floor(t.t/9) && counts[t.t+d])))
  if(!isolated.length || M.shantenOf(M.typesOf(hand),0)<2)return null
  return isolated.sort((a,b)=>Number(b.t>=27)-Number(a.t>=27))[0].id
}
function market(g){
  const fee=Skills.config(g).market
  const carriers=g.players.filter(p=>Skills.carries(g,p,'market') && Skills.balance(g,p)>=fee)
  if(carriers.length<3){
    for(const p of carriers)p.magic.marketResult='携带不足三家'
    return false
  }
  g.phase='market'
  g.setupVersion=(g.version||0)+1
  for(const p of carriers){
    p.magic.market=true
    if(p.isBot)p.magic.offer=chooseOffer(p.hand,g.doraIndicators)
    else if(p.away || p.delegate)p.magic.offer=null
  }
  return true
}
const waiting=(g,p)=>g.phase==='draft'?!p.loadout:
  g.phase==='market' && p.magic.market && p.magic.offer===undefined
function submit(g,p,e){
  if(!waiting(g,p))return false
  if(g.phase==='draft'){
    if(!valid(p,e.ids))return false
    p.loadout=e.ids.slice()
  }else{
    if(e.tileId!==null && !p.hand.some(x=>x.id===e.tileId))return false
    p.magic.offer=e.tileId
  }
  return true
}
function expire(g){
  let changed=false
  for(const p of g.players)if(waiting(g,p) && (p.away || p.delegate || Date.now()>=g.autoDeadline)){
    if(g.phase==='draft')p.loadout=p.recommended.slice()
    else p.magic.offer=null
    changed=true
  }
  return changed
}
function exchange(g){
  const offers=g.players.filter(p=>p.magic.offer!=null)
  const fee=Skills.config(g).market
  if(offers.length>=3){
    const ring=shuffle(g,offers,'market')
    const slots=ring.map(p=>p.hand.findIndex(t=>t.id===p.magic.offer))
    const given=ring.map((p,i)=>p.hand[slots[i]])
    ring.forEach((p,i)=>{
      const incoming=given[(i+1)%given.length]
      p.hand[slots[i]]=incoming
      p.magic.incoming={t:incoming.t,red:!!incoming.red}
      Skills.pay(g,p,'market',fee)
    })
  }
  for(const p of g.players)if(p.magic.market){
    p.magic.marketResult=p.magic.offer==null?'已跳过':offers.length<3?'不足三家 · 免费':'交换完成'
    delete p.magic.offer
  }
}
function view(g,p){
  if(g.phase==='draft'){
    const items=p.poolIds.map(id=>({id,name:Skills.names[id],cost:Skills.config(g)[id]}))
    return {items,selected:p.loadout||[],recommended:p.recommended,waiting:!p.loadout}
  }
  if(g.phase==='market')return {cost:Skills.config(g).market,eligible:!!p.magic.market,waiting:!!waiting(g,p)}
}
module.exports={draft,valid,market,waiting,submit,expire,exchange,view,chooseOffer}
