// 牌局云函数：三人 / 四人 / 双人十七步，所有牌局状态由服务器裁决
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const games = db.collection('games')
// 每个座位一份「仅含本人可见信息」的物化视图，供客户端实时 watch；
// 不能让客户端直接 watch games 原始文档（含所有玩家手牌）。
let gameViews = null
try { gameViews = db.collection('gameViews') } catch (err) { gameViews = null }
const M = require('./mahjong')

let collectionReady = false
async function ensureCollection() {
  if (collectionReady) return
  try { await db.createCollection('games') } catch (err) {}
  try { await db.createCollection('gameViews') } catch (err) {}
  collectionReady = true
}

const ok = data => ({ code: 0, data })
const fail = msg => ({ code: 1, msg })
const clone = o => JSON.parse(JSON.stringify(o))
const seatCount = mode => (mode === 2 ? 2 : mode === 3 ? 3 : 4)

function newPlayer(p, seat, score) {
  return {
    seat,
    openid: p.openid,
    nickname: p.nickname || '雀士',
    score,
    hand: [],
    pool: [],      // 十七步：自己的 34 张
    queue: [],     // 十七步：待打的 21 张
    melds: [],
    discards: [],
    riichi: false,
    doubleRiichi: false,
    ippatsu: false,
    furiten: false,
    tempFuriten: false,
    rinshan: false,
    buildDone: false,
    hosting: false
  }
}

function log(g, evt) {
  g.log.push(Object.assign({ at: Date.now() }, evt))
  if (g.log.length > 40) g.log = g.log.slice(-40)
}

function jikazeOf(g, seat) {
  return M.seatWind(seat, g.dealer, g.mode)
}

function isDealer(g, seat) {
  return seat === g.dealer
}

// 对指定玩家，当前能否自摸
function firstTurn(g, p) {
  return g.mode !== 2 && !p.discards.length && g.players.every(q => !q.melds.length)
}

function tsumoCheck(g, p) {
  if (g.mode === 2) return null
  const drawn = p.hand.find(t => t.id === p.drawnId)
  if (!drawn) return null
  const types = M.typesOf(p.hand)
  if (!M.isWin(types, p.melds.length)) return null
  const sc = M.score({
    handTypes: types, handTiles: p.hand, winTile: drawn.t,
    melds: p.melds,
    ctx: {
      mode: g.mode, bakaze: g.round.bakaze, jikaze: jikazeOf(g, p.seat),
      riichi: p.riichi, doubleRiichi: p.doubleRiichi, ippatsu: p.ippatsu,
      tsumo: true, rinshan: p.rinshan, houtei: !p.rinshan && g.wall.length === 0,
      tenhou: firstTurn(g, p) && isDealer(g, p.seat),
      chihou: firstTurn(g, p) && !isDealer(g, p.seat),
      doraIndicators: g.doraIndicators, uraIndicators: p.riichi ? g.uraIndicators : [],
      fantaan: g.settings.fantaan
    },
    dealer: isDealer(g, p.seat),
    tsumo: true
  })
  if (!sc.yaku.some(y => y.name !== '宝牌') || sc.han < g.minHan) return null
  return sc
}

// 对某玩家，能否荣和指定牌
function ronCheck(g, p, tile, ctxExtra) {
  if (p.furiten || p.tempFuriten) return null
  const types = M.typesOf(p.hand).concat([tile.t])
  if (!M.isWin(types, p.melds.length)) return null
  const sc = M.score({
    handTypes: types, handTiles: p.hand.concat(tile),
    melds: p.melds,
    ctx: Object.assign({
      mode: g.mode, bakaze: g.round.bakaze, jikaze: jikazeOf(g, p.seat),
      riichi: p.riichi, doubleRiichi: p.doubleRiichi, ippatsu: p.ippatsu,
      tsumo: false, houtei: g.mode !== 2 && g.wall.length === 0, chankan: false,
      doraIndicators: g.doraIndicators, uraIndicators: p.riichi ? g.uraIndicators : [],
      fantaan: g.settings.fantaan
    }, ctxExtra || {}),
    dealer: isDealer(g, p.seat),
    tsumo: false
  })
  if (!sc.yaku.some(y => y.name !== '宝牌') || sc.han < g.minHan) return null
  return sc
}

// 打出一张牌后，其他玩家可执行的鸣牌
function callOptions(g, discard) {
  const opts = {}
  g.players.forEach(p => {
    if (p.seat === discard.seat) return
    const o = {}
    const rc = ronCheck(g, p, discard.tile)
    if (rc) o.ron = true
    if (g.mode !== 2 && !p.riichi && g.wall.length) {
      const types = M.typesOf(p.hand)
      if (M.ponOption(types, discard.tile.t)) o.pon = true
      if (canKan(g) && M.kanOption(types, discard.tile.t)) o.kan = true
      if (seatCount(g.mode) === 4 && (p.seat - discard.seat + 4) % 4 === 1) {
        const chi = M.chiOptions(types, discard.tile.t, g.mode)
        if (chi.length) o.chi = chi
      }
      if (seatCount(g.mode) === 3 && (p.seat - discard.seat + 3) % 3 === 1) {
        const chi = M.chiOptions(types, discard.tile.t, g.mode)
        if (chi.length) o.chi = chi
      }
    }
    if (Object.keys(o).length) opts[p.seat] = o
  })
  return opts
}

function priority(type) {
  return type === 'ron' ? 3 : (type === 'pon' || type === 'kan') ? 2 : 1
}

