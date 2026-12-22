// 牌型分析器：根据手牌 / 副露 / 场况，评估各番型是否成立、还缺什么，
// 并给出满足番缚的组合方案。缺口为估算值（约需换几张牌），用于辅助判断。

const { YAKU } = require('./yaku')

const HONORS = ['东', '南', '西', '北', '白', '发', '中']
const SUIT_NAME = { m: '万', p: '筒', s: '条' }
const SUIT_START = { m: 0, p: 9, s: 18, z: 27 }
const WINDS = ['z1', 'z2', 'z3', 'z4']

// 状况役：依赖牌局进程，不参与缺口分析
const SITUATIONAL = ['ippatsu', 'rinshan', 'chankan', 'houtei', 'houteiRon', 'tenhou', 'chihou', 'renhou']

// 互斥的番型，不会出现在同一组合中
const EXCLUSIVE = [
  ['riichi', 'doubleRiichi'],
  ['ipeiko', 'ryanpeiko'], ['ipeiko', 'chiitoi'], ['ryanpeiko', 'chiitoi'], ['chiitoi', 'toitoi'],
  ['pinfu', 'yakuhai'], ['pinfu', 'toitoi'], ['pinfu', 'sanankou'], ['pinfu', 'suuankou'],
  ['pinfu', 'honroutou'], ['pinfu', 'chinroutou'], ['pinfu', 'shousangen'], ['pinfu', 'daisangen'],
  ['pinfu', 'tsuuiisou'],
  ['tanyao', 'chantai'], ['tanyao', 'junchan'], ['tanyao', 'honroutou'], ['tanyao', 'chinroutou'],
  ['tanyao', 'kokushi'], ['tanyao', 'chuuren'],
  ['honitsu', 'chinitsu'], ['honitsu', 'junchan'], ['chinitsu', 'chantai'],
  ['chantai', 'junchan'], ['chantai', 'chinroutou'], ['junchan', 'honroutou'],
  ['sanankou', 'suuankou'], ['sangantsu', 'suukantsu'],
  ['honroutou', 'chinroutou'], ['honroutou', 'chinitsu'], ['honroutou', 'junchan'],
  ['chinroutou', 'honitsu'],
  ['tsuuiisou', 'chinitsu'], ['tsuuiisou', 'ryuuiisou'], ['tsuuiisou', 'honitsu'], ['tsuuiisou', 'chantai'],
  ['chuuren', 'ryuuiisou'], ['chuuren', 'tsuuiisou'], ['chuuren', 'pinfu'], ['chuuren', 'sanshoku'],
  ['daisangen', 'shousangen']
]

// 国士无双为十三幺九特殊形，与所有结构役互斥（仅可与立直、自摸等状况役复合）
const KOKUSHI_EXCLUSIVE = [
  'ipeiko', 'ryanpeiko', 'chiitoi', 'toitoi', 'pinfu', 'honitsu', 'chinitsu', 'chantai', 'junchan',
  'honroutou', 'chinroutou', 'sanshoku', 'sanshokuKouko', 'ittatsu', 'sanankou', 'suuankou',
  'sangantsu', 'suukantsu', 'yakuhai', 'shousangen', 'daisangen', 'tsuuiisou', 'ryuuiisou', 'chuuren'
]

function tileIdx(t) {
  return t[0] === 'z' ? 27 + Number(t.slice(1)) - 1 : SUIT_START[t[0]] + Number(t.slice(1)) - 1
}
function idxSuit(i) {
  return i < 9 ? 'm' : i < 18 ? 'p' : i < 27 ? 's' : 'z'
}
function idxNum(i) {
  return i < 27 ? (i % 9) + 1 : i - 27 + 1
}
function idxName(i) {
  const s = idxSuit(i)
  return s === 'z' ? HONORS[i - 27] : idxNum(i) + SUIT_NAME[s]
}
function isHonorIdx(i) {
  return i >= 27
}
function isTermIdx(i) {
  return i < 27 && (idxNum(i) === 1 || idxNum(i) === 9)
}
function isTermOrHonorIdx(i) {
  return i >= 27 || isTermIdx(i)
}
function isGreenIdx(i) {
  return i >= 27 ? i === 32 : idxSuit(i) === 's' && [2, 3, 4, 6, 8].indexOf(idxNum(i)) >= 0
}
function unique(arr) {
  return arr.filter((v, i) => arr.indexOf(v) === i)
}

