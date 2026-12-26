// 一局一份动作序列。仅保存牌面，不记录实体编号、用户标识或未摸到的牌。
const encode=t=>t.t+(t.red?34:0)+(t.hidden?68:0)
function start(g){
  g.recordNo=(g.recordNo||0)+1
  g.record=[{kind:'deal',hands:g.players.map(p=>p.hand.map(encode)),
    scores:g.players.map(p=>p.score),dora:g.doraIndicators.slice()}]
  if(g.mode===2)g.record[0].queues=g.players.map(p=>p.queue.map(encode))
}
function event(g,kind,p,tile,group){
  if(!g.record)return
  const row={kind,seat:p.seat}
  if(tile)row.tile=encode(tile)
  if(group)row.group=group.map(encode)
  if(p.melds.length)row.melds=p.melds.map(m=>m.tiles.map(encode))
  if(kind==='rinshan')row.dora=g.doraIndicators.slice()
  row.hand=p.hand.map(encode)
  if(g.mode===2)row.queue=p.queue.map(encode)
  g.record.push(row)
}
function order(g,p){
  if(!g.record)return
  for(let i=g.record.length-1;i>0 && g.record[i].kind==='order';i--){
    if(g.record[i].seat===p.seat){
      g.record.splice(i,1)
      break
    }
  }
  event(g,'order',p)
}
// 先按座位过滤，再下发结算。普通对局对手的摸牌只给牌背。
function view(g,seat){
  if(!g.record || g.phase!=='end' || g.aborted)return null
  const visible=x=>g.settings.washizu && x<68?x:null
  return g.record.map(r=>{
    if(r.kind==='deal')return {kind:r.kind,dora:r.dora,scores:r.scores,
      hands:r.hands.map((hand,i)=>i===seat?hand:hand.map(visible)),queue:r.queues?.[seat]||[]}
    const out={kind:r.kind,seat:r.seat}
    if(r.dora)out.dora=r.dora
    if(r.name)out.name=r.name
    if(r.river!=null){out.river=r.river;out.replacement=r.replacement}
    if(r.melds)out.melds=r.melds.map(m=>m.map(x=>x%68))
    if(r.group)out.group=r.group.map(x=>x%68)
    if(r.tile!=null)out.tile=['draw','rinshan','replacement'].includes(r.kind) ?
      (r.seat===seat?r.tile:visible(r.tile)) : r.tile%68
    if(r.seat===seat){
      out.hand=r.hand
      if(r.queue)out.queue=r.queue
    }else if(g.settings.washizu)out.hand=r.hand.map(visible)
    return out
  })
}
module.exports={start,event,view,order}