// 结算并进入下一局
function settle(g, type, winners, ctx) {
  const deltas = {}
  g.players.forEach(p => { deltas[p.seat] = 0 })
  let result
  if (type === 'ryuukyoku') {
    // 听牌方和未听牌方分别平分同一笔听牌费。
    const tenpai = {}
    g.players.forEach(p => { tenpai[p.seat] = M.isTenpai(p.hand, p.melds) })
    const tenpaiSeats = g.players.filter(p => tenpai[p.seat])
    const noten = g.players.length - tenpaiSeats.length
    if (noten && tenpaiSeats.length) {
      const gain = 3000 / tenpaiSeats.length
      const loss = 3000 / noten
      g.players.forEach(p => { deltas[p.seat] = tenpai[p.seat] ? gain : -loss })
    }
    result = { type, tenpai, deltas }
    g.players.forEach(p => { p.score += deltas[p.seat] })
  } else {
    const w = winners[0]
    const p = w.player
    const sc = w.score
    const honba = g.round.honba * 100
    const sticks = g.round.riichiSticks * 1000
    const dealer = isDealer(g, p.seat)
    if (type === 'tsumo') {
      g.players.forEach(q => {
        if (q.seat === p.seat) return
        const pay = (dealer ? sc.payments.tsumoAll : (isDealer(g, q.seat) ? sc.payments.tsumoDealer : sc.payments.tsumoNon)) + honba
        deltas[q.seat] -= pay
        deltas[p.seat] += pay
      })
    } else {
      const from = g.players.find(q => q.seat === ctx.fromSeat)
      const pay = sc.payments.ron + 3 * honba
      if (from) { deltas[from.seat] -= pay; deltas[p.seat] += pay }
    }
    deltas[p.seat] += sticks
    g.round.riichiSticks = 0
    g.players.forEach(q => { q.score += deltas[q.seat] })
    result = {
      type, winnerSeat: p.seat, fromSeat: ctx ? ctx.fromSeat : undefined, tile: ctx ? ctx.tile : undefined,
      han: sc.han, fu: sc.fu, label: sc.label, yaku: sc.yaku, yakuman: sc.yakuman, deltas, dealer
    }
  }
  g.phase = 'end'
  g.result = result
  g.callWindow = null
  log(g, { type: 'result', result })
}

// 同分按起庄座次排。四人使用房间马点，三人取外档，双人只看点差。
function finalize(g) {
  const n = g.players.length
  const order = seat => (seat - (g.firstDealer || 0) + n) % n
  const rank = g.players.slice().sort((a, b) => b.score - a.score || order(a.seat) - order(b.seat))
  const pool = g.round.riichiSticks * 1000
  rank[0].score += pool
  g.round.riichiSticks = 0
  const [inner, outer] = (g.settings.uma || '5-10').split('-').map(Number)
  const uma = n === 4 ? [outer, inner, -inner, -outer] : n === 3 ? [outer, 0, -outer] : [0, 0]
  const target = n === 2 ? g.settings.initialPoints : g.settings.returnPoints || 30000
  g.result.final = rank.map((p, i) => {
    const bonus = i ? 0 : n * (target - g.settings.initialPoints)
    const points = (p.score - target + bonus + uma[i] * 1000) / 1000
    return { seat: p.seat, rank: i + 1, points, uma: uma[i], pool: i ? 0 : pool }
  })
}

function nextRound(g) {
  const r = g.result || {}
  const dealerContinues = r.type === 'ryuukyoku'
    ? r.tenpai && r.tenpai[g.dealer]
    : r.winnerSeat === g.dealer
  const totalRounds = (g.mode === 3 ? 3 : 4) * (g.settings.rounds === 'south' ? 2 : 1)
  if (dealerContinues) {
    g.round.honba += 1
  } else {
    g.round.kyoku += 1
    g.round.honba = r.type === 'ryuukyoku' ? g.round.honba + 1 : 0
    g.dealer = (g.dealer + 1) % seatCount(g.mode)
  }
  if (g.round.kyoku >= totalRounds) {
    finalize(g)
    g.status = 'end'
    return false
  }
  dealRound(g)
  return true
}

function dealRound(g) {
  const n = seatCount(g.mode)
  const wall = M.buildWall(g.mode, g.settings.redFives)
  const players = g.players
  players.forEach((p, i) => {
    p.hand = []
    p.pool = []
    p.queue = []
    p.melds = []
    p.discards = []
    p.riichi = false
    p.doubleRiichi = false
    p.ippatsu = false
    p.furiten = false
    p.tempFuriten = false
    p.rinshan = false
    p.buildDone = false
    p.drawnId = null
  })
  g.round.bakaze = Math.floor(g.round.kyoku / n)
  g.discardCount = 0
  g.lastDiscard = null
  g.callWindow = null
  g.result = null
  g.autoSig = ''
  g.autoDeadline = 0
  g.uraIndicators = []
  g.doraIndicators = []

  if (g.mode === 2) {
    // 十七步：每人 34 张，各选 13 张组听牌，余 21 张为待打牌
    players.forEach(p => { p.pool = wall.splice(0, 34) })
    g.wall = wall
    g.doraIndicators = [wall[wall.length - 1].t]
    g.phase = 'build'
    g.turn = g.dealer
    g.countdown = g.settings.buildTime || 180
    g.buildDeadline = Date.now() + g.countdown * 1000
    log(g, { type: 'deal', mode: 2 })
    return
  }

  players.forEach(p => { p.hand = wall.splice(0, 13) })
  // 王牌中前四张用于岭上，后十张为五对表、里指示牌。
  g.deadWall = wall.splice(-14)
  g.kanCount = 0
  g.wall = wall
  g.doraIndicators = [g.deadWall[4].t]
  g.uraIndicators = [g.deadWall[5].t]
  g.turn = g.dealer
  // 庄家先摸一张
  const d = players[g.dealer]
  const first = wall.splice(0, 1)[0]
  d.hand.push(first)
  d.drawnId = first.id
  g.phase = 'play'
  log(g, { type: 'deal', mode: g.mode })
}