// ---------- 手牌拆解 ----------

// 标准型：面子 / 搭子 / 雀头 / 孤张，返回向听数最小的拆法
function decompose(cnt) {
  const c = cnt.slice()
  const best = { shanten: Infinity, sets: [], runs: [], tatsu: [], head: null, isolated: [] }
  const acc = { sets: [], runs: [], tatsu: [], head: null, isolated: [] }
  let nodes = 0

  function snap() {
    const mentsu = acc.sets.length + acc.runs.length
    const useful = Math.min(acc.tatsu.length, Math.max(0, 4 - mentsu))
    const shanten = 8 - 2 * mentsu - useful - (acc.head !== null ? 1 : 0)
    const done = acc.sets.length + acc.runs.length
    const bestDone = best.sets.length + best.runs.length
    if (shanten < best.shanten || (shanten === best.shanten && done > bestDone)) {
      best.shanten = shanten
      best.sets = acc.sets.slice()
      best.runs = acc.runs.slice()
      best.tatsu = acc.tatsu.slice()
      best.head = acc.head
      best.isolated = acc.isolated.slice()
    }
  }

  function dfs(i) {
    if (++nodes > 300000) return
    while (i < 34 && c[i] === 0) i++
    if (i >= 34) {
      snap()
      return
    }
    const suit = idxSuit(i)
    const n = idxNum(i)
    if (c[i] >= 3) {
      c[i] -= 3
      acc.sets.push([i, i, i])
      dfs(i)
      acc.sets.pop()
      c[i] += 3
    }
    if (suit !== 'z' && n <= 7 && c[i + 1] && c[i + 2]) {
      c[i]--
      c[i + 1]--
      c[i + 2]--
      acc.runs.push([i, i + 1, i + 2])
      dfs(i)
      acc.runs.pop()
      c[i]++
      c[i + 1]++
      c[i + 2]++
    }
    if (c[i] >= 2 && acc.head === null) {
      c[i] -= 2
      acc.head = i
      dfs(i)
      acc.head = null
      c[i] += 2
    }
    if (c[i] >= 2) {
      c[i] -= 2
      acc.tatsu.push({ type: 'pair', tiles: [i, i] })
      dfs(i)
      acc.tatsu.pop()
      c[i] += 2
    }
    if (suit !== 'z' && n <= 8 && c[i + 1]) {
      c[i]--
      c[i + 1]--
      acc.tatsu.push({ type: n === 1 || n === 8 ? 'edge' : 'ryanmen', tiles: [i, i + 1] })
      dfs(i)
      acc.tatsu.pop()
      c[i]++
      c[i + 1]++
    }
    if (suit !== 'z' && n <= 7 && c[i + 2]) {
      c[i]--
      c[i + 2]--
      acc.tatsu.push({ type: 'kanchan', tiles: [i, i + 2] })
      dfs(i)
      acc.tatsu.pop()
      c[i]++
      c[i + 2]++
    }
    c[i]--
    acc.isolated.push(i)
    dfs(i)
    acc.isolated.pop()
    c[i]++
  }

  dfs(0)
  return best
}

// 对对和型拆解：刻子 + 对子
function decomposeToitoi(cnt) {
  const sets = []
  const pairs = []
  for (let i = 0; i < 34; i++) {
    if (cnt[i] >= 3) sets.push(i)
    else if (cnt[i] === 2) pairs.push(i)
  }
  const head = pairs.length ? pairs[0] : null
  const tatsu = Math.max(0, pairs.length - 1)
  const shanten = 8 - 2 * sets.length - Math.min(tatsu, Math.max(0, 4 - sets.length)) - (head !== null ? 1 : 0)
  return { sets, pairs, head, shanten }
}

// 七对子
function decomposePairs(cnt) {
  const pairs = []
  const singles = []
  for (let i = 0; i < 34; i++) {
    if (cnt[i] >= 2) pairs.push(i)
    else if (cnt[i] === 1) singles.push(i)
  }
  return { pairs, singles, shanten: 6 - pairs.length }
}

// ---------- 搭子可发展的面子 ----------

