// 决策只接收本家牌和公开桌面。不能把整局对象、对手暗牌或牌山传进来。
const M = require('./mahjong')
const simple = t => t < 27 && t % 9 !== 0 && t % 9 !== 8
const closed = melds => melds.every(m => m.type === 'ankan')
const meldTiles = melds => melds.flatMap(m => m.tiles)

const {makeShanten}=M

function strategy(p, table) {
  const {mode, bakaze, jikaze, indicators, fantaan, minHan, opponents, visible} = table
  const left = M.countsOf(visible).map((n,t) => mode === 3 && t > 0 && t < 8 ? 0 : Math.max(0,4-n))
  const easy = p.difficulty==='easy', hard = p.difficulty==='hard'
  const shanten = hard || table.skills?.marks.length && table.omit!=='blind' ? makeShanten() : M.shantenOf
  const closing=table.wallCount<=20
  const lead=p.score-Math.max(...opponents.map(q=>q.score??p.score))
  const protect=hard && table.late && lead>=3900
  const chase=hard && table.late && lead<=-8000
  const threats = easy ? [] : opponents.filter(q => q.riichi || hard && closing && q.open>=3)
  const honors = [27+bakaze,27+jikaze,31,32,33]
  const dora = indicators.map(i => M.doraOf(i,mode))
  const bonus = tile => Number(!!tile.red) + dora.filter(t => t === tile.t).length
  const ownRiver = new Set(p.discards.map(d => d.t))
  const safe = t => threats.filter(q => q.river.includes(t)).length

  const modern=table.skills && !table.legacyBot
  const marks=modern && table.omit!=='blind' ? table.skills.marks : []
  const known=marks.length?M.countsOf(marks.map(m=>m.t)):null
  // 搭子估价用公开余量。已查牌在听牌和一向听处单独扣除，避免再罚一次。
  const shapeLeft=marks.length?left.map((n,t)=>n+known[t]):left
  const watched=marks.length?opponents.filter(q=>q.riichi || q.open>=2).map(q=>({
    q,held:marks.filter(m=>m.target===q.seat).map(m=>m.t)
  })).filter(x=>x.held.length):[]
  function exposure(t){
    let hint=0
    for(const {q,held} of watched){
      if(q.river.includes(t))continue
      if(held.filter(x=>x===t).length>=2)hint=Math.max(hint,3)
      if(t>=27){
        if(q.riichi && held.includes(t))hint=Math.max(hint,3)
        continue
      }
      const adjacent=x=>Math.floor(x/9)===Math.floor(t/9) && held.includes(x)
      if(adjacent(t-1) && (adjacent(t-2) || adjacent(t+1)) || adjacent(t+1) && adjacent(t+2))return 4
      // 未见另一张搭子时只微调立直威胁。对手已舍两面另一端时不作两面推测。
      if(!q.riichi)continue
      const possible=x=>Math.floor(x/9)===Math.floor(t/9) && left[x]>0
      for(const d of [-1,1]){
        const edge=t+3*d
        const twoSided=Math.floor(edge/9)===Math.floor(t/9)
        const line=!twoSided || !q.river.includes(edge)
        if(adjacent(t+d) && possible(t+2*d) && line)hint=Math.max(hint,twoSided?4:1)
        else if((adjacent(t+d) && possible(t-d)) || (adjacent(t+2*d) && possible(t+d) && line))
          hint=Math.max(hint,1)
      }
    }
    return hint
  }

  // 不能为了避开侦察近张，反而交给立直家更多未过筋的两面机会。
  function lines(t,q){
    if(q.river.includes(t))return -1
    if(t>=27)return 1
    return [t-3,t+3].filter(x=>Math.floor(x/9)===Math.floor(t/9) && !q.river.includes(x)).length
  }

  // 将本座查到的牌放回对应对手的可用牌中，其他家的已知牌仍从余量扣除。
  function scoutDanger(t,q,held){
    if(q.river.includes(t))return 0
    const knownCopies=held.filter(v=>v===t).length
    const copies=left[t]+knownCopies
    // 相对危险度用于比较候选，不表示放铳概率。字牌只考虑对子和单骑。
    const same=copies===0 ? 0 : knownCopies>=2 ? .7 : copies===1 ? .07 : copies===2 ? .23 : .42
    if(t>=27)return same*(knownCopies?1.6:1)
    const possible=x=>Math.floor(t/9)===Math.floor(x/9) && (left[x]>0 || held.includes(x))
    function run(a,b){
      if(!possible(a)||!possible(b))return 0
      return held.includes(a)&&held.includes(b)?2:held.includes(a)||held.includes(b)?1.4:1
    }
    let value=same*.6+.32*run(t-1,t+1)
    for(const d of [-1,1]){
      const edge=t+d*3
      if(q.river.includes(edge) && Math.floor(edge/9)===Math.floor(t/9))continue
      value+=run(t+d,t+2*d)*(Math.floor(edge/9)===Math.floor(t/9) ? .66 : .31)
    }
    return value
  }

  // 对已查到的立直家，估算继续推进的收益，薄听和进张很少的一向听更适合收手。
  function scoutChoice(candidates,hand,melds,plain){
    const live=watched.filter(w=>w.q.riichi)
    if(!plain)return
    if(!live.length){
      // 一向听比较已扣除私查牌的进张，进张差小时保留原牌形和赤宝。
      if(threats.length || plain.sh!==1 || closing)return
      const near=candidates.filter(c=>c.sh===1 && c.base<=plain.base+8 && bonus(c.tile)<=bonus(plain.tile))
      if(near.length<2)return
      let best=plain,max=0,baseline=0
      for(const c of near){
        const types=M.typesOf(hand.filter(x=>x!==c.tile))
        const draws=improvements(types,1,melds.length)
        const worth=draws-(c.base-plain.base)
        if(c===plain)baseline=draws
        if(worth>max){max=worth;best=c}
      }
      if(max>=baseline+5)return best
      return
    }
    const value=hand.concat(meldTiles(melds)).reduce((n,x)=>n+bonus(x),0)
    const trailing=table.late && opponents.every(q=>q.score>p.score)
    const defend=bakaze>0 && lead>=3900
    const urgency=(defend ? 1.4 : trailing ? .6 : 1)*(closing?1.12:1)
    const strong=value-bonus(plain.tile)>=2 || jikaze===0
    const ready=plain.sh===0 && plain.viable && !plain.furiten
    const push=ready && (plain.outs>=4 || strong)
    const broad=plain.sh===1 && improvements(M.typesOf(hand.filter(x=>x!==plain.tile)),1,melds.length)>=14
    // 单位与舍牌估价相同，一向听和两向听之间相差 100。
    const pressure=push ? 5 : ready ? 18 : plain.sh===1 ? (strong || broad ? 27 : 76) : 120
    let best,min=Infinity
    for(const c of candidates){
      const t=c.tile.t
      let danger=0
      for(const q of threats){
        const info=live.find(w=>w.q===q)
        danger+=scoutDanger(t,q,info?.held||[])*(q.dealer?1.4:1)
      }
      if(bonus(c.tile)>bonus(plain.tile) && danger>0 && !defend)continue
      const cost=c.attack+urgency*pressure*danger+bonus(c.tile)*8
      if(cost<min){min=cost;best=c}
    }
    return best
  }

  // 能否直接荣和要逐张验役，剩余可和牌已扣侦察排除的牌。
  function waitQuietly(best){
    if(!marks.length || hard || easy || !best.outs)return false
    const pressured=watched.some(w=>w.q.riichi)
    // 有役也不必一律默听。末局落后保留追分机会，有充足巡数的好听照常进攻。
    if(table.late && lead<0)return false
    const guard=lead>=3900 && (bakaze>0 || best.outs<=3)
    if(!guard && !(pressured && (best.outs<=3 || closing)))return false
    const rest=p.hand.filter(x=>x!==best.tile)
    return best.waits.every(t=>!left[t] || legalWait(rest,p.melds,t))
  }

  // 已有役牌、可食断或染手时才考虑开门。宝牌只能在有役后加番。
  function potential(hand, melds) {
    const tiles = hand.concat(meldTiles(melds))
    const counts = M.countsOf(tiles)
    let han = honors.filter(t => counts[t] >= 3).length
    if (fantaan && tiles.every(x => simple(x.t))) han++
    const suits = new Set(tiles.filter(x => x.t < 27).map(x => Math.floor(x.t/9)))
    if (suits.size === 1) han += tiles.some(x => x.t >= 27) ? 2 : 5
    return han && han + tiles.reduce((sum,t) => sum + bonus(t),0) >= minHan
  }

  // 开门后听牌时逐一按真实役种和番缚验算，不能把宝牌当作役。
  function legalWait(hand, melds, t) {
    const score = M.score({
      handTiles: hand.concat({t}), handTypes: M.typesOf(hand).concat(t),
      melds, winTile:t, tsumo:false, dealer: jikaze===0,
      ctx:{mode,bakaze,jikaze,fantaan,north:p.north||0,doraIndicators:indicators}
    })
    return score.han >= minHan && score.yaku.some(y => y.name !== '宝牌')
  }

  function evaluate(hand, melds, discard) {
    const types = M.typesOf(hand)
    const sh = shanten(types, melds.length)
    const waits = sh <= 0 ? M.legalWaits(hand,melds,mode) : []
    const furiten = waits.some(t => t===discard?.t || ownRiver.has(t))
    let outs = 0
    for (const t of waits) {
      if (left[t] && (closed(melds) || legalWait(hand, melds, t))) outs += left[t]
    }
    const viable = waits.length ? outs > 0 : closed(melds) || potential(hand, melds)
    return {sh, outs, furiten, viable, waits}
  }

  // 只数当前可见信息下尚未出现的牌。主要用于接近听牌时的同向听比较。
  function improvements(types, sh, meldCount) {
    let total=0
    for(let t=0;t<34;t++){
      if(left[t] && shanten(types.concat(t),meldCount)<sh) total+=left[t]
    }
    return total
  }

  // 现物对相应立直者安全。筋与字牌剩余张数仅提供风险估计。
  function risk(t) {
    let value=0
    for(const q of threats){
      if(q.river.includes(t)) continue
      if(t>=27) value += left[t]===0 ? 0.08 : left[t]===1 ? 0.35 : 0.8
      else {
        const lines=[t-3,t+3].filter(x=>Math.floor(x/9)===Math.floor(t/9))
        value += lines.every(x=>q.river.includes(x)) ? 0.55 : simple(t) ? 1 : 0.8
      }
    }
    return value
  }

  function select(hand, melds, avoid=[], compareDraws=false, collect) {
    const counts = M.countsOf(hand)
    const seen = new Set(), candidates=[]
    let best,plain
    for (const tile of hand) {
      const t=tile.t, key=t*2+Number(!!tile.red)
      if (seen.has(key) || avoid.includes(t)) continue
      seen.add(key)
      const rest = hand.filter(x => x!==tile)
      const v = evaluate(rest, melds, tile)
      // 同向听优先活听、保留红五和宝牌，以及仍有进张的搭子。
      let keep = bonus(tile)*9 + (counts[t]>1 ? 5 : 0)
      if (honors.includes(t)) keep += shapeLeft[t] >= 2 ? 3 : 0
      if (t<27) for (const k of [-2,-1,1,2]) {
        const u=t+k
        if (Math.floor(u/9)!==Math.floor(t/9) || !counts[u]) continue
        const gap=k/2
        if (Math.abs(k)===2) keep += shapeLeft[t+gap] * 0.5
        else keep += [t-k,u+k].reduce((n,x) => n+(Math.floor(x/9)===Math.floor(t/9)?shapeLeft[x]:0),0)*0.65
      }
      const danger = hard ? risk(t) : threats.length-safe(t)
      const defense=hard?(protect?1.8:chase ? .65 : 1)*(closing?1.3:1):1
      const penalty = defense * danger * (v.sh>=2 ? 155 : v.sh===1 ? (hard?68:42) : 12)
      const base = easy ? 30*v.sh + (counts[t]>1?5:0) + (simple(t)?2:0) + (v.viable?0:25)
        : 100*v.sh + keep + penalty - (hard?5:4)*v.outs + (v.furiten?32:0) + (v.viable?0:110)
      const candidate={...v,base,attack:base-penalty,cost:base+(watched.length?exposure(t):0),tile}
      if(!plain || base<plain.base)plain=candidate
      candidates.push(candidate)
      if (!best || candidate.cost < best.cost) best = candidate
    }
    if(collect)collect.push(...candidates)
    // 独立技力桌沿用原先的搭子比较。扣点桌在普通选牌完成后单独评估。
    if(compareDraws && table.economy!=='B' && table.skills?.tide && !threats.length && plain?.sh>=1){
      const peek=table.skills.tide
      let value=-Infinity,chosen
      for(const c of candidates){
        if(c.sh!==plain.sh || c.base>plain.base+7 || bonus(c.tile)>bonus(plain.tile) || !c.viable)continue
        const after=hand.filter(x=>x!==c.tile).concat(peek)
        if(shanten(M.typesOf(after),melds.length)>=plain.sh)continue
        // 仅用当时买到的快照模拟下次舍牌。比较有效待牌，排除按此次切牌会振听的路线。
        const projected=select(after,melds)
        if(!projected?.viable || projected.furiten || projected.waits.includes(c.tile.t))continue
        const score=projected.outs*2-projected.cost*.25-c.cost
        if(score>value){value=score;chosen=c}
      }
      if(chosen)return chosen
    }
    if(compareDraws && !hard && !easy && marks.length){
      const informed=scoutChoice(candidates,hand,melds,plain)
      if(informed)return informed
    }
    // 一向听时，只在接近的候选间比较侦察实际排除的进张，避免因无关牌改打法。
    if (compareDraws && !hard && !easy && best?.sh===1 && marks.length) {
      const near=candidates.filter(c=>c.sh===1 && c.cost<=best.cost+8)
      if(near.length>1)for(const c of near){
        const types=M.typesOf(hand.filter(x=>x!==c.tile))
        let lost=0
        for(const {t} of marks){
          if(left[t]>1 && known[t]<2)continue
          if(shanten(types.concat(t),melds.length)<1)lost+=left[t]===0 || known[t]>=2?3:1
        }
        c.cost+=Math.min(6,lost)
        if(c.cost<best.cost)best=c
      }
    }
    if (hard && compareDraws && best && best.sh>0 && best.sh<=2) {
      const near=candidates.filter(c=>c.sh===best.sh && c.cost<=best.cost+22)
        .sort((a,b)=>a.cost-b.cost).slice(0,4)
      if(near.length>1){
        for(const c of near){
          const types=M.typesOf(hand.filter(x=>x!==c.tile))
          c.cost-=1.4*improvements(types,c.sh,melds.length)
          if(c.cost<best.cost)best=c
        }
      }
    }
    if(watched.length && !hard && best!==plain && best.sh>=plain.sh && threats.some(q=>
      q.riichi && lines(best.tile.t,q)>lines(plain.tile.t,q)))return plain
    return best
  }

  // 解围可把最后一次摸切推迟一巡。只有避险、改良听牌或留下有效摸牌时才值得推迟。
  function escape(){
    const draw=p.hand.find(x=>x.id===p.drawnId)
    const forced=evaluate(p.hand.filter(t=>t!==draw),p.melds,draw)
    const best=select(p.hand,p.melds,[],true)
    const safer=safe(best.tile.t)>safe(draw.t)
    const improve=best.viable && (best.sh<forced.sh || best.sh===0 &&
      !best.furiten && (forced.furiten || best.outs>forced.outs))
    const keep=best.tile!==draw && (safer || improve || best.sh===forced.sh && bonus(draw)>bonus(best.tile))
    return {tileId:keep?best.tile.id:p.drawnId,urgent:safer || improve,sh:forced.sh}
  }

  // B 桌优先把信息留给能换听口的选择。付费前只对手牌和可见余量枚举。
  function tidePlan(){
    const choices=[]
    const base=select(p.hand,p.melds,p.forbidden?.length?p.forbidden:p.botAvoid,true,choices)
    if(!base)return
    const paid=table.skills.tide
    const fee=table.skills.items.find(x=>x.id==='tide').cost
    const routes=new Map()
    const closedHand=closed(p.melds)
    const points=p.score-(paid?0:fee)
    for(const c of choices){
      if(c.sh!==0 || !c.outs || c.furiten && !closedHand)continue
      if(threats.length && safe(c.tile.t)<threats.length)continue
      const rest=p.hand.filter(x=>x!==c.tile)
      for(const t of c.waits){
        if(!left[t] || paid && t!==paid.t)continue
        const tile=paid || {t}
        const riichi=closedHand && points>=1000
        const sc=M.score({handTiles:rest.concat(tile),handTypes:M.typesOf(rest).concat(t),melds:p.melds,
          winTile:t,tsumo:true,dealer:jikaze===0,ctx:{mode,bakaze,jikaze,fantaan,riichi,ippatsu:riichi,doraIndicators:indicators}})
        if(sc.han<minHan || !sc.yaku.some(y=>y.name!=='宝牌'))continue
        const value=jikaze===0 ? sc.payments.tsumoAll*3 : sc.payments.tsumoDealer+2*sc.payments.tsumoNon
        if(c.furiten && (value<5200 || threats.length || base.waits.includes(t)))continue
        const old=routes.get(t)
        if(!old || value>old.value || value===old.value && c.cost<old.choice.cost)routes.set(t,{value,choice:c})
      }
    }
    let extra=0
    for(const [t,r] of routes)if(!base.waits.includes(t))extra+=left[t]*r.value
    const unseen=left.reduce((a,b)=>a+b,0)
    // 未见牌不是牌山。以会发生鸣牌、改摸或提前和牌为由给增量打折，
    // 还要扣除常规听口原有的获胜机会。系数是决策权重，不代表实际命中率。
    const discount=opponents.some(q=>q.open>=2 || q.wind!=null) ? .38 : .48
    const guard=table.late && opponents.some(q=>p.score>=q.score && p.score-q.score<=fee)
    const buy=!guard && points>=1000 && extra*discount>fee*unseen
    const alternative=[...routes.values()].find(r=>r.choice.tile.t!==base.tile.t)?.choice
    const exact=paid && routes.get(paid.t)
    let choice=exact?.choice || base
    if(paid && !exact && base.sh===1 && !threats.length){
      // 只在同向听且不多拆宝牌的路线中寻找能转入活听的形状。
      let best=-Infinity
      for(const c of choices){
        if(c.sh!==1 || c.cost>base.cost+6 || bonus(c.tile)>bonus(base.tile))continue
        const after=p.hand.filter(x=>x!==c.tile).concat(paid)
        if(shanten(M.typesOf(after),p.melds.length)!==0)continue
        const next=select(after,p.melds)
        if(!next?.outs || next.furiten || next.waits.includes(c.tile.t))continue
        const worth=next.outs*2-c.cost
        if(worth>best){best=worth;choice=c}
      }
    }
    return {base,buy,choice,alternative,exact}
  }

  // 私有视图只给本座可操作的牌面。未付费时只谈手牌分支，不返回任何预测。
  function tideGuide(){
    if(p.riichi || p.magic.lock)return {kind:'forced'}
    const plan=tidePlan()
    if(!plan)return
    const face=c=>({t:c.tile.t,red:!!c.tile.red})
    const {base,choice,alternative,buy,exact}=plan
    const usual=face(base)
    if(!table.skills.tide)return {kind:'before',usual,other:alternative?face(alternative):null,buy}
    return {kind:exact?'wait':choice!==base?'shape':'keep',usual,cut:face(choice),
      furiten:choice.furiten,riichi:!!exact && closed(p.melds) && p.score>=1000}
  }

  function discard() {
    if (mode===2) {
      if(easy)return {tileId:p.queue[0]?.id}
      const waits = M.waitsOf(M.typesOf(p.hand),0)
      const danger = x => (waits.includes(x.t)?100:0) + (opponents[0].river.includes(x.t)?0:10)
        + bonus(x) + (hard ? 3*risk(x.t) + left[x.t] : 0)
      const tile = p.queue.slice().sort((a,b)=>danger(a)-danger(b))[0]
      return {tileId:tile?.id}
    }
    if (p.magic?.escaping)return {tileId:escape().tileId}
    if (p.riichi || p.magic?.lock) return {tileId:p.drawnId}
    const plan=table.economy==='B' && table.skills?.tide && p.drawnId!=null && !p.rinshan ? tidePlan() : null
    const best = plan?.choice || select(p.hand,p.melds,p.forbidden?.length?p.forbidden:p.botAvoid,true) || select(p.hand,p.melds,p.forbidden)
    return {tileId:best?.tile.id, riichi:!!best && !p.magic?.forced && closed(p.melds) && p.score>=1000 &&
      best.outs>0 && (!best.furiten || !!plan?.exact) && table.wallCount>=4 && !(protect && threats.length && best.outs<4) && !waitQuietly(best)}
  }

  function call(tile, opts) {
    if (mode===2 || p.riichi || !table.wallCount) return null
    const before=shanten(M.typesOf(p.hand),p.melds.length)
    if (before===0 || (threats.length && before>1)) return null
    const choices=[]
    const t=tile.t
    if (opts.kan && !threats.length) choices.push(['kan',[t,t,t]])
    if (opts.pon) choices.push(['pon',[t,t]])
    for (const run of opts.chi||[]) choices.push(['chi',run.filter(x=>x!==t)])
    let choice=null, bestCost=Infinity
    for (const [type,need] of choices) {
      const rest=p.hand.slice()
      const taken=need.map(x=>rest.splice(rest.findIndex(z=>z.t===x),1)[0])
      const tiles=[tile,...taken].sort((a,b)=>a.t-b.t)
      const melds=p.melds.concat({type,tiles})
      const avoid=[t]
      if(type==='chi' && (tiles[0].t===t || tiles[2].t===t)){
        const other=t+(tiles[0].t===t?3:-3)
        if(Math.floor(other/9)===Math.floor(t/9)) avoid.push(other)
      }
      const v=type==='kan'?evaluate(rest,melds):select(rest,melds,avoid)
      if(!v?.viable || v.furiten || v.sh>before) continue
      const valueHonor=honors.includes(t) && type!=='chi'
      if(v.sh===before && type!=='kan' && !valueHonor) continue
      if(threats.length && (v.sh!==0 || safe(v.tile.t)!==threats.length)) continue
      const cost=100*v.sh - 4*v.outs - (valueHonor?10:0) - (type==='kan'?5:0)
      if(cost < bestCost){
        bestCost=cost
        choice={seat:p.seat,type,data:{ids:taken.map(x=>x.id)},avoid}
      }
    }
    return choice
  }

  function kan(ankans, kakans) {
    if (mode===2 || threats.length || (!ankans.length && !kakans.length)) return null
    const baseline=p.riichi ? 0 : select(p.hand,p.melds).sh
    for(const t of ankans){
      const tiles=p.hand.filter(x=>x.t===t)
      const v=evaluate(p.hand.filter(x=>x.t!==t),p.melds.concat({type:'ankan',tiles}))
      if(v.sh<=baseline && (v.sh>0 || v.outs)) return {action:'ankan',tileType:t}
    }
    for(const meld of kakans){
      const idx=p.melds.indexOf(meld)
      const tile=p.hand.find(x=>x.t===meld.tiles[0].t)
      const melds=p.melds.map(m=>m===meld?{...m,type:'kakan',tiles:m.tiles.concat(tile)}:m)
      const v=evaluate(p.hand.filter(x=>x!==tile),melds)
      if(v.sh<=baseline && v.viable) return {action:'kakan',meldIndex:idx}
    }
    return null
  }
  // 摸牌前只能估算公开河牌，不能比较将摸到的牌。
  function recover(menu,cash){
    const base=evaluate(p.hand,p.melds)
    if(!base.sh || cash && (base.sh>1 || p.score<3000))return
    let best,score=-Infinity
    for(const river of menu.recent){
      const old=p.discards[river]
      const hand=p.hand.concat(old)
      if(shanten(M.typesOf(hand),p.melds.length)>=base.sh)continue
      const next=select(hand,p.melds)
      if(!next || next.tile===old || next.sh>=base.sh || next.furiten || !next.viable)continue
      if(threats.length && safe(next.tile.t)<threats.length && next.sh>0)continue
      const value=next.outs+bonus(old)*4-next.cost
      if(value>score){best={id:'swallow',river};score=value}
    }
    return best
  }

  // 按实际将打出的牌估算能吃进多少张。只纳入能降向听、可合法跟打且有役路的吃法。
  function usefulChi(cash){
    const chosen=discard()
    if(chosen.riichi)return false
    const rest=p.hand.filter(t=>t.id!==chosen.tileId)
    const before=shanten(M.typesOf(rest),p.melds.length)
    if(before<1 || before>2)return false
    // B 桌每次都要付点。只为已开门或能马上听牌的明确役路买借吃。
    if(cash && (before!==1 || !p.melds.length && rest.some(t=>!simple(t.t)) ||
       table.late && lead>=3900))return false
    const minimum=cash?8:6
    let outs=0
    for(let t=0;t<27;t++){
      if(!left[t])continue
      for(const run of M.chiOptions(M.typesOf(rest),t,4)){
        const hand=rest.slice()
        const tiles=run.map(v=>v===t?{t}:hand.splice(hand.findIndex(x=>x.t===v),1)[0])
        const melds=p.melds.concat({type:'chi',tiles})
        if(shanten(M.typesOf(hand),melds.length)>=before)continue
        const avoid=[t]
        if(t!==run[1]){
          const edge=t===run[0]?t+3:t-3
          if(Math.floor(edge/9)===Math.floor(t/9))avoid.push(edge)
        }
        const next=select(hand,melds,avoid)
        if(!next || next.sh>=before || !next.viable || next.furiten || cash && next.outs<4)continue
        outs+=left[t]
        if(outs>=minimum)return true
        break
      }
    }
    return false
  }
  function flexible(sh){
    const first=select(p.hand,p.melds)
    if(!first || first.sh!==sh)return false
    const other=select(p.hand,p.melds,[first.tile.t])
    return other?.sh===sh && other.viable && other.base<=first.base+7 &&
      bonus(other.tile)<=bonus(first.tile) && (simple(first.tile.t)||simple(other.tile.t))
  }

  function insure(available,cash){
    const threatsNow=opponents.filter(q=>q.riichi || q.open>=3)
    const alert=threatsNow.length || closing && opponents.some(q=>q.open>=2)
    const test=available('cicada') && alert && (!cash || threatsNow.length && p.score>=2000)
    const callers=opponents.filter(q=>!q.riichi && (q.wind===p.seat || q.open>=2))
    const seal=available('seal') && callers.length && (!cash || closing && lead>=0)
    if(!test && !seal)return
    const primary=discard()
    const tile=p.hand.find(t=>t.id===primary.tileId)
    if(!tile)return
    if(test && (!threatsNow.length || threatsNow.some(q=>!q.river.includes(tile.t))) &&
        (!cash || threatsNow.some(q=>q.riichi && !q.river.includes(tile.t) &&
          (simple(tile.t) && lines(tile.t,q)>0 || exposure(tile.t)>1)))){
      const safer=p.hand.filter(t=>t.t!==tile.t && !p.forbidden?.includes(t.t))
      const danger=t=>threatsNow.reduce((n,q)=>n+Number(!q.river.includes(t.t)),0)*5+
        risk(t.t)+Number(simple(t.t))+left[t.t]/4+exposure(t.t)
      safer.sort((a,b)=>danger(a)-danger(b)||bonus(a)-bonus(b))
      if(safer.length && danger(safer[0])<danger(tile) && !primary.riichi)
        return {id:'cicada',ids:[tile.id,safer[0].id]}
    }
    if(seal && !primary.riichi && callers.some(q=>!q.river.includes(tile.t) &&
       (tile.t<27 && (q.wind===p.seat || (q.seat-p.seat+4)%4===1) ||
        left[tile.t]>=2 && (honors.includes(tile.t) || bonus(tile)))))
      return {id:'seal',ids:[tile.id]}
  }

  // 与真人共用技能菜单。只以可见牌估算进张、目标威胁及点差。
  function skill(){
    const menu=table.skills
    if(!menu || table.omit==='all')return
    const available=id=>menu.items.find(it=>it.id===id && !it.reason && table.omit!==id)
    if(!menu.items.some(it=>!it.reason))return
    const cash=table.economy==='B', behind=lead<=-6000
    const pay=(!cash || (p.score>7000 && (behind || table.late && lead<0)))
    if(available('swallow'))return recover(menu,cash)
    if(available('rescue') && (!cash || p.score>1200)){
      const choice=escape()
      // 尾巡只为当前避险或改善牌形付费。安稳听牌时保留费用。
      const ready=choice.sh===1 || !cash && choice.sh>1 && p.magic.lock===2
      if(choice.urgent || table.wallCount>=4 && (threats.length || ready))return {id:'rescue'}
    }
    if(available('pact') && table.wallCount>=4 && (!cash || pay && menu.remaining>=3 &&
       (!modern || table.wallCount>=16 && table.late)))return {id:'pact'}
    if(available('cicada') || available('seal')){
      const protection=insure(available,cash)
      if(protection)return protection
    }
    const targets=menu.targets.map(t=>({...t,...opponents.find(o=>o.seat===t.seat)}))
    // 末局先看能否跨过相邻名次，避免只要有人领先就锁同一人。
    const weight=q=>Number(q.dealer)*2+q.open*2+Number(q.riichi)*5+
      (modern ? (table.late && Math.abs(q.score-p.score)<=8000?3:0)+
        Math.max(-1,Math.min(2,(q.score-p.score)/6000)) : q.score/6000)
    targets.sort((a,b)=>weight(b)-weight(a) || (a.seat-p.seat+4)%4-(b.seat-p.seat+4)%4)
    const lock=targets.find(t=>t.lock)
    const attack=table.late || lock?.open || (behind && lock?.dealer)
    const reserve=!p.lockUsed && (behind || table.late || lock?.open)
    if(available('lock') && pay && (!modern || !cash || Math.abs(lock?.score-p.score)<8000) && table.wallCount>=28 && lock && attack && (!cash || table.late && behind))
      return {id:'lock',target:lock.seat}
    const forge=available('reforge')
    const back=available('rollback')
    if((forge || back) && !threats.length && !closing){
      const counts=M.countsOf(p.hand)
      const value=x=>bonus(x)*6+(counts[x.t]-1)*4+Number(honors.includes(x.t))+
        (x.t>=27?0:[-2,-1,1,2].reduce((v,k)=>v+
          (Math.floor((x.t+k)/9)===Math.floor(x.t/9) && counts[x.t+k]?3-Math.abs(k):0),0))
      const sorted=p.hand.slice().sort((a,b)=>value(a)-value(b))
      const worst=sorted[0], sh=shanten(M.typesOf(p.hand),p.melds.length)
      if(back && sh>0 && sh<=(modern?3:2) && (!cash || pay && table.late) && value(worst)<=4){
        // 先比较向听，再分别验证回填河牌和本巡舍牌不会造成振听。
        for(const i of menu.river.slice(-5)){
          const old=p.discards[i]
          if(!modern && value(old)<-2)continue
          const hand=sorted.slice(1).concat(old)
          if(shanten(M.typesOf(hand),p.melds.length)>=sh)continue
          const best=select(hand,p.melds)
          if(best && best.sh<sh && best.viable && !best.furiten &&
             (best.sh || !M.legalWaits(hand.filter(t=>t!==best.tile),p.melds,mode).includes(worst.t)))
            return {id:'rollback',river:i,tileId:worst.id}
        }
      }
      if(forge && sh>=1 && (!cash || pay && sh>=2)){
        const junk=sorted.filter(t=>value(t)<=1)
        // 至少留一张自然打出。边缘手不为孤张耗光后续回溯、契约的预算。
        const n=Math.min(forge.max,cash?1:sh>=4?3:sh>=3?2:1,junk.length-Number(!!modern))
        // 两向听通常等回溯。首摸只解救很散的手，留一张自然切，避免空选。
        const isolated=junk.filter(t=>value(t)===0).length
        const save=modern && (sh===1 || (cash ? sh<3 || !behind :
          (sh===2 && isolated<3) || (p.magic.draws===1 && sh<4) || (sh===3 && isolated<2)))
        if(!save && n>0 && (!reserve || p.magic.draws>=4) && (sh>1 || junk.length>=2) &&
           (p.magic.draws>=2 || junk.length>=5) && (!cash || p.magic.draws>=3 && table.late))
          return {id:'reforge',ids:junk.slice(0,n).map(t=>t.id)}
      }
    }
    if(!threats.length && !p.riichi && !p.magic.lock && (available('wind') || available('tide'))){
      const sh=shanten(M.typesOf(p.hand),p.melds.length)
      if(available('wind') && sh>=1 && sh<=2 && table.wallCount>=6 &&
         (p.melds.length || potential(p.hand,p.melds) || sh===1 && p.hand.filter(t=>!simple(t.t)).length<=2)){
        const target=targets.filter(q=>!q.riichi && [1,2].includes((q.seat-p.seat+4)%4))
          .sort((a,b)=>a.open-b.open || (a.seat-p.seat+4)%4-(b.seat-p.seat+4)%4)[0]
        if(target && usefulChi(cash))
          return {id:'wind',target:target.seat}
      }
      if(!cash && available('tide') && sh>=1 && sh<=2 && table.wallCount>=8 &&
         (!reserve || menu.funds-available('tide').cost>=4400) && flexible(sh))
        return {id:'tide'}
    }
    if(cash && available('tide') && !p.riichi && !p.magic.lock &&
        shanten(M.typesOf(p.hand),p.melds.length)===0 && tidePlan()?.buy)return {id:'tide'}
    if(modern){
      if(!available('scout') || p.riichi || p.magic.lock || table.wallCount<2)return
      const used=p.magic.uses.scout||0
      const unknown=targets.filter(q=>q.slots.length && !menu.marks.some(m=>m.target===q.seat))
      const noSafe=q=>q.riichi && !p.hand.some(t=>q.river.includes(t.t))
      // 先补没有现物的立直家，庄家优先。副露威胁优先查三组以上。
      const threat=unknown.find(q=>noSafe(q) && q.dealer) || unknown.find(noSafe) ||
        unknown.find(q=>q.riichi) || unknown.find(q=>q.open>=3) || unknown.find(q=>q.open>=2)
      const target=threat || unknown[0]
      if(!target || used>=2 || used && !target.riichi)return
      // 留下契约或强锁预算。扣点桌只在缺少现物、临近终盘时购买情报。
      const defend=noSafe(target)
      if(used && !defend)return
      if(cash){
        if(!defend || !closing || p.score<=2000 || used)return
      }else{
        const leftOver=menu.funds-available('scout').cost
        if(!closing && !defend && leftOver<(reserve?4400:1000))return
        if(!threat){
          if(used || table.wallCount<8 || leftOver<2000)return
          const sh=shanten(M.typesOf(p.hand),p.melds.length)
          const approach=sh===1 && p.magic.draws>=4 && table.wallCount<=52 && table.wallCount>=12
          // 临近收局或领先且已听牌时，先核实待牌余量，再决定是否立直。
          const ready=sh===0 && closed(p.melds) && (lead>=3900 || closing && !table.late)
          if(!approach && !ready)return
        }
      }
      return {id:'scout',target:target.seat,slot:target.slots[target.slots.length-1]}
    }
    // 仅旧版回放使用历史策略。
    const dangerous=targets.filter(q=>q.slots.length && (q.riichi || q.open>=2 || closing))
    const scout=dangerous.find(q=>q.riichi && !menu.marks.some(m=>m.target===q.seat)) || dangerous[0]
    if(available('scout') && scout && (!cash || behind && table.late && scout.riichi && p.score>12000) &&
       !p.riichi && !p.magic.lock && (!p.magic.uses.scout || threats.length && p.magic.uses.scout<2))
      return {id:'scout',target:scout.seat,slot:scout.slots[scout.slots.length-1]}
  }
  return {call,discard,kan,skill,tideGuide}
}
module.exports={strategy}