// 轮到下家摸牌（无人鸣牌时）
function advanceTurn(g) {
  const n = seatCount(g.mode)
  g.lastDiscard = null
  g.callWindow = null
  if (g.mode === 2) {
    // 十七步：双方各打 17 张后流局
    if (g.players.every(p => p.discards.length >= 17)) return settle(g, 'ryuukyoku', [])
    g.turn = (g.turn + 1) % n
    g.phase = 'play'
    return
  }
  if (!g.wall.length) return settle(g, 'ryuukyoku', [])
  g.turn = (g.turn + 1) % n
  const p = g.players[g.turn]
  const drawn = g.wall.splice(0, 1)[0]
  if (!p.riichi) p.tempFuriten = false
  p.hand.push(drawn)
  p.drawnId = drawn.id
  g.phase = 'play'
}

// 根据优先级处理鸣牌窗口
function resolveWindow(g) {
  const w = g.callWindow
  if (!w) return
  const decided = seat => w.passed.indexOf(seat) >= 0 || w.pendingRons.indexOf(seat) >= 0 || (w.pendingCall && w.pendingCall.seat === seat)
  const undecided = Object.keys(w.eligible).map(Number).filter(s => !decided(s))
  const hasHigher = (minPri, exceptSeat) => undecided.some(s => s !== exceptSeat && Object.keys(w.eligible[s]).some(k => priority(k) > minPri))

  if (w.pendingRons.length) {
    // 荣和优先：所有能荣和的人都已表态后统一结算
    if (undecided.some(s => w.eligible[s].ron)) return
    // 头跳按放铳者之后的座次裁决，与网络到达顺序无关。
    const distance = seat => (seat - w.discard.seat + g.players.length) % g.players.length
    const winners = w.pendingRons.slice().sort((a, b) => distance(a) - distance(b)).map(seat => {
      const p = g.players.find(x => x.seat === seat)
      const sc = ronCheck(g, p, w.discard.tile, { chankan: w.chankan })
      return sc ? { player: p, score: sc } : null
    }).filter(Boolean)
    if (!winners.length) return finishUnclaimed(g, w)
    const tile = w.discard.tile
    log(g, { type: 'ron', seats: [winners[0].player.seat], tile: tile.t })
    settle(g, 'ron', winners, { fromSeat: w.discard.seat, tile: tile.t })
    return
  }

  if (w.pendingCall) {
    const pc = w.pendingCall
    if (hasHigher(priority(pc.type), pc.seat)) return
    executeCall(g, pc)
    return
  }

  if (!undecided.length) finishUnclaimed(g, w)
}

function finishUnclaimed(g, w) {
  if (!w.chankan) return advanceTurn(g)
  g.callWindow = null
  drawRinshan(g, g.players.find(p => p.seat === w.discard.seat))
}

function canKan(g) {
  return g.mode !== 2 && g.wall.length > 0 && !!g.deadWall && g.kanCount < 4
}

function concealedKans(g, p) {
  if (!canKan(g) || p.drawnId == null) return []
  const options = M.ankanOptions(p.hand)
  if (!p.riichi) return options
  if (g.mode === 2) return null
  const drawn = p.hand.find(t => t.id === p.drawnId)
  const before = M.typesOf(p.hand.filter(t => t.id !== p.drawnId))
  return options.filter(t => drawn && drawn.t === t && M.canRiichiKan(before, p.melds.length, t))
}

function drawRinshan(g, p) {
  if (!canKan(g)) throw new Error('没有可用的岭上牌')
  const tile = g.deadWall[g.kanCount]
  g.deadWall[g.kanCount++] = g.wall.pop()
  p.hand.push(tile)
  p.drawnId = tile.id
  p.rinshan = true
  g.players.forEach(q => { q.ippatsu = false })
  g.doraIndicators.push(g.deadWall[4 + 2 * g.kanCount].t)
  g.uraIndicators.push(g.deadWall[5 + 2 * g.kanCount].t)
  g.phase = 'play'
  g.turn = p.seat
}

function executeCall(g, pc) {
  const w = g.callWindow
  const p = g.players.find(x => x.seat === pc.seat)
  const tile = w.discard.tile
  const take = ids => {
    const got = []
    ids.forEach(id => {
      const i = p.hand.findIndex(x => x.id === id)
      if (i >= 0) got.push(p.hand.splice(i, 1)[0])
    })
    return got
  }
  p.tempFuriten = false
  if (pc.type === 'chi') {
    const got = take(pc.data.ids)
    if (got.length !== 2) { advanceTurn(g); return }
    p.melds.push({ type: 'chi', tiles: [tile].concat(got).sort((a, b) => a.t - b.t), from: w.discard.seat })
  } else if (pc.type === 'pon') {
    const got = take(pc.data.ids)
    if (got.length !== 2) { advanceTurn(g); return }
    p.melds.push({ type: 'pon', tiles: [tile].concat(got), from: w.discard.seat })
  } else if (pc.type === 'kan') {
    const got = take(pc.data.ids)
    if (got.length !== 3) { advanceTurn(g); return }
    p.melds.push({ type: 'kan', tiles: [tile].concat(got), from: w.discard.seat })
  }
  g.players.forEach(q => { q.ippatsu = false })
  p.drawnId = null
  g.lastDiscard = null
  log(g, { type: 'call', seat: p.seat, kind: pc.type, from: w.discard.seat, tile: tile.t })
  g.callWindow = null
  if (pc.type === 'kan') {
    drawRinshan(g, p)
  } else {
    g.phase = 'play'
    g.turn = p.seat
  }
}

