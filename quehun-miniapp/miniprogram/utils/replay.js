const names={order:'整理手牌',deal:'配牌',draw:'摸牌',rinshan:'岭上摸牌',replacement:'补摸',discard:'打出',riichi:'立直打出',
  chi:'吃',pon:'碰',kan:'明杠',ankan:'暗杠',kakan:'补杠',north:'拔北',robbed:'被抢杠'}
function frame(record,step,seat){
  const {events,result}=record,first=events[0]
  const hands=first.hands.slice(),rivers=hands.map(()=>[]),melds=hands.map(()=>[])
  let queue=first.queue,dora=first.dora
  for(const e of events.slice(1,step+1)){
    if(e.hand)hands[e.seat]=e.hand
    if(e.queue)queue=e.queue
    if(e.dora)dora=e.dora
    if(e.river!=null)rivers[e.seat][e.river]=e.replacement
    if(e.melds)melds[e.seat]=e.melds
    if(['discard','riichi'].includes(e.kind))rivers[e.seat].push(e.tile)
  }
  const e=events[step]
  return {hands,rivers,melds,queue,dora,hand:hands[seat],event:e,
    label:e?(e.kind==='skill'?'发动'+(e.name||'技能'):names[e.kind]):result.type==='ron'?'荣和':result.type==='tsumo'?'自摸':result.reason||'流局'}
}
module.exports={frame}
