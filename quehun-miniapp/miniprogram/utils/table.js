const M = require('./mahjong')
const {remaining,analyze} = require('./suggest')

// 自动分组保留实体牌；有听牌时先按一个完整和牌拆出面子，再移除假设的和牌张。
function groups(hand, wait, meldCount = 0) {
  const sorted = hand.slice().sort((a,b) => a.t-b.t)
  const ghost = { t: wait }
  if (wait != null) sorted.push(ghost)
  const counts = M.countsOf(sorted)
  const full = sorted.length === 14 - 3*meldCount && M.decompose(counts,4-meldCount)
  const sets = []
  const take = t => sorted.splice(sorted.findIndex(x=>x.t===t),1)[0]
  const add = types => {
    const tiles = types.map(take).filter(t => t !== ghost)
    if (tiles.length) sets.push(tiles)
  }
  if (full) {
    full.melds.forEach(m => add(m.tiles))
    add([full.head,full.head])
  } else {
    sorted.sort((a,b) => a.t-b.t)
    while (sorted.length) {
      const t = sorted[0].t
      const n = sorted.filter(x=>x.t===t).length
      if (n >= 2) add(Array(Math.min(n,3)).fill(t))
      else if (t < 27 && t%9 < 7 && sorted.some(x=>x.t===t+1) && sorted.some(x=>x.t===t+2)) add([t,t+1,t+2])
      else add([t])
    }
  }
  return sets
}

function bonuses(reveal, mode) {
  const tiles = reveal.hand.concat(reveal.win, ...reveal.melds)
  const c = M.countsOf(tiles)
  const count = list => list.reduce((n,ind)=>n+c[M.doraOf(ind,mode)],0)
  return { normal: count(reveal.dora), red: tiles.filter(t=>t.red).length, ura: count(reveal.ura) }
}

function ordered(hand, order, drawn) {
  const byId = new Map(hand.map(t=>[t.id,t]))
  const ids = order.filter(id=>byId.has(id) && id!==drawn)
  for (const t of hand) if (t.id!==drawn && !ids.includes(t.id)) ids.push(t.id)
  if (byId.has(drawn)) ids.push(drawn)
  return ids.map(id=>byId.get(id))
}

module.exports = { remaining, analyze, groups, bonuses, ordered }
