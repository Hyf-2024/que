// 麻将规则引擎（三人 / 四人 / 双人十七步通用）
// 牌：{ t: 牌面 0-33, id: 唯一编号, red: 是否红宝牌 }
// 牌面索引：0-8 万 1-9，9-17 筒 1-9，18-26 条 1-9，27-33 东南西北白发中

const HONORS = ['东', '南', '西', '北', '白', '发', '中']
const SUITS = ['万', '筒', '条']
const MODE_NAME = { 2: '十七步', 3: '三人麻将', 4: '四人麻将' }

function tileName(t) {
  return t >= 27 ? HONORS[t - 27] : (t % 9 + 1) + SUITS[Math.floor(t / 9)]
}

function isRedType(t) {
  return t === 4 || t === 13 || t === 22
}

// ---------- 建牌山 ----------

function shuffle(arr, rnd) {
  const a = arr.slice()
  const r = rnd || Math.random
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    const tmp = a[i]
    a[i] = a[j]
    a[j] = tmp
  }
  return a
}

// 三人麻将去掉二万至八万，共 108 张；其余 136 张
function buildWall(mode, redFives, rnd) {
  const tiles = []
  let id = 0
  for (let t = 0; t < 34; t++) {
    if (mode === 3 && t >= 1 && t <= 7) continue
    for (let c = 0; c < 4; c++) {
      tiles.push({ t, id: id++, red: !!redFives && c === 0 && isRedType(t) })
    }
  }
  return shuffle(tiles, rnd)
}

function countsOf(tiles) {
  const c = new Array(34).fill(0)
  tiles.forEach(x => c[typeof x === 'number' ? x : x.t]++)
  return c
}

function typesOf(tiles) {
  return tiles.map(x => (typeof x === 'number' ? x : x.t))
}

// ---------- 和牌判定 ----------

function canMelds(c, need, out) {
  let i = 0
  while (i < 34 && c[i] === 0) i++
  if (i === 34) return need === 0
  if (need === 0) return false
  if (c[i] >= 3) {
    c[i] -= 3
    out.push({ type: 'set', tiles: [i, i, i] })
    if (canMelds(c, need - 1, out)) { c[i] += 3; return true }
    out.pop()
    c[i] += 3
  }
  const suit = Math.floor(i / 9)
  const num = i % 9
  if (suit < 3 && num <= 6 && c[i + 1] && c[i + 2]) {
    c[i]--; c[i + 1]--; c[i + 2]--
    out.push({ type: 'run', tiles: [i, i + 1, i + 2] })
    if (canMelds(c, need - 1, out)) { c[i]++; c[i + 1]++; c[i + 2]++; return true }
    out.pop()
    c[i]++; c[i + 1]++; c[i + 2]++
  }
  return false
}

function isSevenPairs(c) {
  let pairs = 0
  for (let i = 0; i < 34; i++) {
    if (c[i] === 2) pairs++
    else if (c[i] !== 0) return false
  }
  return pairs === 7
}

function isKokushi(c) {
  let pair = 0
  for (let i = 0; i < 34; i++) {
    const yao = i >= 27 || i % 9 === 0 || i % 9 === 8
    if (yao) {
      if (c[i] === 2) pair++
      else if (c[i] !== 1) return false
    } else if (c[i] !== 0) return false
  }
  return pair === 1
}

function isWin(types, meldCount) {
  const total = types.length
  if (total !== 14 - 3 * meldCount) return false
  const c = countsOf(types)
  if (meldCount === 0 && (isSevenPairs(c) || isKokushi(c))) return true
  const d = decompose(c, 4 - meldCount)
  return !!d
}

function decompose(c, need) {
  const copy = c.slice()
  for (let p = 0; p < 34; p++) {
    if (copy[p] < 2) continue
    copy[p] -= 2
    const melds = []
    if (canMelds(copy, need, melds)) {
      copy[p] += 2
      return { head: p, melds }
    }
    copy[p] += 2
  }
  return null
}

function waitsOf(types, meldCount) {
  const res = []
  for (let t = 0; t < 34; t++) {
    if (countsOf(types)[t] >= 4) continue
    if (isWin(types.concat([t]), meldCount)) res.push(t)
  }
  return res
}