function tatsuRuns(t) {
  const a = t.tiles[0]
  const b = t.tiles[1]
  const suit = idxSuit(a)
  if (suit === 'z') return []
  const na = idxNum(a)
  const nb = idxNum(b)
  const starts = []
  if (na === nb) {
    for (let s = na - 2; s <= na; s++) if (s >= 1 && s <= 7) starts.push(s)
  } else if (nb - na === 2) {
    starts.push(na)
  } else {
    for (let s = na - 2; s <= na; s++) if (s >= 1 && s <= 7) starts.push(s)
  }
  return unique(starts)
}

function tatsuSets(t) {
  return t.type === 'pair' ? [idxNum(t.tiles[0])] : []
}

// 搭子 / 面子是否包含或可扩展为含指定类别的牌
function groupCanContain(tiles, pred) {
  if (tiles.some(pred)) return true
  const nums = tiles.map(idxNum)
  if (idxSuit(tiles[0]) !== 'z') {
    if (nums.indexOf(2) >= 0 && nums.indexOf(3) >= 0) return true // 23 → 123
    if (nums.indexOf(7) >= 0 && nums.indexOf(8) >= 0) return true // 78 → 789
  }
  return false
}

// ---------- 番型评估 ----------

function analyze(input) {
  const hand = (input.hand || []).map(tileIdx)
  const melds = input.melds || []
  const meldTiles = []
  melds.forEach(m => meldTiles.push.apply(meldTiles, m.tiles.map(tileIdx)))

  const all = hand.concat(meldTiles)
  const cnt = new Array(34).fill(0)
  hand.forEach(i => cnt[i]++)
  const allCnt = new Array(34).fill(0)
  all.forEach(i => allCnt[i]++)

  const meldCount = melds.length
  const open = melds.some(m => !m.concealed)
  const std = decompose(cnt)
  const toitoi = decomposeToitoi(cnt)
  const pairs7 = decomposePairs(cnt)

  const bakaze = input.bakaze ? tileIdx(input.bakaze) : 27
  const jikaze = input.jikaze ? tileIdx(input.jikaze) : 27

  const ctx = {
    hand,
    all,
    cnt,
    allCnt,
    melds,
    meldTiles,
    meldCount,
    open,
    std,
    toitoi,
    pairs7,
    bakaze,
    jikaze,
    riichi: !!input.riichi,
    tsumo: !!input.tsumo,
    fantaan: input.fantaan !== false,
    // 双人十七步：开局即立直、无自摸、无吃碰杠
    seventeen: !!input.seventeen
  }

  const results = all.length
    ? YAKU.filter(y => SITUATIONAL.indexOf(y.id) < 0).map(y => {
        const ev = evaluate(y.id, ctx)
        return Object.assign({}, y, ev, { han: ev.han || hanOf(y, open) })
      })
    : YAKU.filter(y => SITUATIONAL.indexOf(y.id) < 0).map(y => Object.assign({}, y, { status: 'impossible', missing: Infinity, need: '请先输入手牌', han: 0 }))

  const meldRuns = melds.filter(m => m.kind === 'run').map(m => m.tiles.map(tileIdx))
  const meldSets = melds.filter(m => m.kind === 'set' || m.kind === 'kan').map(m => m.tiles.map(tileIdx))
  ctx.meldRuns = meldRuns
  ctx.meldSets = meldSets

  const summary = {
    shanten: std.shanten,
    meldCount,
    handCount: hand.length,
    currentHan: results.filter(r => r.status === 'done').reduce((s, r) => s + r.han, 0)
  }

  return { results, summary, combos: buildCombos(results, input.minHan || 0), seventeen: ctx.seventeen }
}

function hanOf(y, open) {
  if (y.type === 'yakuman') return 13
  return open ? y.hanOpen : y.han
}