// 打牌裁决（玩家手动与超时托管共用）。成功返回 null，失败返回错误信息。
function applyDiscard(g, seat, tileId, wantRiichi) {
  const me = g.players.find(p => p.seat === seat)
  if (!me) return '玩家不存在'
  const isMyTurn = g.phase === 'play' && g.turn === seat
  if (!isMyTurn) return '还没轮到你打牌'

  let tile
  if (g.mode === 2) {
    const qi = me.queue.findIndex(x => x.id === tileId)
    if (qi < 0) return '这张牌不在待打牌中'
    tile = me.queue.splice(qi, 1)[0]
  } else {
    const i = me.hand.findIndex(x => x.id === tileId)
    if (i < 0) return '这张牌不在手中'
    if (me.riichi && me.drawnId != null && me.drawnId !== tileId) return '立直后只能打出摸到的牌'
    tile = me.hand.splice(i, 1)[0]
  }

  if (wantRiichi && g.mode !== 2) {
    if (me.melds.some(m => m.type !== 'ankan') || me.riichi || me.score < 1000) return '当前不能立直'
    if (!M.isTenpai(me.hand, me.melds)) return '打出后未听牌，不能立直'
    me.riichi = true
    me.doubleRiichi = firstTurn(g, me)
    me.ippatsu = true
    me.score -= 1000
    g.round.riichiSticks += 1
    log(g, { type: 'riichi', seat: me.seat })
  }
  if (!wantRiichi) me.ippatsu = false
  tile.riichi = !!wantRiichi
  me.drawnId = null
  me.discards.push(tile)
  me.rinshan = false
  if (!me.riichi) {
    me.ippatsu = false
    me.tempFuriten = false
    const waits = M.waitsOf(M.typesOf(me.hand), me.melds.length)
    me.furiten = me.discards.some(d => waits.indexOf(d.t) >= 0)
  } else {
    const waits = M.waitsOf(M.typesOf(me.hand), me.melds.length)
    if (me.discards.some(d => waits.indexOf(d.t) >= 0)) me.furiten = true
  }
  g.lastDiscard = { seat: me.seat, tile }
  g.discardCount += 1
  log(g, { type: 'discard', seat: me.seat, tile: tile.t, riichi: !!tile.riichi })

  g.phase = 'call'
  g.callWindow = { discard: g.lastDiscard, eligible: callOptions(g, g.lastDiscard), passed: [], pendingRons: [], pendingCall: null }
  resolveWindow(g)
  return null
}

// 托管选牌：优先向听数最小；同分时优先安全牌/字牌/幺九（稳守）。
function chooseAutoDiscard(g, p) {
  if (g.mode === 2) {
    const q = p.queue.length ? p.queue : p.hand
    return q[Math.floor(Math.random() * q.length)].id
  }
  if (p.riichi && p.drawnId != null) return p.drawnId

  const riichiOpponents = g.players.filter(q => q.seat !== p.seat && q.riichi)
  const candidates = p.hand.map(tile => {
    const rest = p.hand.filter(x => x.id !== tile.id).map(x => x.t)
    let shanten = 99
    try { shanten = M.shantenOf(rest, p.melds.length) } catch (err) {}
    // 对所有立直家都是现物（其牌河里出现过）则更安全
    let safety = 0
    if (riichiOpponents.length) {
      const allGenbutsu = riichiOpponents.every(q => q.discards.some(d => d.t === tile.t))
      if (allGenbutsu) safety -= 12
      else if (riichiOpponents.some(q => q.discards.some(d => d.t === tile.t))) safety -= 4
    }
    if (tile.t >= 27) safety -= 2          // 字牌
    else if (tile.t % 9 === 0 || tile.t % 9 === 8) safety -= 1 // 幺九
    const score = shanten * 100 + safety + Math.random() * 0.5
    return { id: tile.id, score }
  })
  candidates.sort((a, b) => a.score - b.score)
  return candidates[0].id
}

function hostTimeoutMs(g) {
  const sec = Number(g.settings && g.settings.thinkTime)
  if (sec === 0) return 0 // 测试/云端模拟用：立即托管
  // 线上取「思考设置」与 15 秒托管宽限的较大值，避免真人短暂犹豫被接管
  const base = Number.isFinite(sec) && sec >= 1 ? sec * 1000 : 5000
  return Math.max(15000, base)
}

function autoSig(g) {
  const w = g.callWindow
  return [
    g.phase, g.turn, g.discardCount, g.kanCount || 0,
    g.lastDiscard && g.lastDiscard.tile ? g.lastDiscard.tile.id : '',
    w ? [
      w.discard.seat, w.discard.tile.id,
      (w.passed || []).join(''),
      (w.pendingRons || []).join(''),
      w.pendingCall ? w.pendingCall.seat + w.pendingCall.type : ''
    ].join('_') : '',
    g.result ? g.result.type + ':' + (g.result.winnerSeat || '') : ''
  ].join('|')
}