// 只扣本人已经占用的实体牌。其他人的公开牌耗尽不影响流局听牌资格。
function legalWaits(hand, melds=[], mode=4) {
  const own=countsOf(hand.concat(...melds.map(m=>m.tiles)))
  return waitsOf(typesOf(hand),melds.length).filter(t=>own[t]<4 && !(mode===3 && t>0 && t<8))
}
function isTenpai(hand, melds, mode) {
  return legalWaits(hand, melds, mode).length > 0
}

// 向听数：-1 已和牌，0 听牌，1 一向听……（不含副露时传 13 张；含副露时传剩余手牌）
function shantenOf(handTypes, meldCount) {
  const c = countsOf(handTypes)
  const need = 4 - (meldCount || 0) // 还需的面子数
  let best = 8
  // 七对子
  let pairs = 0
  for (let i = 0; i < 34; i++) if (c[i] >= 2) pairs++
  if (!meldCount) best = Math.min(best, 6 - pairs + Math.max(0, 7 - c.filter(n => n > 0).length))
  // 国士
  if (!meldCount) {
    let yao = 0, yaoPair = 0
    for (let i = 0; i < 34; i++) {
      if (i >= 27 || i % 9 === 0 || i % 9 === 8) {
        if (c[i]) yao++
        if (c[i] >= 2) yaoPair = 1
      }
    }
    best = Math.min(best, 13 - yao - yaoPair)
  }
  // 一般型：在剩余牌里搜最大 2*面子 + 搭子，面子+搭子 ≤ need
  const search = (cc, m, p) => {
    let i = 0
    while (i < 34 && cc[i] === 0) i++
    if (i === 34) return 2 * m + Math.min(p, need - m)
    let b = 0
    cc[i]--; b = Math.max(b, search(cc, m, p)); cc[i]++
    if (cc[i] >= 3) { cc[i] -= 3; b = Math.max(b, search(cc, m + 1, p)); cc[i] += 3 }
    if (i < 27 && i % 9 <= 6 && cc[i + 1] && cc[i + 2]) {
      cc[i]--; cc[i + 1]--; cc[i + 2]--; b = Math.max(b, search(cc, m + 1, p)); cc[i]++; cc[i + 1]++; cc[i + 2]++
    }
    if (m + p < need) {
      if (cc[i] >= 2) { cc[i] -= 2; b = Math.max(b, search(cc, m, p + 1)); cc[i] += 2 }
      if (i < 27 && i % 9 <= 7 && cc[i + 1]) { cc[i]--; cc[i + 1]--; b = Math.max(b, search(cc, m, p + 1)); cc[i]++; cc[i + 1]++ }
      if (i < 27 && i % 9 <= 6 && cc[i + 2]) { cc[i]--; cc[i + 2]--; b = Math.max(b, search(cc, m, p + 1)); cc[i]++; cc[i + 2]++ }
    }
    return b
  }
  for (let h = 0; h < 34; h++) {
    if (c[h] < 2) continue
    c[h] -= 2
    best = Math.min(best, 2 * need - 1 - search(c, 0, 0))
    c[h] += 2
  }
  // 无雀头：任意单张成雀头需 1 张
  let lone = false
  for (let i = 0; i < 34; i++) if (c[i] >= 1) lone = true
  if (lone) best = Math.min(best, 2 * need - search(c, 0, 0))
  return best
}

