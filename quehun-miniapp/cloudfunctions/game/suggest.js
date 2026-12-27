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
    if(p.north)left[30]=Math.max(0,left[30]-p.north)
    if (!pool || me.seat !== p.seat) p.discards.forEach(d => { if (!d.called) take(d) })
    p.melds.forEach(m => m.tiles.forEach(take))
    if (p.seat!==me.seat && p.shown) take(p.shown)
    if (p.seat!==me.seat && p.visibleHand) p.visibleHand.forEach(tile=>{ if(tile) take(tile) })
  }
  // 私有视图只带本人仍有效的侦察标记。离手后由牌河、副露或未知区接管。
  if (g.meSeat===me.seat) for(const mark of g.skills?.marks || []) take(mark)
  for (const t of g.doraIndicators || []) take({ t })
  return left
}

function analyze(g, me, hand) {
  const melds = me.melds || []
  const types = M.typesOf(hand)
  if (hand.length !== 13 - 3 * melds.length) return { waits: [], rows: [], sh: null }
  const left = remaining(g, me)
  const waits = M.legalWaits(hand,melds,g.mode)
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

// 在已知牌池中构造听牌，按有效待牌和普通荣和估算排序。搜索有上限。
function search(g, me, locked=[]) {
  const pool=me.pool
  const bins=Array.from({length:34},()=>[])
  const fixed=new Set(locked)
  for(const t of pool) bins[t.t].push(t)
  const priority=t=>fixed.has(t.id)?2:t.red?1:0
  bins.forEach(a=>a.sort((a,b)=>priority(b)-priority(a)))
  const sizes=bins.map(a=>a.length)
  const must=bins.map(a=>a.filter(t=>fixed.has(t.id)).length)
  const options=[],pairs=[],singles=[],partials=[]
  for(let t=0;t<34;t++) {
    if(!sizes[t]) continue
    singles.push([t])
    if(sizes[t]>=2) {pairs.push([t,t]);partials.push([t,t])}
    if(sizes[t]>=3) options.push([t,t,t])
    if(t>=27) continue
    for(let k=1;k<=2 && t%9+k<9;k++) if(sizes[t+k]) partials.push([t,t+k])
    if(t%9<=6 && sizes[t+1] && sizes[t+2]) options.push([t,t+1,t+2])
  }
  const dora=g.doraIndicators.map(t=>M.doraOf(t,2))
  const weight=t=>must[t]*8+(dora.includes(t)?3:0)+(bins[t].some(x=>x.red)?1:0)
  const value=a=>a.reduce((s,t)=>s+weight(t),0)
  for(const a of [options,pairs,partials,singles]) a.sort((a,b)=>value(b)-value(a))
  const used=Array(34).fill(0)
  const seen=new Set(), scored=[]
  let visited=0
  function* add(a,fn) {
    let valid=true
    for(const t of a) if(++used[t]>sizes[t]) valid=false
    if(valid) yield* fn()
    for(const t of a) used[t]--
    if(++visited%64===0) yield null
  }
  function* emit() {
    if(must.some((n,i)=>used[i]<n)) return
    const key=used.join('')
    if(seen.has(key)) return
    seen.add(key)
    const hand=[]
    used.forEach((n,t)=>{if(n) hand.push(...bins[t].slice(0,n))})
    if(hand.length===13 && locked.every(id=>hand.some(t=>t.id===id)) && M.isTenpai(hand,[])) yield hand
  }
  function* walk(list,start,depth,finish) {
    if(depth===0) return yield* finish()
    for(let i=start;i<list.length;i++) {
      yield* add(list[i],()=>walk(list,i+Number(list===pairs),depth-1,finish))
    }
  }
  function* general() {
    yield* walk(options,0,3,function*(){
      for(const pair of pairs) yield* add(pair,function*(){
        for(const a of partials) yield* add(a,emit)
      })
    })
  }
  function* singlesAfter() {
    for(const a of singles) yield* add(a,emit)
  }
  const lines=[general(),walk(options,0,4,singlesAfter),walk(pairs,0,6,singlesAfter)]
  function* candidates() {
    const orphans=[0,8,9,17,18,26,27,28,29,30,31,32,33]
    if(orphans.filter(t=>sizes[t]).length>=12) {
      yield* add(orphans,emit)
      for(const t of orphans) if(!sizes[t]) {
        for(const p of orphans) if(sizes[p]>=2) yield* add(orphans.filter(x=>x!==t).concat(p),emit)
      }
    }
    while(lines.length) {
      for(let i=lines.length-1;i>=0;i--) {
        const row=lines[i].next()
        if(row.done) lines.splice(i,1)
        else yield row.value
      }
    }
  }
  const iterator=candidates()
  let done=false
  function advance(ms,limit=240) {
    const start=Date.now()
    do {
      const result=iterator.next()
      if(result.done || visited>36000 || scored.length>=limit) {done=true;break}
      if(!result.value) continue
      const hand=result.value, info=analyze(g,me,hand)
      const good=info.rows.filter(r=>r.left && r.enough)
      const rows=good.length?good:info.rows
      const wide=rows.reduce((s,r)=>s+r.left,0)
      const value=rows.reduce((s,r)=>s+r.left*r.points,0)
      const high=info.best?info.best.han:0
      scored.push({hand,info,level:good.length?2:wide?1:0,high,wide,value})
    } while(Date.now()-start<ms)
    return done
  }
  function results() {
    const picked=[]
    for(const metric of ['value','high','wide']) {
      const ranked=scored.slice().sort((a,b)=>b.level-a.level || b[metric]-a[metric] || b.value-a.value)
      if(!ranked.length) break
      const first=ranked[0]
      const item=ranked.find(x=>x.level===first.level && x[metric]===first[metric] && !picked.some(p=>p.hand===x.hand)) || first
      picked.push({metric,...item})
    }
    return picked
  }
  return {advance,results}
}

module.exports={analyze,remaining,search}
