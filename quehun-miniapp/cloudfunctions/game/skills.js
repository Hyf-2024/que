// 判定、扣款和牌张迁移在一次带版本校验的游戏写入中提交。选牌过程不改服务端。
const M = require('./mahjong')
const original = {budget:7500, scout:1500, reforge:[1500,3500,6000], rollback:5000,
  pact:3000, lock:6000, duration:0, rescue:1000}
const previous = {...original,budget:6500,scout:1000,reforge:[2000,4500,6000],
  rollback:3500,pact:1500,lock:4500,duration:3}
const previousDirect={...previous,scout:1500}
// 单张重铸与回溯不能兼得。强锁后还可侦察一次并留出解围费。
const tuned={...previous,scout:700,reforge:[3600,5000,6200],rollback:3000,pact:1000,
  lock:4400,rescue:1000,staged:true,guard:true,
  swallow:3600,tide:1300,wind:1400,seal:1200,market:800,cicada:4000}
const direct={...tuned,scout:100,reforge:[400,800,1300],rollback:500,pact:200,lock:800,rescue:200,
  swallow:500,tide:100,wind:100,seal:100,market:100,cicada:200}
const names = {scout:'侦察',reforge:'重铸',rollback:'回溯',pact:'岭上契约',lock:'强锁',rescue:'解围',
  swallow:'燕返',tide:'听潮',wind:'借东风',seal:'封鸣',market:'暗市',cicada:'金蝉脱壳'}
const pool=Object.keys(names)
const custom=g=>g.settings.skill && ['free','arena'].includes(g.settings.format)
function carries(g,p,id){
  return custom(g) ? !!p.loadout?.includes(id) : pool.slice(0,g.settings.rescue?6:5).includes(id)
}
function exposed(p){
  if(p.magic?.openId==null)return
  const slot=p.hand.findIndex(t=>t.id===p.magic.openId)
  if(slot!==-1)return {slot,t:p.hand[slot].t,red:!!p.hand[slot].red}
}
function recent(p){
  const start=Math.max(0,p.discards.length-3)
  return p.discards.slice(start).flatMap((t,i)=>t.called || t.riichi ? [] : [start+i])
}
function before(g,p){
  return carries(g,p,'swallow') && !p.riichi && !locked(p) && !p.magic.uses.swallow &&
    g.wall.length && balance(g,p)>=config(g).swallow && recent(p).length>0
}
function pay(g,p,id,cost){
  if(g.settings.economy==='B')p.score-=cost
  else p.magic.energy-=cost
  p.magic.uses[id]=(p.magic.uses[id]||0)+1
  p.magic.spent+=cost
}
function config(g){
  const cash=g.settings.economy==='B'
  if(g.settings.original)return original
  if(g.settings.previous)return cash?previousDirect:previous
  return cash?direct:tuned
}
const locked = p => !!p.magic?.lock
const balance = (g,p) => g.settings.economy==='B' ? p.score : p.magic.energy