// 同一次决策中，许多候选只差一张牌。按花色复用拆解结果，结束后释放缓存。
// 每组状态为 [面子数，是否留出雀头，最大搭子数]，相同面子与雀头只保留搭子最多的情况。
function makeShanten() {
  const cache=new Map()
  const empty=[[0,0,0]]
  function shapes(a,honor){
    let key=honor?1:0
    for(const n of a)key=key*5+n
    if(honor)key+=5**9
    const cached=cache.get(key)
    if(cached)return cached
    const i=a.findIndex(n=>n>0)
    if(i<0)return empty
    const table=Array(10).fill(-1)
    function add(take,m,h,d){
      for(const j of take)a[j]--
      for(const [sets,head,partial] of shapes(a,honor)){
        if(sets+m>4 || head+h>1) continue
        const index=sets+m+5*(head+h)
        table[index]=Math.max(table[index],partial+d)
      }
      for(const j of take)a[j]++
    }
    add([i],0,0,0)
    if(a[i]>=2){
      add([i,i],0,1,0)
      add([i,i],0,0,1)
    }
    if(a[i]>=3)add([i,i,i],1,0,0)
    if(!honor){
      if(a[i+1])add([i,i+1],0,0,1)
      if(a[i+2])add([i,i+2],0,0,1)
      if(a[i+1]&&a[i+2])add([i,i+1,i+2],1,0,0)
    }
    const list=[]
    table.forEach((d,j)=>{if(d>=0)list.push([j%5,Number(j>=5),d])})
    cache.set(key,list)
    return list
  }
  return (types,open)=>{
    const counts=countsOf(types)
    let best=8
    if(!open){
      let pairs=0,distinct=0,terminals=0,hasPair=0
      for(let t=0;t<34;t++)if(counts[t]){
        distinct++
        if(counts[t]>=2)pairs++
        if(t>=27 || t%9===0 || t%9===8){
          terminals++
          if(counts[t]>=2)hasPair=1
        }
      }
      best=Math.min(6-pairs+Math.max(0,7-distinct),13-terminals-hasPair)
    }
    const groups=[0,9,18,27].map(i=>shapes(counts.slice(i,i+9),i===27))
    function combine(i,m,h,d){
      if(i===4){
        best=Math.min(best,8-2*m-h-Math.min(d,4-m))
        return
      }
      for(const [n,p,k] of groups[i]){
        if(m+n<=4 && h+p<=1)combine(i+1,m+n,h+p,d+k)
      }
    }
    combine(0,open,0,0)
    return best
  }
}

// ---------- 可执行的鸣牌 ----------

function chiOptions(handTypes, tile, mode) {
  if (tile >= 27) return []
  const suit = Math.floor(tile / 9)
  const num = tile % 9
  if (mode === 3 && suit === 0 && num >= 1 && num <= 7) return []
  const c = countsOf(handTypes)
  const opts = []
  if (num <= 6 && c[tile + 1] && c[tile + 2]) opts.push([tile, tile + 1, tile + 2])
  if (num >= 1 && num <= 7 && c[tile - 1] && c[tile + 1]) opts.push([tile - 1, tile, tile + 1])
  if (num >= 2 && c[tile - 2] && c[tile - 1]) opts.push([tile - 2, tile - 1, tile])
  return opts
}

function ponOption(handTypes, tile) {
  return countsOf(handTypes)[tile] >= 2
}

function kanOption(handTypes, tile) {
  return countsOf(handTypes)[tile] >= 3
}

function ankanOptions(hand) {
  const c = countsOf(typesOf(hand))
  const res = []
  for (let t = 0; t < 34; t++) if (c[t] === 4) res.push(t)
  return res
}

function kakanOptions(hand, melds) {
  const res = []
  const c = countsOf(typesOf(hand))
  melds.forEach(m => {
    if (m.type === 'pon' && c[m.tiles[0].t] >= 1) res.push(m)
  })
  return res
}

// ---------- 番型 ----------

