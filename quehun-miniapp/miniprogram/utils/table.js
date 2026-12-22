// 牌桌提示只读取本人手牌及公开牌面，所有数值都不参与裁决。
const M = require('./mahjong')

function remaining(g, me) {
  const left = Array(34).fill(4)
  if (g.mode === 3) left.fill(0, 1, 8)
  const take = tile => { left[tile.t] = Math.max(0, left[tile.t] - 1) }
  const pool = g.mode === 2 && me.pool && me.pool.length
  if (pool) me.pool.forEach(take)
  else (me.hand || []).concat(me.queue || []).forEach(take)
  for (const p of g.players) {
    if (!pool || me.seat !== p.seat) p.discards.forEach(d => { if (!d.called) take(d) })
    p.melds.forEach(m => m.tiles.forEach(take))
  }
  for (const t of g.doraIndicators || []) take({ t })
  return left
}

function analyze(g, me, hand) {
  const melds = me.melds || []
  const types = M.typesOf(hand)
  if (hand.length !== 13 - 3 * melds.length) return { waits: [], rows: [], sh: null }
  const left = remaining(g, me)
  const owned = M.countsOf(hand.concat(...melds.map(m => m.tiles)))
  const waits = M.waitsOf(types, melds.length).filter(t => owned[t] < 4 && !(g.mode === 3 && t > 0 && t < 8))
  const rows = waits.map(t => {
    const row = { t, left: left[t] }
    if (g.mode === 2) {
      // 按普通荣和估计，不预知里宝、赤和牌或其他偶发加番。
      const sc = M.score({ handTypes: types.concat(t), handTiles: hand.concat({ t }), winTile: t,
        melds, dealer: g.dealer === me.seat, tsumo: false,
        ctx: { riichi: true, mode: 2, jikaze: me.jikaze, bakaze: g.round.bakaze,
          doraIndicators: g.doraIndicators, fantaan: g.settings.fantaan } })
      Object.assign(row, { han: sc.han, points: sc.payments.ron, enough: sc.han >= g.minHan })
    }
    return row
  })
  const best = rows.filter(r => r.left).sort((a,b) => b.points-a.points || b.han-a.han)[0]
  return { waits, rows, best, left: rows.reduce((n,r) => n+r.left,0),
    sh: waits.length ? 0 : Math.max(1,M.shantenOf(types, melds.length)) }
}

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