function reset(g){
  g.buried=[]
  for(const p of g.players){
    p.magic={energy:config(g).budget, opening:p.score, spent:0, uses:{}, seen:[], draws:Number(p.seat===g.dealer),
      lock:0, pact:0, acted:false, forced:false, contractDraw:false, victim:0, restricted:0, swaps:0}
  }
}
function known(g,p){
  const marks=[]
  for(const mark of p.magic.seen){
    const hand=g.players[mark.target].hand
    const slot=hand.findIndex(t=>t.id===mark.id)
    if(slot>=0)marks.push({target:mark.target,slot,t:hand[slot].t,red:!!hand[slot].red})
  }
  return marks
}
function prune(g,owner){
  if(!g.settings.skill)return
  if(owner.magic?.openId!=null && !exposed(owner))delete owner.magic.openId
  for(const q of g.players)if(q.magic.seen.length)
    q.magic.seen=q.magic.seen.filter(m=>m.target!==owner.seat || owner.hand.some(t=>t.id===m.id))
}
function menu(g,p){
  const c=config(g), m=p.magic, funds=balance(g,p), marks=known(g,p)
  const window=g.phase!=='play'||g.turn!==p.seat?'等自己摸牌':m.acted?'本巡已发动':
    p.rinshan?'杠补后不可用':p.drawnId==null?'鸣牌后不可用':''
  const exchange=locked(p)?'强锁中':p.riichi?'已立直':''
  const targets=g.players.filter(q=>q!==p).map(q=>{
    const reason=q.riichi?'已立直':locked(q)?'受锁中':c.guard && q.magic.victim?'本局已受锁':''
    const seen=marks.filter(x=>x.target===q.seat)
    const shown=exposed(q)
    const slots=Array.from({length:q.hand.length},(_,i)=>i).filter(i=>i!==shown?.slot && !seen.some(x=>x.slot===i))
    const scan=Math.min(2,slots.length,Math.max(0,4-seen.length))
    return {seat:q.seat,lock:!reason,reason,slots,scan}
  })
  const river=[]
  p.discards.forEach((t,i)=>{if(!t.called && !t.riichi)river.push(i)})
  const remaining=4-g.rinshanUsed
  const blocked={
    scout:targets.some(x=>x.scan)?'':targets.some(x=>x.slots.length)?'追踪已满':'已无未知牌',
    reforge:exchange || (!g.wall.length?'牌山已空':''),
    rollback:exchange || (!river.length?'无可换河牌':''),
    pact:!p.riichi?'需先立直':!remaining?'岭上已空':!g.wall.length?'牌山已空':'',
    lock:m.draws<2?'第 2 次摸牌起':!targets.some(x=>x.lock)?'无可锁目标':'',
    rescue:!locked(p)?'未受锁':m.lock===1?'本巡后解除':'',
    market:m.marketResult || '仅开局交换',
    swallow:g.phase==='before' && g.turn===p.seat?'':exchange || (recent(p).length?'正常摸牌前':'近三张无可取牌'),
    tide:g.wall.length<4?'不足四张':m.pact?'契约改摸中':'',
    wind:exchange || (g.wall.length<2?'余牌不足':''),
    seal:!g.wall.length?'末张不可鸣牌':'',
    cicada:exchange || (p.hand.filter(t=>!p.forbidden?.includes(t.t)).length<2?'需两张可打牌':'')
  }
  const items=[]
  for(const id of pool){
    if(!carries(g,p,id))continue
    const once=id==='lock'||id==='cicada'
    const cost=c[id], used=once?Number(id==='lock'?!!p.lockUsed:!!p.cicadaUsed):m.uses[id]||0
    const left=id==='scout'?null:1-used
    const limit=c.staged?Math.min(3,m.draws):3
    const max=id==='reforge'?Math.min(limit,g.wall.length,p.hand.length,cost.filter(n=>n<=funds).length):0
    const price=Array.isArray(cost)?cost[0]:cost
    const reason=left===0?(once?'半庄已用':'本局已用'):
      (id!=='swallow' && id!=='market' && window) || blocked[id] ||
      (funds<price?'还差 '+(price-funds):'')
    items.push({id,name:names[id],cost,left,max,reason})
  }
  return {items,targets,river,marks,funds,remaining,duration:c.duration,budget:c.budget,escaping:!!m.escaping,
    ...(custom(g)?{recent:recent(p),tide:g.phase!=='end' && m.tide || null,marketResult:m.marketResult||''}:{})}
}
function activate(g,p,e){
  if(!g.settings.skill || !p.magic || g.players[p.seat]!==p)return
  const {items,targets,river}=menu(g,p)
  const item=items.find(x=>x.id===e.id)
  if(!item || item.reason)return
  const m=p.magic, target=targets.find(x=>x.seat===e.target), q=g.players[e.target]
  let cost=item.cost
  const effect={type:'skill',seat:p.seat,skill:e.id,name:item.name}
  switch(e.id){
    case 'swallow': {
      if(!before(g,p) || !recent(p).includes(e.river))return
      const old=p.discards[e.river]
      // 河牌只留下打牌历史。实体再打出被鸣时不能误标到历史记录上。
      p.discards[e.river]={t:old.t,red:!!old.red,called:true,returned:true}
      p.hand.push(old)
      m.openId=old.id
      m.forced=true
      g.phase='play'
      effect.returned=e.river
      break
    }
    case 'tide': {
      const t=g.wall[3]
      m.tide={t:t.t,red:!!t.red}
      break
    }
    case 'wind':
      if(!target || ![1,2].includes((target.seat-p.seat+4)%4))return
      m.wind=effect.target=target.seat
      break
    case 'seal':
    case 'cicada': {
      const ids=e.ids
      const count=e.id==='seal'?1:2
      if(!Array.isArray(ids)||ids.length!==count||new Set(ids).size!==count ||
         !ids.every(id=>p.hand.some(t=>t.id===id && !p.forbidden?.includes(t.t)) &&
           (!(p.riichi || locked(p)) || id===p.drawnId)))return
      if(count===2)p.cicadaUsed=true
      break
    }
    case 'scout': {
      if(!target?.scan || !target.slots.includes(e.slot))return
      // 由服务端选择下一张未知牌，末尾回绕。客户端不能指定额外目标。
      const slots=target.slots, i=slots.indexOf(e.slot)
      for(let k=0;k<target.scan;k++){
        m.seen.push({target:q.seat,id:q.hand[slots[(i+k)%slots.length]].id})
      }
      break
    }
    case 'reforge': {
      const ids=e.ids
      if(!Array.isArray(ids) || !ids.length || ids.length>item.max || new Set(ids).size!==ids.length ||
        !ids.every(id=>p.hand.some(t=>t.id===id)))return
      cost=cost[ids.length-1]
      for(const id of ids)g.buried.push(p.hand.splice(p.hand.findIndex(t=>t.id===id),1)[0])
      p.hand.push(...g.wall.splice(0,ids.length))
      p.drawnId=null
      m.forced=true
      prune(g,p)
      break
    }
    case 'rollback': {
      const i=p.hand.findIndex(t=>t.id===e.tileId)
      if(i<0 || !river.includes(e.river))return
      const old=p.discards[e.river]
      const before=p.hand.filter(t=>t.id!==p.drawnId)
      m.suspended=M.legalWaits(before,p.melds,g.mode).includes(old.t)
      m.recovered=old.t
      p.discards[e.river]=p.hand[i]
      p.hand[i]=old
      p.drawnId=null
      m.forced=true
      prune(g,p)
      effect.river=e.river
      break
    }
    case 'pact': m.pact=4; break
    case 'lock':
      if(!target?.lock)return
      q.magic.lock=config(g).duration || -1
      q.magic.victim++
      p.lockUsed=true
      effect.target=q.seat
      break
    case 'rescue':
      // 仍受锁，直到实际切出摸牌。可把这一次摸切留到下巡。
      m.lock=1
      m.escaping=true
      break
    default:return
  }
  pay(g,p,e.id,cost)
  m.acted=true
  return {...effect,cost}
}
// 真实开杠与契约共用前四格，每次从活牌尾移入一张，指示牌仅随真实杠翻开。
function reserve(g){
  const tile=g.deadWall[g.rinshanUsed]
  g.deadWall[g.rinshanUsed++]=g.wall.pop()
  if(g.rinshanUsed===4)for(const q of g.players)if(q.magic)q.magic.pact=0
  return tile
}
function draw(g,p){
  const m=p.magic
  m.draws++
  m.acted=m.forced=m.suspended=false
  delete m.recovered
  m.contractDraw=m.pact>0 && g.rinshanUsed<4
  if(!m.contractDraw)return g.wall.shift()
  m.pact--
  m.swaps++
  return reserve(g)
}
function discarded(g,p,waits,tsumogiri){
  const m=p.magic
  if(m.escaping){
    m.escaping=false
    if(tsumogiri){
      m.lock=0
      m.released=1
    }else m.saved=1
  }else if(m.lock){
    m.restricted++
    if(m.lock>0)m.lock--
  }
  if(m.recovered!=null && waits.includes(m.recovered))m.suspended=true
  m.contractDraw=false
  prune(g,p)
}
module.exports={names,pool,config,custom,carries,exposed,before,pay,balance,original,previous,tuned,direct,locked,reset,known,prune,menu,activate,reserve,draw,discarded}