function calcYaku(opts) {
  if (opts.shape === undefined && isWin(opts.handTypes, (opts.melds || []).length)) {
    const { yaku, han, yakuman } = score(opts)
    return { yaku, han, yakuman }
  }
  const handTypes = opts.handTypes
  const melds = opts.melds || []
  const ctx = opts.ctx || {}
  const open = melds.some(m => m.type !== 'ankan')
  const all = handTypes.concat([].concat.apply([], melds.map(m => typesOf(m.tiles))))
  const c = countsOf(all)
  const cc = countsOf(handTypes)
  const list = []
  const add = (name, han) => list.push({ name, han })
  const bakaze = ctx.bakaze || 0
  const jikaze = ctx.jikaze || 0
  const mode = ctx.mode || 4

  const d = opts.shape === undefined ? decompose(cc, 4 - melds.length) : opts.shape
  const closedSets = d ? d.melds.filter(m => m.type === 'set' && m !== opts.ronSet) : []

  if (ctx.riichi) add(ctx.doubleRiichi ? '两立直' : '立直', ctx.doubleRiichi ? 2 : 1)
  if (ctx.ippatsu && ctx.riichi) add('一发', 1)
  if (ctx.tsumo && !open) add('门前清自摸和', 1)
  if (ctx.pact && ctx.tsumo && ctx.riichi) add('岭上契约', 1)
  if (ctx.rinshan) add('岭上开花', 1)
  if (ctx.chankan) add('抢杠', 1)
  if (ctx.houtei && ctx.tsumo) add('海底摸月', 1)
  if (ctx.houtei && !ctx.tsumo) add('河底捞鱼', 1)
  if (ctx.tenhou) add('天和', 13)
  if (ctx.chihou) add('地和', 13)

  const dora = ctx.doraIndicators || []
  let doraCount = 0
  dora.forEach(ind => { doraCount += c[doraOf(ind, mode)] || 0 })
  const physical = (opts.handTiles || []).concat(...melds.map(m => m.tiles))
  physical.forEach(tile => { if (tile.red) doraCount++ })
  if (ctx.riichi && ctx.uraIndicators) {
    ctx.uraIndicators.forEach(ind => { doraCount += c[doraOf(ind, mode)] || 0 })
  }
  // 好友局拔北固定每张一番，不能代替役。
  if(mode===3)doraCount+=ctx.north||0
  if (doraCount) add('宝牌', doraCount)

  if (all.every(t => t < 27 && t % 9 !== 0 && t % 9 !== 8)) {
    if (!open || ctx.fantaan !== false) add('断幺九', 1)
  }

  // 役牌
  const yakuhaiTypes = [27 + bakaze]
  if (mode !== 3 || jikaze !== 3) yakuhaiTypes.push(27 + jikaze)
  if (mode === 3 && jikaze === 3) { /* 三人麻将北为客风，不作役 */ }
  ;[31, 32, 33].forEach(t => yakuhaiTypes.push(t))
  let yakuhai = 0
  yakuhaiTypes.forEach(t => { if (c[t] >= 3) yakuhai++ })
  if (yakuhai) add('役牌', yakuhai)

  const runs = []
  const sets = []
  melds.forEach(m => { if (m.type === 'chi') runs.push(m.tiles[0].t) })
  if (d) {
    d.melds.forEach(m => { if (m.type === 'run') runs.push(m.tiles[0]); else sets.push(m.tiles[0]) })
  }
  melds.forEach(m => { if (m.type !== 'chi') sets.push(m.tiles[0].t) })

  if (!open && d) {
    const dups = countDup(runs)
    if (dups >= 2) add('二杯口', 3)
    else if (dups === 1) add('一盃口', 1)
  }
  if (!d && isSevenPairs(cc) && !open) add('七对子', 2)

  const isAllSets = d === null ? false : d.melds.every(m => m.type === 'set')
  if (d && isAllSets && melds.every(m => m.type !== 'chi')) add('对对和', 2)

  if (!open && d && d.melds.every(m => m.type === 'run') && melds.length === 0 && opts.wait === 'open' && yakuhaiTypes.indexOf(d.head) < 0) add('平和', 1)

  // 三色同顺 / 同刻
  const runBySuit = { 0: [], 1: [], 2: [] }
  runs.forEach(t => runBySuit[Math.floor(t / 9)].push(t % 9))
  for (let n = 0; n < 9; n++) {
    if (runBySuit[0].indexOf(n) >= 0 && runBySuit[1].indexOf(n) >= 0 && runBySuit[2].indexOf(n) >= 0) {
      add('三色同顺', open ? 1 : 2)
      break
    }
  }
  const setBySuit = { 0: [], 1: [], 2: [] }
  sets.forEach(t => { if (t < 27) setBySuit[Math.floor(t / 9)].push(t % 9) })
  for (let n = 0; n < 9; n++) {
    if (setBySuit[0].indexOf(n) >= 0 && setBySuit[1].indexOf(n) >= 0 && setBySuit[2].indexOf(n) >= 0) {
      add('三色同刻', 2)
      break
    }
  }
  for (let s = 0; s < 3; s++) {
    const nums = runBySuit[s]
    if (nums.indexOf(0) >= 0 && nums.indexOf(3) >= 0 && nums.indexOf(6) >= 0) {
      add('一气通贯', open ? 1 : 2)
      break
    }
  }

  const hiddenSets = closedSets.length + melds.filter(m => m.type === 'ankan').length
  if (hiddenSets >= 4) add('四暗刻', 13)
  else if (hiddenSets >= 3) add('三暗刻', 2)
  const kans = melds.filter(m => m.type === 'kan' || m.type === 'ankan' || m.type === 'kakan').length
  if (kans >= 4) add('四杠子', 13)
  else if (kans >= 3) add('三杠子', 2)

  // 带幺九
  const hasHonor = all.some(t => t >= 27)
  const suits = unique(all.filter(t => t < 27).map(t => Math.floor(t / 9)))
  if (suits.length === 1 && !hasHonor) add('清一色', open ? 5 : 6)
  else if (suits.length === 1 && hasHonor) add('混一色', open ? 2 : 3)

  const groupsAll = d ? d.melds.map(m => m.tiles) : []
  melds.forEach(m => groupsAll.push(typesOf(m.tiles)))
  const termOrHonor = t => t >= 27 || t % 9 === 0 || t % 9 === 8
  if (d && runs.length && groupsAll.every(g => g.some(termOrHonor)) && termOrHonor(d.head)) {
    if (hasHonor && !all.every(t => t >= 27)) add('混全带幺九', open ? 1 : 2)
    else if (!hasHonor) add('纯全带幺九', open ? 2 : 3)
  }

  // 混老头 / 清老头
  if (all.every(termOrHonor)) {
    if (hasHonor) add('混老头', 2)
    else add('清老头', 13)
  }

  if (c[31] >= 3 && c[32] >= 3 && c[33] >= 3) add('大三元', 13)
  else if ((c[31] >= 2 && c[32] >= 3 && c[33] >= 3) || (c[32] >= 2 && c[31] >= 3 && c[33] >= 3) || (c[33] >= 2 && c[31] >= 3 && c[32] >= 3)) {
    add('小三元', 2)
  }
  if (all.every(t => t >= 27)) add('字一色', 13)
  if (all.every(t => t >= 27 ? t === 32 : (Math.floor(t / 9) === 2 && [2, 3, 4, 6, 8].indexOf(t % 9 + 1) >= 0))) add('绿一色', 13)
  if (melds.length === 0 && isKokushi(cc)) add('国士无双', 13)
  if (melds.length === 0 && suits.length === 1 && !hasHonor) {
    const start = suits[0] * 9
    const need = [3, 1, 1, 1, 1, 1, 1, 1, 3]
    let ok = true
    let extra = 0
    for (let i = 0; i < 9; i++) {
      const have = cc[start + i]
      if (have < need[i]) { ok = false; break }
      extra += have - need[i]
    }
    if (ok && extra === 1) add('九莲宝灯', 13)
  }

  const winds = c.slice(27, 31)
  if (winds.every(n => n >= 3)) add('大四喜', 13)
  else if (winds.every(n => n >= 2) && winds.filter(n => n >= 3).length === 3) add('小四喜', 13)
  const yakuman = list.filter(y => y.name !== '宝牌' && y.han >= 13).length
  if (yakuman) return { yaku: list.filter(y => y.name !== '宝牌' && y.han >= 13), han: 13 * yakuman, yakuman }
  const han = list.reduce((s, y) => s + y.han, 0)
  return { yaku: list, han, yakuman }
}

