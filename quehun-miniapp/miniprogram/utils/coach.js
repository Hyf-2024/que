// 估算只使用个人视图，手牌已包括即将舍出的那一张。
const M=require('./mahjong')
const Table=require('./table')

function risk(g,me,t){
  const rivals=g.players.filter(p=>p.seat!==me.seat)
  const threats=rivals.filter(p=>p.riichi || p.melds.length>=3)
  const exposed=rivals.reduce((n,p)=>n+(p.visibleHand||[]).filter(x=>x && x.t===t).length,0)
  const risky=threats.filter(p=>!p.discards.some(d=>d.t===t))
  const mark=!threats.length?'无明显威胁':!risky.length?'对威胁家为现物':
    risky.some(p=>p.riichi && t<27 && t%9>0 && t%9<8)?'较危险':'留意放铳'
  if(g.meSeat===me.seat && g.skills?.marks.length){
    // 舍牌的现物属性优先。侦察只表明对方持有邻张，不能据此断言听牌。
    const near=g.skills.marks.find(m=>{
      const q=rivals.find(p=>p.seat===m.target)
      return q && (q.riichi || q.melds.length>=2) && !q.discards.some(d=>d.t===t) &&
        (m.t===t || t<27 && Math.floor(m.t/9)===Math.floor(t/9) && Math.abs(m.t-t)<=2)
    })
    if(near)return {exposed,mark:'留意侦察'+(near.t===t?'同牌':'近张'),near}
  }
  return {exposed,mark}
}
function analyze(g,me,discard,riichi){
  const hand=me.hand.filter(x=>x.id!==discard.id)
  const info=Table.analyze(g,me,hand)
  const types=M.typesOf(hand)
  const danger=risk(g,me,discard.t)
  if(!info.waits.length){
    const left=Table.remaining(g,me)
    const shanten=M.makeShanten()
    const rows=[]
    for(let t=0;t<34;t++){
      if(!left[t] || shanten(types.concat(t),me.melds.length)>=info.sh)continue
      // 一向听时排除仅能进入第五张同牌假听的进张。
      if(info.sh===1 && !hand.some(x=>M.isTenpai(hand.filter(y=>x!==y).concat({t}),me.melds,g.mode)))continue
      rows.push({t,left:left[t]})
    }
    return {...info,rows,left:rows.reduce((n,r)=>n+r.left,0),danger}
  }
  const furiten=info.waits.some(t=>t===discard.t || me.discards.some(x=>x.t===t)) || !!me.temporaryFuriten
  const dealer=g.dealer===me.seat
  for(const row of info.rows){
    const score=tsumo=>M.score({handTypes:types.concat(row.t),handTiles:hand.concat({t:row.t}),winTile:row.t,
      tsumo,dealer,melds:me.melds,ctx:{mode:g.mode,bakaze:g.round.bakaze,jikaze:me.jikaze,
        riichi:!!(me.riichi||riichi),doraIndicators:g.doraIndicators,north:me.north||0,fantaan:g.settings.fantaan}})
    const ron=score(false), draw=score(true)
    const pays=draw.payments
    row.state=!row.left?'绝张':furiten?'振听':!ron.base?'无役':ron.han<g.minHan?'番不足':'有役'
    row.ron=ron.base && ron.han>=g.minHan && !furiten ? ron.han+'番 '+ron.payments.ron+'点':'不可荣和'
    const total=dealer?pays.tsumoAll*(g.players.length-1):pays.tsumoDealer+pays.tsumoNon*(g.players.length-2)
    row.draw=draw.base && draw.han>=g.minHan?draw.han+'番 '+total+'点':'无役或番不足'
  }
  return {...info,danger,furiten}
}
module.exports={analyze,risk}