// 超时/掉线托管：在任意请求进入时惰性推进一个超时动作。返回是否发生变更。
function maybeAutoAct(g) {
  if (!g || g.status !== 'playing') return false
  if (g.mode === 2 && g.phase === 'build') return false // 组牌超时由原有 autoBuild 处理

  const sig = autoSig(g)
  const now = Date.now()
  if (g.autoSig !== sig) {
    g.autoSig = sig
    const delay = g.phase === 'end' ? (hostTimeoutMs(g) === 0 ? 0 : 20000) : hostTimeoutMs(g)
    g.autoDeadline = now + delay
    return true // 首次设置截止时间也需要持久化
  }
  if (!g.autoDeadline || now < g.autoDeadline) return false

  // 截止：清空签名，动作后状态变化会重新计时
  g.autoSig = ''
  g.autoDeadline = 0

  if (g.phase === 'end') {
    if (g.status === 'end') return false
    nextRound(g)
    return true
  }

  if (g.phase === 'play') {
    const p = g.players.find(q => q.seat === g.turn)
    if (!p) return false
    p.hosting = true
    const win = tsumoCheck(g, p)
    if (win) {
      log(g, { type: 'tsumo', seat: p.seat, han: win.han, auto: true })
      settle(g, 'tsumo', [{ player: p, score: win }], {})
      return true
    }
    const tileId = chooseAutoDiscard(g, p)
    const err = applyDiscard(g, p.seat, tileId, false)
    if (err) return false
    log(g, { type: 'host', seat: p.seat, action: 'discard' })
    return true
  }

  if (g.phase === 'call' && g.callWindow) {
    const w = g.callWindow
    let acted = false
    Object.keys(w.eligible).map(Number).forEach(seat => {
      const opts = w.eligible[seat]
      const decided = w.passed.indexOf(seat) >= 0 ||
        w.pendingRons.indexOf(seat) >= 0 ||
        (w.pendingCall && w.pendingCall.seat === seat)
      if (decided) return
      const p = g.players.find(q => q.seat === seat)
      if (p) p.hosting = true
      // 稳守托管：能荣和则和，其余鸣牌（吃/碰/杠）一律跳过，避免冒进
      if (opts.ron) {
        w.pendingRons.push(seat)
      } else {
        w.passed.push(seat)
      }
      acted = true
    })
    if (acted) {
      resolveWindow(g)
      return true
    }
  }
  return false
}


// 给每个玩家生成可见视图
function publicView(g, openid) {
  const me = g.players.find(p => p.openid === openid)
  const view = {
    roomId: g.roomId,
    mode: g.mode,
    status: g.status,
    phase: g.phase,
    round: g.round,
    dealer: g.dealer,
    turn: g.turn,
    wallCount: g.mode === 2 ? 0 : g.wall.length,
    doraIndicators: g.doraIndicators,
    minHan: g.minHan,
    settings: { fantaan: g.settings.fantaan, redFives: g.settings.redFives, rounds: g.settings.rounds, initialPoints: g.settings.initialPoints, thinkTime: g.settings.thinkTime },
    lastDiscard: g.lastDiscard ? { seat: g.lastDiscard.seat, tile: g.lastDiscard.tile } : null,
    meSeat: me ? me.seat : null,
    buildDeadline: g.buildDeadline || 0,
    autoDeadline: g.autoSig === autoSig(g) ? g.autoDeadline || 0 : 0,
    version: g.version || 0,
    updatedAt: g.updatedAt || 0,
    discardCount: g.discardCount,
    result: g.result,
    log: g.log.slice(-12),
    players: g.players.map(p => ({
      seat: p.seat,
      nickname: p.nickname,
      score: p.score,
      handCount: p.hand.length,
      melds: p.melds.map(m => ({ type: m.type, tiles: m.tiles.map(t => ({ t: t.t, red: !!t.red })), from: m.from })),
      discards: p.discards.map(d => ({ t: d.t, red: !!d.red, riichi: !!d.riichi })),
      riichi: p.riichi,
      buildDone: p.buildDone,
      hosting: !!p.hosting,
      furiten: p.furiten || p.tempFuriten
    }))
  }
  if (me) {
    const mine = view.players.find(p => p.seat === me.seat)
    mine.hand = me.hand.map(t => ({ id: t.id, t: t.t, red: !!t.red })).sort((a, b) => Number(a.id === me.drawnId) - Number(b.id === me.drawnId) || a.t - b.t || a.id - b.id)
    mine.pool = me.pool.map(t => ({ id: t.id, t: t.t, red: !!t.red }))
    mine.queue = me.queue.map(t => ({ id: t.id, t: t.t, red: !!t.red }))
    mine.drawnId = me.drawnId == null ? null : me.drawnId
    mine.melds = me.melds.map(m => ({ type: m.type, tiles: m.tiles.map(t => ({ t: t.t, red: !!t.red })), from: m.from }))
    mine.jikaze = jikazeOf(g, me.seat)
    const types = M.typesOf(me.hand)
    const myTurn = g.phase === 'play' && g.turn === me.seat
    mine.canRiichi = g.mode !== 2 && myTurn && me.melds.every(m => m.type === 'ankan') && !me.riichi && me.score >= 1000 &&
      me.hand.some(tile => M.isTenpai(me.hand.filter(x => x.id !== tile.id), me.melds))
    mine.tsumo = myTurn ? tsumoCheck(g, me) : null
    mine.rinshan = me.rinshan
    mine.ankan = myTurn ? concealedKans(g, me) : []
    mine.kakan = myTurn && canKan(g) && me.drawnId != null && !me.riichi ? M.kakanOptions(me.hand, me.melds).map(m => ({ meldIndex: me.melds.indexOf(m), tiles: m.tiles.map(t => t.t), from: m.from })) : []
    if (g.phase === 'call' && g.callWindow) {
      const w = g.callWindow
      const decided = w.passed.indexOf(me.seat) >= 0 || w.pendingRons.indexOf(me.seat) >= 0 || (w.pendingCall && w.pendingCall.seat === me.seat)
      mine.options = decided ? null : (w.eligible[me.seat] || null)
      mine.passed = w.passed.indexOf(me.seat) >= 0
      // 需要表态的座位（供 UI 显示“等待其他玩家”）
      view.callWaiting = g.players.filter(p => p.seat !== w.discard.seat && w.eligible[p.seat] &&
        w.passed.indexOf(p.seat) < 0 && w.pendingRons.indexOf(p.seat) < 0 && !(w.pendingCall && w.pendingCall.seat === p.seat)).map(p => p.seat)
      view.callDiscard = w.discard
      view.chankan = !!w.chankan
    } else {
      mine.options = null
      mine.passed = false
    }
  }
  return view
}