function evaluate(id, ctx) {
  const r = (status, missing, need, han) => ({ status, missing: missing || 0, need: need || '', han })
  const imp = reason => r('impossible', Infinity, reason, 0)
  const d = ctx.std
  const slots = 4 - ctx.meldCount
  const meldRunCount = ctx.melds.filter(m => m.kind === 'run').length

  switch (id) {
    // ---- 状况相关（可控制的） ----
    case 'riichi':
      if (ctx.seventeen) return r('done', 0, '十七步开局即立直')
      if (ctx.open) return imp('副露后不能立直')
      if (ctx.riichi) return r('done', 0, '已宣告立直')
      return r('possible', 0, '门清听牌后宣告即可')
    case 'doubleRiichi':
      if (ctx.seventeen) return imp('十七步不采用两立直')
      if (ctx.open) return imp('副露后不能立直')
      if (ctx.riichi) return r('done', 0, '若为首巡立直则成立')
      return r('possible', 0, '需在第一次摸牌时立直')
    case 'tsumo':
      if (ctx.seventeen) return imp('十七步无自摸，只能荣和')
      if (ctx.open) return imp('副露后不成立')
      return ctx.tsumo ? r('done', 0, '自摸和牌') : r('possible', 0, '自摸和牌时成立')

    // ---- 牌面类 ----
    case 'tanyao':
      if (ctx.open && !ctx.fantaan) return imp('无食断规则，副露后不成立')
      if (ctx.meldTiles.some(isTermOrHonorIdx)) return imp('副露中含幺九或字牌')
      {
        const bad = ctx.hand.filter(isTermOrHonorIdx).length
        if (!bad) return r('done', 0, '手牌无幺九字牌')
        return r('possible', bad, `需换掉 ${bad} 张幺九或字牌`)
      }

    case 'yakuhai': {
      const targets = unique([ctx.bakaze, ctx.jikaze, 31, 32, 33])
      let doneCount = 0
      let best = null
      targets.forEach(t => {
        const c = ctx.allCnt[t]
        if (c >= 3) doneCount++
        else if (!best || 3 - c < 3 - ctx.allCnt[best]) best = t
      })
      if (doneCount) return r('done', 0, `已有 ${doneCount} 组役牌刻子`, doneCount)
      const need = 3 - ctx.allCnt[best]
      return r('possible', need, `缺${idxName(best)}刻子，还差 ${need} 张`, 1)
    }

    case 'honitsu': {
      const suits = unique(ctx.all.filter(i => i < 27).map(idxSuit))
      if (suits.length > 1) {
        const counts = {}
        ctx.all.filter(i => i < 27).forEach(i => (counts[idxSuit(i)] = (counts[idxSuit(i)] || 0) + 1))
        const main = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]
        const off = ctx.all.filter(i => i < 27 && idxSuit(i) !== main).length
        if (ctx.meldTiles.some(i => i < 27 && idxSuit(i) !== main)) return imp('副露含其他花色')
        return r('possible', off, `需换掉 ${off} 张非${SUIT_NAME[main]}牌`)
      }
      const honors = ctx.all.filter(isHonorIdx).length
      if (!honors) return r('possible', 1, '缺字牌（否则为清一色）')
      return r('done', 0, '一种花色加字牌')
    }

    case 'chinitsu': {
      const counts = {}
      ctx.all.filter(i => i < 27).forEach(i => (counts[idxSuit(i)] = (counts[idxSuit(i)] || 0) + 1))
      const main = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]
      if (ctx.meldTiles.some(i => i >= 27 || idxSuit(i) !== main)) return imp('副露含其他花色或字牌')
      const off = ctx.all.filter(i => i >= 27 || idxSuit(i) !== main).length
      if (off) return r('possible', off, `需换掉 ${off} 张字牌或其他花色牌`)
      return r('done', 0, '全同一种花色')
    }

    case 'chantai':
    case 'junchan':
      return evalTerminalGroups(id, ctx, r, imp)
    case 'honroutou':
      return evalOldTerminal(id, ctx, r, imp, true)
    case 'chinroutou':
      return evalOldTerminal(id, ctx, r, imp, false)
    case 'tsuuiisou': {
      const off = ctx.all.filter(i => i < 27).length
      return off ? r('possible', off, `需换掉 ${off} 张数牌`) : r('done', 0, '全字牌')
    }
    case 'ryuuiisou': {
      if (ctx.meldTiles.some(i => !isGreenIdx(i))) return imp('副露含非绿牌')
      const off = ctx.hand.filter(i => !isGreenIdx(i)).length
      return off ? r('possible', off, `需换掉 ${off} 张非绿牌`) : r('done', 0, '全绿牌')
    }
    case 'kokushi': {
      if (ctx.open) return imp('门清限定')
      if (!ctx.hand.length) return r('possible', 14, '需集齐十三种幺九牌')
      const types = unique(ctx.hand.filter(isTermOrHonorIdx))
      const hasPair = ctx.hand.some(i => ctx.cnt[i] >= 2 && isTermOrHonorIdx(i))
      const lackTypes = 13 - types.length
      const missing = lackTypes + (hasPair ? 0 : 1)
      if (!missing) return r('done', 0, '十三种幺九已齐')
      return r('possible', missing, lackTypes ? `缺 ${lackTypes} 种幺九牌${hasPair ? '' : '，且缺对子'}` : '十三种已齐，缺对子')
    }
    case 'chuuren': {
      if (ctx.open) return imp('门清限定')
      if (!ctx.hand.length) return r('possible', 14, '需集齐一种花色的 1112345678999')
      const suits = unique(ctx.hand.filter(i => i < 27).map(idxSuit))
      if (suits.length !== 1 || ctx.hand.some(isHonorIdx)) return r('possible', ctx.hand.length, '需先整理为单一花色')
      const suit = suits[0]
      const start = SUIT_START[suit]
      const need = [3, 1, 1, 1, 1, 1, 1, 1, 3]
      let deficit = 0
      for (let n = 0; n < 9; n++) deficit += Math.max(0, need[n] - ctx.cnt[start + n])
      if (deficit <= 1) return r('done', 0, '九莲宝灯形已成')
      return r('possible', deficit - 1, `还差 ${deficit - 1} 张特定牌`)
    }
    case 'daisangen': {
      let missing = 0
      const lack = []
      ;[31, 32, 33].forEach(t => {
        const c = ctx.allCnt[t]
        if (c < 3) {
          missing += 3 - c
          lack.push(`${idxName(t)}差 ${3 - c} 张`)
        }
      })
      return missing ? r('possible', missing, lack.join('；')) : r('done', 0, '三组三元牌刻子')
    }
    case 'shousangen': {
      let best = null
      ;[31, 32, 33].forEach(p => {
        let cost = Math.max(0, 2 - ctx.cnt[p])
        ;[31, 32, 33].forEach(t => {
          if (t !== p) cost += Math.max(0, 3 - ctx.allCnt[t])
        })
        if (!best || cost < best.cost) best = { cost, p }
      })
      return best.cost ? r('possible', best.cost, `以${idxName(best.p)}为雀头，还差 ${best.cost} 张`) : r('done', 0, '两组三元刻子加雀头')
    }

    // ---- 结构类 ----
    case 'pinfu': {
      if (ctx.open) return imp('门清限定')
      const needs = []
      let missing = 0
      d.sets.forEach(() => {
        missing += 2
      })
      if (d.sets.length) needs.push(`${d.sets.length} 组刻子需换成顺子`)
      const pairT = d.tatsu.filter(t => t.type === 'pair')
      if (pairT.length) {
        missing += pairT.length
        needs.push(`${pairT.length} 组对子需转为顺子`)
      }
      if (d.head !== null && isYakuhai(d.head, ctx)) {
        missing += 1
        needs.push('雀头不能是役牌')
      }
      const empty = Math.max(0, slots - d.sets.length - d.runs.length - d.tatsu.length)
      if (empty) {
        missing += empty * 2
        needs.push(`缺 ${empty} 组顺子`)
      }
      if (!needs.length) return r('done', 0, '听牌形为两面时成立')
      return r('possible', missing, needs.join('；'))
    }

    case 'toitoi': {
      if (meldRunCount) return imp('副露含顺子')
      const needs = []
      let missing = 0
      if (d.runs.length) {
        missing += d.runs.length * 2
        needs.push(`${d.runs.length} 组顺子需换成刻子`)
      }
      const pairT = d.tatsu.filter(t => t.type === 'pair')
      const otherT = d.tatsu.filter(t => t.type !== 'pair')
      if (pairT.length) {
        missing += pairT.length
        needs.push(`${pairT.length} 组对子可补成刻子`)
      }
      if (otherT.length) {
        missing += otherT.length * 2
        needs.push(`${otherT.length} 组搭子需改为对子`)
      }
      const empty = Math.max(0, slots - d.sets.length - d.runs.length - d.tatsu.length)
      if (empty) {
        missing += empty * 2
        needs.push(`缺 ${empty} 组刻子`)
      }
      if (d.head === null) {
        missing += 1
        needs.push('缺雀头')
      }
      if (!needs.length) return r('done', 0, '四组刻子已齐')
      return r('possible', missing, needs.join('；'))
    }

    case 'chiitoi': {
      if (ctx.open) return imp('门清限定')
      const p = ctx.pairs7
      if (p.pairs.length >= 7) return r('done', 0, '七对已齐')
      const lack = 7 - p.pairs.length
      let cost = 0
      let singles = p.singles.length
      for (let k = 0; k < lack; k++) {
        cost += singles > 0 ? 1 : 2
        singles--
      }
      return r('possible', cost, `已有 ${p.pairs.length} 对，缺 ${lack} 对`)
    }

    case 'ipeiko':
    case 'ryanpeiko': {
      if (ctx.open) return imp('门清限定')
      const dup = dupRuns(d.runs)
      const target = id === 'ipeiko' ? 1 : 2
      if (dup >= target) return r('done', 0, id === 'ipeiko' ? '两组相同顺子' : '四组顺子两两相同')
      const lack = target - dup
      let cost = 0
      let runsLeft = d.runs.length
      for (let k = 0; k < lack; k++) {
        if (runsLeft > 0) {
          cost += tatsuCanFormRun(d, d.runs[0]) ? 1 : 2
          runsLeft--
        } else {
          cost += 4
        }
      }
      return r('possible', cost, id === 'ipeiko' ? '需再组成一组相同顺子' : '需两组相同顺子')
    }

    case 'sanshoku': {
      const res = crossSuit(id, ctx, 'run')
      return res.missing ? r('possible', res.missing, res.need) : r('done', 0, '三种花色同顺子')
    }
    case 'sanshokuKouko': {
      const res = crossSuit(id, ctx, 'set')
      return res.missing ? r('possible', res.missing, res.need) : r('done', 0, '三种花色同刻子')
    }
    case 'ittatsu': {
      const res = straight(ctx)
      return res.missing ? r('possible', res.missing, res.need) : r('done', 0, '同花色 123 456 789')
    }

    case 'sanankou':
    case 'suuankou': {
      const target = id === 'sanankou' ? 3 : 4
      if (ctx.meldCount > 4 - target) return imp(`副露 ${ctx.meldCount} 组后最多只剩 ${4 - ctx.meldCount} 组暗刻`)
      const have = d.sets.length
      if (have >= target) return r('done', 0, `${target} 组暗刻`)
      const lack = target - have
      const pairT = d.tatsu.filter(t => t.type === 'pair').length
      const cost = Math.min(lack, pairT) * 1 + Math.max(0, lack - pairT) * 2
      return r('possible', cost, `已有 ${have} 组暗刻，缺 ${lack} 组`)
    }

    case 'sangantsu':
    case 'suukantsu': {
      const target = id === 'sangantsu' ? 3 : 4
      const kans = ctx.melds.filter(m => m.kind === 'kan').length
      if (kans >= target) return r('done', 0, `${target} 组杠子`)
      const lack = target - kans
      const pairT = d.tatsu.filter(t => t.type === 'pair').length
      const cost = Math.min(lack, pairT) * 1 + Math.max(0, lack - pairT) * 3
      return r('possible', cost, `已有 ${kans} 组杠，缺 ${lack} 组（暗杠需在牌局中操作）`)
    }

    default:
      return r('impossible', Infinity, '暂不支持分析', 0)
  }
}

