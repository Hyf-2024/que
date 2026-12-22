// 决策只接收本家牌和公开桌面。不能把整局对象、对手暗牌或牌山传进来。
const M = require('./mahjong')
const simple = t => t < 27 && t % 9 !== 0 && t % 9 !== 8
const closed = melds => melds.every(m => m.type === 'ankan')
const meldTiles = melds => melds.flatMap(m => m.tiles)

function strategy(p, table) {
  const {mode, bakaze, jikaze, indicators, fantaan, minHan, opponents, visible} = table
  const left = M.countsOf(visible).map((n,t) => mode === 3 && t > 0 && t < 8 ? 0 : Math.max(0,4-n))
  const threats = opponents.filter(q => q.riichi)
  const honors = [27+bakaze,27+jikaze,31,32,33]
  const dora = indicators.map(i => M.doraOf(i,mode))
  const bonus = tile => Number(!!tile.red) + dora.filter(t => t === tile.t).length
  const ownRiver = new Set(p.discards.map(d => d.t))
  const safe = t => threats.filter(q => q.river.includes(t)).length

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
      ctx:{mode,bakaze,jikaze,fantaan,doraIndicators:indicators}
    })
    return score.han >= minHan && score.yaku.some(y => y.name !== '宝牌')
  }

  function evaluate(hand, melds, discard) {
    const types = M.typesOf(hand)
    const sh = M.shantenOf(types, melds.length)
    const waits = sh <= 0 ? M.waitsOf(types, melds.length) : []
    const furiten = waits.some(t => t===discard?.t || ownRiver.has(t))
    let outs = 0
    for (const t of waits) {
      if (left[t] && (closed(melds) || legalWait(hand, melds, t))) outs += left[t]
    }
    const viable = waits.length ? outs > 0 : closed(melds) || potential(hand, melds)
    return {sh, outs, furiten, viable}
  }

  function select(hand, melds, avoid=[]) {
    const counts = M.countsOf(hand)
    const seen = new Set()
    let best
    for (const tile of hand) {
      const t=tile.t, key=t*2+Number(!!tile.red)
      if (seen.has(key) || avoid.includes(t)) continue
      seen.add(key)
      const rest = hand.filter(x => x!==tile)
      const v = evaluate(rest, melds, tile)
      // 同向听优先活听、保留红五和宝牌，以及仍有进张的搭子。
      let keep = bonus(tile)*9 + (counts[t]>1 ? 5 : 0)
      if (honors.includes(t)) keep += left[t] >= 2 ? 3 : 0
      if (t<27) for (const k of [-2,-1,1,2]) {
        const u=t+k
        if (Math.floor(u/9)!==Math.floor(t/9) || !counts[u]) continue
        const gap=k/2
        if (Math.abs(k)===2) keep += left[t+gap] * 0.5
        else keep += [t-k,u+k].reduce((n,x) => n+(Math.floor(x/9)===Math.floor(t/9)?left[x]:0),0)*0.65
      }
      const danger = threats.length-safe(t)
      const penalty = danger * (v.sh>=2 ? 155 : v.sh===1 ? 42 : 12)
      const cost = 100*v.sh + keep + penalty - 4*v.outs + (v.furiten?32:0) + (v.viable?0:110)
      if (!best || cost < best.cost) best = {...v, cost, tile}
    }
    return best
  }

  function discard() {
    if (mode===2) {
      const waits = M.waitsOf(M.typesOf(p.hand),0)
      const risk = x => (waits.includes(x.t)?100:0) + (opponents[0].river.includes(x.t)?0:10) + bonus(x)
      const tile = p.queue.slice().sort((a,b)=>risk(a)-risk(b))[0]
      return {tileId:tile?.id}
    }
    if (p.riichi) return {tileId:p.drawnId}
    const best = select(p.hand,p.melds,p.botAvoid) || select(p.hand,p.melds)
    return {tileId:best?.tile.id, riichi:!!best && closed(p.melds) && p.score>=1000 &&
      best.outs>0 && !best.furiten && table.wallCount>=4}
  }

  function call(tile, opts) {
    if (mode===2 || p.riichi || !table.wallCount) return null
    const before=M.shantenOf(M.typesOf(p.hand),p.melds.length)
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
  return {call, discard, kan}
}
module.exports={strategy}