function doraOf(ind, mode) {
  if (ind == null || ind < 0) return -1
  if (mode === 3 && ind === 0) return 8
  if (ind < 27) {
    const base = Math.floor(ind / 9) * 9
    return base + ((ind - base + 1) % 9)
  }
  const h = ind - 27
  if (h === 3) return 27
  if (h === 6) return 31
  return 28 + h
}

function unique(arr) {
  return arr.filter((v, i) => arr.indexOf(v) === i)
}

function countDup(runs) {
  const map = {}
  runs.forEach(t => { map[t] = (map[t] || 0) + 1 })
  return Object.keys(map).reduce((s, k) => s + Math.floor(map[k] / 2), 0)
}

// ---------- 符与点数 ----------

// 计分时枚举所有面子划分，普通和牌判定仍走快速路径。
function shapes(types, count) {
  const c = countsOf(types)
  const result = []
  if (!count && (isSevenPairs(c) || isKokushi(c))) result.push(null)
  function visit(head, melds) {
    const i = c.findIndex(n => n > 0)
    if (i < 0) {
      if (melds.length === 4 - count) result.push({ head, melds })
      return
    }
    if (melds.length >= 4 - count) return
    function take(type, tiles) {
      tiles.forEach(t => c[t]--)
      visit(head, melds.concat({ type, tiles }))
      tiles.forEach(t => c[t]++)
    }
    if (c[i] >= 3) take('set', [i, i, i])
    if (i < 27 && i % 9 <= 6 && c[i + 1] && c[i + 2]) take('run', [i, i + 1, i + 2])
  }
  for (let t = 0; t < 34; t++) {
    if (c[t] < 2) continue
    c[t] -= 2
    visit(t, [])
    c[t] += 2
  }
  return result
}