async function findGame(roomId) {
  const res = await games.where({ roomId }).limit(1).get()
  return res.data[0] || null
}

async function publishViews(g) {
  if (!gameViews) return
  try {
    await Promise.all(g.players.map(async p => {
      const view = publicView(g, p.openid)
      const id = 'v_' + g.roomId + '_' + p.openid
      const data = {
        roomId: g.roomId,
        openid: p.openid,
        seat: p.seat,
        updatedAt: g.updatedAt || Date.now(),
        view
      }
      try {
        await gameViews.doc(id).set({ data })
      } catch (err) {
        try { await gameViews.add({ data: Object.assign({ _id: id }, data) }) } catch (e2) {}
      }
    }))
  } catch (err) {
    // 实时视图只是加速通道，失败不影响权威牌局写入与轮询
    console.warn('[game] publishViews skipped', err && err.message)
  }
}

async function saveGame(g) {
  // 动作落库时同时启动计时，避免下一次轮询仅为计时而改变版本。
  if (g.status === 'playing' && g.phase !== 'build' && g.autoSig !== autoSig(g)) maybeAutoAct(g)
  const version = g.version || 0
  g.version = version + 1
  g.updatedAt = Date.now()
  const data = clone(g)
  delete data._id
  await db.runTransaction(async tx => {
    const ref = tx.collection('games').doc(g._id)
    const current = (await ref.get()).data
    if (!current || current.status === 'end' || (current.version || 0) !== version) {
      throw new Error('牌局已更新，请刷新后重试')
    }
    if (g.status === 'end') {
      const room = tx.collection('rooms').doc(g.roomId)
      const snapshot = (await room.get()).data
      if (!snapshot || snapshot.status !== 'playing') throw new Error('房间已关闭')
      await room.update({ data: { status: 'ended', endedReason: 'finished', updatedAt: g.updatedAt,
        version: (snapshot.version || 0) + 1 } })
    }
    await ref.set({ data })
  })
  await publishViews(g)
}