function isYakuhai(i, ctx) {
  return i >= 27 && (i === ctx.bakaze || i === ctx.jikaze || i >= 31)
}

function dupRuns(runs) {
  const map = {}
  runs.forEach(run => {
    const key = run[0]
    map[key] = (map[key] || 0) + 1
  })
  return Object.keys(map).reduce((s, k) => s + Math.floor(map[k] / 2), 0)
}

function tatsuCanFormRun(d, run) {
  const start = run[0]
  return d.tatsu.some(t => tatsuRuns(t).indexOf(idxNum(start)) >= 0 && idxSuit(t.tiles[0]) === idxSuit(start))
}

// 混全带幺九 / 纯全带幺九
function evalTerminalGroups(id, ctx, r, imp) {
  const junchan = id === 'junchan'
  const pred = junchan ? isTermIdx : isTermOrHonorIdx
  const d = ctx.std
  const needs = []
  let missing = 0

  if (junchan) {
    const honors = ctx.all.filter(isHonorIdx).length
    if (ctx.meldTiles.some(isHonorIdx)) return imp('副露含字牌，纯全带幺九不成立')
    if (honors) {
      missing += honors
      needs.push(`需换掉 ${honors} 张字牌`)
    }
  } else if (!ctx.all.some(isHonorIdx)) {
    missing += 1
    needs.push('需含字牌')
  }

  const meldBad = ctx.melds.find(m => !groupCanContain(m.tiles.map(tileIdx), pred))
  if (meldBad) return imp('副露面子不含幺九' + (junchan ? '' : '或字牌'))

  d.runs.concat(d.sets).forEach(g => {
    if (!g.some(pred)) {
      missing += 2
      needs.push(`${groupLabel(g)}需换成带幺九的面子`)
    }
  })
  d.tatsu.forEach(t => {
    if (!groupCanContain(t.tiles, pred)) {
      missing += 1
      needs.push(`${groupLabel(t.tiles)}需改为含幺九的搭子`)
    }
  })
  const empty = Math.max(0, 4 - ctx.meldCount - d.runs.length - d.sets.length - d.tatsu.length)
  if (empty) {
    missing += empty * 2
    needs.push(`缺 ${empty} 组带幺九的面子`)
  }
  if (d.head !== null && !pred(d.head)) {
    missing += 1
    needs.push('雀头需改为幺九' + (junchan ? '' : '或字牌') + '牌')
  }
  if (d.head === null) {
    missing += 1
    needs.push('缺雀头')
  }

  if (!needs.length) return r('done', 0, '各组均带幺九' + (junchan ? '' : '或字牌'))
  return r('possible', missing, needs.join('；'))
}