function canRiichiKan(before, count, tile) {
  const after = before.filter(t => t !== tile)
  if (before.length - after.length !== 3) return false
  const waits = waitsOf(before, count)
  if (!waits.length || waits.join() !== waitsOf(after, count + 1).join()) return false
  return waits.every(w => w !== tile && shapes(before.concat(w), count).every(d =>
    d && d.melds.some(m => m.type === 'set' && m.tiles[0] === tile)))
}

function calcFu(opts) {
  if (opts.shape === undefined) return score(opts).fu
  const { shape, melds, tsumo, ctx, ronSet, wait } = opts
  const parts=opts.parts || []
  function plus(name,fu){parts.push({name,fu});return fu}
  if (!shape) return isSevenPairs(countsOf(opts.handTypes)) ? plus('七对子',25) : 0
  const closed = melds.every(m => m.type === 'ankan')
  if (wait === 'open' && calcYaku(opts).yaku.some(y => y.name === '平和')) return tsumo ? plus('平和自摸',20) : plus('平和荣和',30)
  let fu = plus('底符',20) + (tsumo ? plus('自摸',2) : closed ? plus('门前荣和',10) : 0)
  if (['single', 'edge', 'middle'].includes(wait)) fu += plus(({single:'单骑',edge:'边张',middle:'嵌张'})[wait],2)
  const h = shape.head
  if (h >= 31) fu += plus('三元牌雀头',2)
  if (h === 27 + (ctx.bakaze || 0)) fu += plus('场风雀头',2)
  if (h === 27 + (ctx.jikaze || 0)) fu += plus('自风雀头',2)
  for (const m of shape.melds.concat(melds)) {
    if (m.type === 'chi' || m.type === 'run') continue
    const t = typesOf(m.tiles)[0]
    const hidden = m.type === 'ankan' || (m.type === 'set' && m !== ronSet)
    const terminal = t >= 27 || t % 9 === 0 || t % 9 === 8
    fu += plus((terminal?'幺九':'中张')+(hidden?'暗':'明')+(m.tiles.length===4?'杠':'刻'),
      (hidden ? 4 : 2) * (terminal ? 2 : 1) * (m.tiles.length === 4 ? 4 : 1))
  }
  const total=Math.max(30,Math.ceil(fu/10)*10)
  if(total>fu)plus(fu===20?'副露最低符':'进位',total-fu)
  return total
}

function score(opts) {
  const hand = opts.handTypes
  const win = opts.winTile == null ? hand[hand.length - 1] : opts.winTile
  const melds = opts.melds || []
  const ctx = Object.assign({}, opts.ctx)
  if (opts.tsumo != null) ctx.tsumo = opts.tsumo
  let best = null
  function consider(shape, wait, ronSet) {
    const sc = scoreShape(Object.assign({}, opts, { melds, ctx, tsumo: !!ctx.tsumo, shape, wait, ronSet }))
    if (!best || sc.base > best.base || (sc.base === best.base && sc.han > best.han)) best = sc
  }
  for (const d of shapes(hand, melds.length)) {
    if (!d || d.head === win) consider(d, 'single')
    if (!d) continue
    for (const m of d.melds) {
      if (!m.tiles.includes(win)) continue
      if (m.type === 'set') consider(d, 'pair', ctx.tsumo ? null : m)
      else if (m.tiles[1] === win) consider(d, 'middle')
      else if ((win % 9 === 2 && m.tiles[2] === win) || (win % 9 === 6 && m.tiles[0] === win)) consider(d, 'edge')
      else consider(d, 'open')
    }
  }
  if (!best) throw new Error('计分牌型或和牌张无效')
  return best
}