exports.main = async event => {
  await ensureCollection()
  const { OPENID } = cloud.getWXContext()
  const action = event.action

  try {
    if (action === 'init') {
      const roomId = String(event.roomId || '')
      if (!roomId) return fail('缺少房间参数')
      const room = (await db.collection('rooms').doc(roomId).get()).data
      if (!room || room.status !== 'playing') return fail('房间不存在或未开局')
      if (!room.players.some(p => p.openid === OPENID)) return fail('你不在该房间中')
      const exist = await findGame(roomId)
      if (exist) return exist.players.some(p => p.openid === OPENID)
        ? ok(publicView(exist, OPENID)) : fail('你不在该对局中')

      const mode = room.mode
      if (![2, 3, 4].includes(mode)) return fail('房间模式不正确')
      const inputSettings = room.settings || {}
      const settings = Object.assign(
        { fantaan: true, redFives: true, rounds: 'east', initialPoints: 25000 },
        inputSettings,
        { thinkTime: Number(inputSettings.thinkTime) >= 0 ? Number(inputSettings.thinkTime) : 5 }
      )
      const players = room.players.map((p, i) => newPlayer(p, i, settings.initialPoints))
      if (players.length !== seatCount(mode)) return fail('人数与模式不符')

      // 同一房间只建一份牌局：固定 _id，重复创建时返回已有牌局
      const g = {
        _id: 'g_' + roomId,
        roomId,
        mode,
        status: 'playing',
        phase: 'play',
        minHan: Math.max(0, Number(settings.minHan) || 0),
        settings,
        round: { bakaze: 0, kyoku: 0, honba: 0, riichiSticks: 0 },
        dealer: Math.floor(Math.random() * players.length),
        turn: 0,
        wall: [],
        doraIndicators: [],
        uraIndicators: [],
        players,
        lastDiscard: null,
        discardCount: 0,
        callWindow: null,
        result: null,
        log: [],
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      g.firstDealer = g.dealer
      dealRound(g)
      if (hostTimeoutMs(g) > 0) maybeAutoAct(g)
      const data = clone(g)
      delete data._id
      try {
        await games.add({ data: Object.assign({ _id: g._id }, data) })
        await publishViews(g)
      } catch (err) {
        // 已被其他玩家抢先创建：以已有牌局为准
        const exist2 = await findGame(roomId)
        if (exist2) return ok(publicView(exist2, OPENID))
        throw err
      }
      return ok(publicView(g, OPENID))
    }

    const g = await findGame(String(event.roomId || ''))
    if (!g) return fail('对局不存在')
    const me = g.players.find(p => p.openid === OPENID)
    if (!me) return fail('你不在该对局中')
    if (action !== 'get' && event.expectedVersion != null && event.expectedVersion !== (g.version || 0)) {
      return fail('牌局已更新，请刷新后重试')
    }

    // ---------- 超时自动组牌（十七步）：任何请求进来都先检查 ----------
    if (g.mode === 2 && g.phase === 'build' && g.buildDeadline && Date.now() > g.buildDeadline) {
      g.players.forEach(p => {
        if (p.buildDone) return
        const pick = autoBuild(p.pool)
        p.hand = pick.hand
        p.queue = pick.queue
        p.buildDone = true
      })
      g.phase = 'play'
      g.turn = g.dealer
      g.players.forEach(p => { p.riichi = true })
      log(g, { type: 'buildDone', auto: true })
      await saveGame(g)
    }

    // 超时托管只由轮询/重连的 get 惰性驱动，避免和玩家主动操作竞争
    if (action === 'get') {
      if (g.status === 'playing' && maybeAutoAct(g)) {
        try { await saveGame(g) } catch (err) {
          if (err.message !== '牌局已更新，请刷新后重试') throw err
          return ok(publicView(await findGame(g.roomId), OPENID))
        }
      }
      return ok(publicView(g, OPENID))
    }

    if (g.status === 'end') return fail('对局已结束')

    // ---------- 十七步组牌 ----------
    if (action === 'build') {
      if (g.mode !== 2 || g.phase !== 'build' || me.buildDone) return fail('当前不可组牌')
      const ids = (event.tiles || []).map(Number)
      if (ids.length !== 13 || new Set(ids).size !== 13) return fail('请选择 13 张牌')
      const hand = me.pool.filter(t => ids.indexOf(t.id) >= 0)
      if (hand.length !== 13) return fail('所选牌不在你的牌山中')
      if (!M.isTenpai(hand, [])) return fail('这 13 张牌尚未听牌，请重新选择')
      me.hand = hand.sort((a, b) => a.t - b.t)
      me.queue = me.pool.filter(t => ids.indexOf(t.id) < 0)
      me.buildDone = true
      me.hosting = false
      if (g.players.every(p => p.buildDone)) {
        g.phase = 'play'
        g.turn = g.dealer
        me.riichi = true
        g.players.forEach(p => { p.riichi = true })
        log(g, { type: 'buildDone' })
      }
      await saveGame(g)
      return ok(publicView(g, OPENID))
    }

    // ---------- 打牌 ----------
    if (action === 'discard') {
      const tileId = Number(event.tileId)
      const wantRiichi = !!event.riichi && g.mode !== 2
      const err = applyDiscard(g, me.seat, tileId, wantRiichi)
      if (err) return fail(err)
      me.hosting = false
      await saveGame(g)
      return ok(publicView(g, OPENID))
    }

    // ---------- 自摸 ----------
    if (action === 'tsumo') {
      if (g.phase !== 'play' || g.turn !== me.seat) return fail('当前不能自摸')
      const sc = tsumoCheck(g, me)
      if (!sc) return fail('未达到和牌条件或番数不足')
      me.hosting = false
      log(g, { type: 'tsumo', seat: me.seat, han: sc.han })
      settle(g, 'tsumo', [{ player: me, score: sc }], {})
      await saveGame(g)
      return ok(publicView(g, OPENID))
    }

    // ---------- 暗杠 / 补杠 ----------
    if (action === 'ankan' || action === 'kakan') {
      if (g.phase !== 'play' || g.turn !== me.seat || !canKan(g) || me.drawnId == null) return fail('当前不能杠')
      me.hosting = false
      let kanMeld
      if (action === 'ankan') {
        const t = Number(event.tileType)
        if (!concealedKans(g, me).includes(t)) return fail('当前不能暗杠这张牌')
        const four = me.hand.filter(x => x.t === t)
        if (four.length !== 4) return fail('没有这四张牌')
        me.hand = me.hand.filter(x => x.t !== t)
        kanMeld = { type: 'ankan', tiles: four, from: me.seat }
        me.melds.push(kanMeld)
      } else {
        if (me.riichi) return fail('立直后不能补杠')
        const idx = Number(event.meldIndex)
        const m = me.melds[idx]
        if (!m || m.type !== 'pon') return fail('没有可补杠的刻子')
        const i = me.hand.findIndex(x => x.t === m.tiles[0].t)
        if (i < 0) return fail('手里没有这张牌')
        const tile = me.hand.splice(i, 1)[0]
        m.tiles.push(tile)
        m.type = 'kakan'
        kanMeld = m
      }
      log(g, { type: 'kan', seat: me.seat, kind: action, tileType: kanMeld.tiles[0].t })
      if (action === 'kakan') {
        // 抢杠窗口：其他人只能荣和
        g.players.forEach(p => { p.ippatsu = false })
        const tile = kanMeld.tiles[3]
        g.callWindow = { discard: { seat: me.seat, tile }, eligible: {}, passed: [], pendingRons: [], pendingCall: null, chankan: true }
        g.players.forEach(p => {
          if (p.seat === me.seat) return
          if (ronCheck(g, p, tile, { chankan: true })) g.callWindow.eligible[p.seat] = { ron: true }
        })
        if (!Object.keys(g.callWindow.eligible).length) {
          g.callWindow = null
          drawRinshan(g, me)
        } else {
          g.phase = 'call'
        }
      } else {
        drawRinshan(g, me)
      }
      await saveGame(g)
      return ok(publicView(g, OPENID))
    }

    // ---------- 鸣牌 / 荣和 / 跳过 ----------
    if (action === 'call' || action === 'pass') {
      const w = g.callWindow
      if (g.phase !== 'call' || !w) return fail('当前没有可响应的牌')
      const myOpts = w.eligible[me.seat]
      if (!myOpts || w.passed.indexOf(me.seat) >= 0) return fail('当前不能响应')
      if (w.pendingRons.indexOf(me.seat) >= 0 || (w.pendingCall && w.pendingCall.seat === me.seat)) return fail('已表态')

      if (action === 'pass') {
        w.passed.push(me.seat)
        me.hosting = false
        if (myOpts.ron) me.tempFuriten = true
        log(g, { type: 'pass', seat: me.seat })
      } else {
        const type = event.type
        if (!['ron', 'chi', 'pon', 'kan'].includes(type) || !myOpts[type]) return fail('不能执行该操作')
        me.hosting = false
        if (type !== 'ron' && w.pendingCall && priority(type) <= priority(w.pendingCall.type)) {
          return fail('已有优先鸣牌，请选择荣和或跳过')
        }
        if (type !== 'ron' && myOpts.ron) me.tempFuriten = true
        if (type === 'ron') {
          w.pendingRons.push(me.seat)
          log(g, { type: 'ronPending', seat: me.seat })
        } else if (type === 'chi') {
          const ids = (event.ids || []).map(Number)
          const pair = me.hand.filter(x => ids.indexOf(x.id) >= 0)
          const okChi = ids.length === 2 && pair.length === 2 && myOpts.chi.some(pat => {
            const need = pat.filter(t => t !== w.discard.tile.t)
            const have = pair.map(x => x.t).sort().join(',')
            return have === need.sort().join(',')
          })
          if (!okChi) return fail('吃牌组合不正确')
          w.pendingCall = { seat: me.seat, type: 'chi', data: { ids } }
        } else {
          const ids = (event.ids || []).map(Number)
          const need = type === 'pon' ? 2 : 3
          const got = me.hand.filter(x => ids.indexOf(x.id) >= 0 && x.t === w.discard.tile.t)
          if (ids.length !== need || got.length !== need) return fail('碰杠牌不正确')
          w.pendingCall = { seat: me.seat, type, data: { ids } }
        }
      }
      resolveWindow(g)
      await saveGame(g)
      return ok(publicView(g, OPENID))
    }

    // ---------- 下一局 ----------
    if (action === 'next') {
      if (g.phase !== 'end') return fail('本局尚未结束')
      nextRound(g)
      await saveGame(g)
      return ok(publicView(g, OPENID))
    }

    return fail('未知操作：' + action)
  } catch (err) {
    if (err.message !== '牌局已更新，请刷新后重试') console.error('[game]', action, err)
    return fail(err.message || '服务异常，请稍后重试')
  }
}

// 十七步超时：自动找一组听牌
function autoBuild(pool) {
  // 用向听数做「换一张牌」下降，保证组出听牌
  const sh = hand => M.shantenOf(hand.map(x => x.t), 0)
  let pool2 = pool.slice().sort(() => Math.random() - 0.5)
  let hand = pool2.slice(0, 13)
  let rest = pool2.slice(13)
  let cur = sh(hand)
  for (let iter = 0; iter < 3000 && cur > 0; iter++) {
    let improved = false
    for (let a = 0; a < hand.length && !improved; a++) {
      for (let b = 0; b < rest.length; b++) {
        const h2 = hand.slice(); h2[a] = rest[b]
        const s2 = sh(h2)
        if (s2 < cur || (s2 === cur && Math.random() < 0.1)) {
          const tmp = hand[a]; hand = h2; rest[b] = tmp; cur = s2; improved = true; break
        }
      }
    }
    if (!improved) {
      pool2 = pool.slice().sort(() => Math.random() - 0.5)
      hand = pool2.slice(0, 13); rest = pool2.slice(13); cur = sh(hand)
    }
  }
  if (!M.isTenpai(hand, [])) {
    // 极端情况：退回到七对子形式（34 张里通常能凑出 6 对）
    const c = new Array(34).fill(0)
    pool.forEach(x => c[x.t]++)
    const prefer = []
    for (let t = 0; t < 34 && prefer.length < 12; t++) if (c[t] >= 2) prefer.push(t, t)
    if (prefer.length === 12) {
      const hand2 = []
      const used = {}
      pool.forEach(x => { if (prefer.indexOf(x.t) >= 0 && (used[x.t] || 0) < 2) { used[x.t] = (used[x.t] || 0) + 1; hand2.push(x) } })
      const extra = pool.find(x => hand2.indexOf(x) < 0)
      if (extra) hand2.push(extra)
      if (M.isTenpai(hand2, [])) hand = hand2
    }
  }
  const ids = hand.map(t => t.id)
  return { hand, queue: pool.filter(t => ids.indexOf(t.id) < 0) }
}
