// 估算只使用个人视图，手牌已包括即将舍出的那一张。
const M=require('./mahjong')
const Table=require('./table')

// 现物只对相应对手成立。返回种类数，不能把同一张手牌对两家的安全性相加。
function safeKinds(me,rivals){
  if(!rivals.length)return 0
  return new Set((me.hand||[]).filter(x=>!me.forbidden?.includes(x.t) &&
    (!me.riichi && !me.magic?.lock || x.id===me.drawnId) &&
    rivals.every(q=>q.discards.some(d=>d.t===x.t))).map(x=>x.t)).size
}
function scoutNote(g,me,t,info,declaring){
  if(g.meSeat!==me.seat || !g.skills?.marks.length || me.riichi || me.magic?.lock)return ''
  const threats=g.players.filter(q=>q.seat!==me.seat && q.riichi)
  if(threats.length && threats.some(q=>g.skills.marks.some(m=>m.target===q.seat))){
    if(threats.every(q=>q.discards.some(d=>d.t===t)))return '对立直家均为现物'
    const n=safeKinds(me,threats)
    return (threats.length>1?'共通':'立直家')+'现物 '+n+' 种'
  }
  // 已选立直时的番数不能用来证明默听有役。
  if(!declaring && info.waits.length && info.left>0 && me.melds.every(m=>m.type==='ankan') &&
     info.rows.every(r=>!r.left || r.state==='有役'))return '可默听 · 未见 '+info.left+' 张'
  return ''
}

function risk(g,me,t){
  const rivals=g.players.filter(p=>p.seat!==me.seat)
  const threats=rivals.filter(p=>p.riichi || p.melds.length>=3)
  const exposed=rivals.reduce((n,p)=>n+(p.visibleHand||[]).filter(x=>x && x.t===t).length,0)
  const risky=threats.filter(p=>!p.discards.some(d=>d.t===t))
  const mark=!threats.length?'无明显威胁':!risky.length?'对威胁家为现物':
    risky.some(p=>p.riichi && t<27 && t%9>0 && t%9<8)?'较危险':'留意放铳'
  if(g.meSeat===me.seat && g.skills?.marks.length){
    // 侦察线索单独显示，不能覆盖公开风险。现物只对相应对手成立。
    let clue
    for(const q of rivals){
      if(!(q.riichi || q.melds.length>=2) || q.discards.some(d=>d.t===t))continue
      const related=g.skills.marks.filter(m=>m.target===q.seat && (t===m.t ||
        t<27 && Math.floor(t/9)===Math.floor(m.t/9) && Math.abs(m.t-t)<=2))
      if(!related.length)continue
      const pair=related.filter(m=>m.t===t).length>=2
      const has=i=>related.some(m=>m.t===t+i)
      const run=has(-1) && (has(-2)||has(1)) || has(1) && has(2)
      const priority=2*Number(!!q.riichi)+Number(pair||run)
      if(!clue || priority>clue.priority){
        const near=related.find(m=>run?m.t!==t:m.t===t)||related[0]
        const hint=run?'两张可搭':pair?'同牌两张':near.t===t?'同牌仅供参考':'近张仅供参考'
        clue={near,hint,priority}
      }
    }
    if(clue)return {exposed,mark,near:clue.near,hint:clue.hint}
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
module.exports={analyze,risk,safeKinds,scoutNote}