function scoreShape(opts) {
  const y = calcYaku(opts)
  const open = (opts.melds || []).some(m => m.type !== 'ankan')
  const parts=[]
  let fu = 0
  let base = 0
  let label = ''
  if (y.yakuman) {
    fu = 0
    base = 8000 * y.yakuman
    label = (y.yakuman > 1 ? y.yakuman + '倍' : '') + '役满'
  } else if (y.han >= 13) {
    base = 8000
    label = '累计役满'
  } else if (y.han >= 11) {
    base = 6000
    label = '三倍满'
  } else if (y.han >= 8) {
    base = 4000
    label = '倍满'
  } else if (y.han >= 6) {
    base = 3000
    label = '跳满'
  } else {
    fu = calcFu({...opts,parts})
    const raw = fu * Math.pow(2, 2 + y.han)
    if (y.han >= 5 || (y.han === 4 && fu >= 40) || (y.han === 3 && fu >= 70)) {
      base = 2000
      label = '满贯'
    } else {
      base = Math.min(2000, raw)
      label = y.han + '番' + fu + '符'
    }
  }
  if (!y.yaku.some(item => item.name !== '宝牌')) base = 0
  const round100 = v => Math.ceil(v / 100) * 100
  const dealer = !!opts.dealer
  let payments
  if (opts.tsumo) {
    if (dealer) payments = { tsumoAll: round100(base * 2) }
    else payments = { tsumoDealer: round100(base * 2), tsumoNon: round100(base) }
  } else {
    payments = { ron: round100(base * (dealer ? 6 : 4)) }
  }
  return { han: y.han, fu, parts, yaku: y.yaku, yakuman: y.yakuman, base, label, dealer, payments }
}

// ---------- 座位与风 ----------

function seatWind(seat, dealer, mode) {
  const n = mode === 3 ? 3 : 4
  return (seat - dealer + n) % n
}

function windName(w) {
  return ['东', '南', '西', '北'][w]
}

// 从实体牌池构造听牌，不改原数组，也不复制实体牌。
function pickTenpai(pool) {
  const bins = Array.from({ length: 34 }, () => [])
  pool.forEach(t => bins[t.t].push(t))
  const groups = []
  for (let i = 0; i < 34; i++) {
    if (bins[i].length >= 3) groups.push([i, i, i])
    if (i < 27 && i % 9 <= 6 && bins[i].length && bins[i+1].length && bins[i+2].length) groups.push([i, i+1, i+2])
  }
  function finish(types) {
    const used = Array(34).fill(0)
    const hand = types.map(t => bins[t][used[t]++])
    return hand.every(Boolean) && isTenpai(hand, []) ? hand : null
  }
  function search(types, start) {
    if (types.length === 12) {
      for (let i = 0; i < 34; i++) {
        if (!bins[i].length) continue
        const hand = finish(types.concat(i))
        if (hand) return hand
      }
      return null
    }
    for (let i = start; i < groups.length; i++) {
      const next = types.concat(groups[i])
      if (groups[i].some(t => next.filter(x => x === t).length > bins[t].length)) continue
      const hand = search(next, i)
      if (hand) return hand
    }
    return null
  }
  const standard = search([], 0)
  if (standard) return standard
  const pairs = bins.filter(b => b.length >= 2).slice(0, 6).map(b => b[0].t)
  if (pairs.length === 6) return search(pairs.concat(pairs), 0)
  return null
}

module.exports = {
  makeShanten, pickTenpai,
  HONORS, SUITS, MODE_NAME, tileName,
  buildWall, countsOf, typesOf,
  isKokushi, isWin, waitsOf, legalWaits, isTenpai, shantenOf, decompose,
  chiOptions, ponOption, kanOption, ankanOptions, kakanOptions,
  calcYaku, calcFu, score, doraOf, canRiichiKan,
  seatWind, windName
}