function evalOldTerminal(id, ctx, r, imp, withHonors) {
  const pred = withHonors ? isTermOrHonorIdx : isTermIdx
  if (ctx.melds.some(m => m.kind === 'run')) return imp('副露含顺子')
  const d = ctx.std
  const needs = []
  let missing = 0
  d.runs.forEach(() => {
    missing += 2
  })
  if (d.runs.length) needs.push(`${d.runs.length} 组顺子需换成刻子`)
  d.sets.forEach(s => {
    if (!pred(s[0])) {
      missing += 2
      needs.push(`${idxName(s[0])}刻子需换成幺九刻子`)
    }
  })
  d.tatsu.forEach(t => {
    if (t.type === 'pair' && pred(t.tiles[0])) missing += 1
    else missing += 2
  })
  if (d.tatsu.length) needs.push(`${d.tatsu.length} 组搭子需改为幺九对子`)
  const empty = Math.max(0, 4 - ctx.meldCount - d.sets.length - d.runs.length - d.tatsu.length)
  if (empty) {
    missing += empty * 2
    needs.push(`缺 ${empty} 组幺九刻子`)
  }
  if (d.head === null) {
    missing += 1
    needs.push('缺雀头')
  } else if (!pred(d.head)) {
    missing += 1
    needs.push('雀头需改为幺九牌')
  }
  if (withHonors && !ctx.all.some(isHonorIdx)) {
    missing += 1
    needs.push('需含字牌')
  }
  if (!withHonors && ctx.all.some(isHonorIdx)) {
    const h = ctx.all.filter(isHonorIdx).length
    missing += h
    needs.push(`需换掉 ${h} 张字牌`)
  }
  if (!needs.length) return r('done', 0, '全幺九刻子')
  return r('possible', missing, needs.join('；'))
}

function groupLabel(g) {
  return g.map(idxName).join('')
}

// 三色同顺 / 三色同刻
function crossSuit(id, ctx, kind) {
  const isRun = kind === 'run'
  const have = { m: [], p: [], s: [] }
  const partial = { m: [], p: [], s: [] }
  const addHave = (suit, n) => have[suit].indexOf(n) < 0 && have[suit].push(n)
  const addPartial = (suit, n) => partial[suit].indexOf(n) < 0 && partial[suit].push(n)

  ctx.melds.forEach(m => {
    const t = m.tiles.map(tileIdx)
    if (idxSuit(t[0]) === 'z') return
    if (isRun && m.kind === 'run') addHave(idxSuit(t[0]), idxNum(t[0]))
    if (!isRun && (m.kind === 'set' || m.kind === 'kan')) addHave(idxSuit(t[0]), idxNum(t[0]))
  })
  const d = ctx.std
  if (isRun) d.runs.forEach(run => addHave(idxSuit(run[0]), idxNum(run[0])))
  else d.sets.forEach(s => idxSuit(s[0]) !== 'z' && addHave(idxSuit(s[0]), idxNum(s[0])))
  d.tatsu.forEach(t => {
    const suit = idxSuit(t.tiles[0])
    if (suit === 'z') return
    const list = isRun ? tatsuRuns(t) : tatsuSets(t)
    list.forEach(n => addPartial(suit, n))
  })

  let best = null
  for (let n = 1; n <= 9; n++) {
    let missing = 0
    const lack = []
    ;['m', 'p', 's'].forEach(s => {
      if (have[s].indexOf(n) >= 0) return
      if (partial[s].indexOf(n) >= 0) missing += 1
      else missing += 2
      lack.push(SUIT_NAME[s])
    })
    if (!best || missing < best.missing) {
      const label = isRun ? `${n}${n + 1}${n + 2}` : `${n}${n}${n}`
      best = { missing, need: missing ? `缺${lack.join('、')}的${label}` : '' }
    }
  }
  return best
}

// 一气通贯
function straight(ctx) {
  const have = { m: [], p: [], s: [] }
  const partial = { m: [], p: [], s: [] }
  ctx.melds.forEach(m => {
    if (m.kind !== 'run') return
    const t = m.tiles.map(tileIdx)
    have[idxSuit(t[0])].push(idxNum(t[0]))
  })
  const d = ctx.std
  d.runs.forEach(run => have[idxSuit(run[0])].push(idxNum(run[0])))
  d.tatsu.forEach(t => {
    const suit = idxSuit(t.tiles[0])
    if (suit === 'z') return
    tatsuRuns(t).forEach(n => partial[suit].push(n))
  })

  let best = null
  ;['m', 'p', 's'].forEach(s => {
    let missing = 0
    const lack = []
    ;[1, 4, 7].forEach(start => {
      if (have[s].indexOf(start) >= 0) return
      if (partial[s].indexOf(start) >= 0) missing += 1
      else missing += 2
      lack.push(`${start}${start + 1}${start + 2}`)
    })
    if (!best || missing < best.missing) {
      best = { missing, need: missing ? `${SUIT_NAME[s]}花色缺${lack.join('、')}` : '' }
    }
  })
  return best
}

// ---------- 组合方案 ----------

function exclusive(a, b) {
  if (a === 'kokushi' || b === 'kokushi') {
    const other = a === 'kokushi' ? b : a
    return KOKUSHI_EXCLUSIVE.indexOf(other) >= 0
  }
  return EXCLUSIVE.some(pair => (pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a))
}

function buildCombos(results, minHan) {
  const usable = results.filter(
    r => (r.status === 'done' || r.status === 'possible') && r.han > 0 && r.type !== 'score' &&
      (r.id !== 'doubleRiichi' || r.status === 'done')
  )
  const out = []
  const push = list => {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (exclusive(list[i].id, list[j].id)) return
      }
    }
    const han = list.reduce((s, r) => s + r.han, 0)
    if (han < minHan) return
    const swaps = list.reduce((s, r) => s + (r.status === 'done' ? 0 : r.missing), 0)
    out.push({
      ids: list.map(r => r.id),
      names: list.map(r => r.name),
      label: list.map(r => r.name).join(' + '),
      han,
      swaps,
      allDone: list.every(r => r.status === 'done')
    })
  }
  for (let i = 0; i < usable.length; i++) {
    push([usable[i]])
    for (let j = i + 1; j < usable.length; j++) {
      if (exclusive(usable[i].id, usable[j].id)) continue
      push([usable[i], usable[j]])
      for (let k = j + 1; k < usable.length; k++) {
        if (exclusive(usable[i].id, usable[k].id) || exclusive(usable[j].id, usable[k].id)) continue
        push([usable[i], usable[j], usable[k]])
      }
    }
  }
  out.sort((a, b) => a.swaps - b.swaps || b.han - a.han)
  return out.slice(0, 12)
}

module.exports = {
  analyze,
  tileIdx,
  idxName,
  idxSuit,
  idxNum,
  SUIT_NAME,
  HONORS,
  WINDS,
  SITUATIONAL
}
