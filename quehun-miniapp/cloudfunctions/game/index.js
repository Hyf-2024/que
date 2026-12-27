// 牌局云函数：瓦西子 / 三人 / 四人 / 双人十七步，所有牌局状态由服务器裁决
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const games = db.collection('games')
const rooms = db.collection('rooms')
const { expire, IDLE } = require('./idle')
// 每个座位一份「仅含本人可见信息」的物化视图，供客户端实时 watch；
// 不能让客户端直接 watch games 原始文档（含所有玩家手牌）。
let gameViews = null
try { gameViews = db.collection('gameViews') } catch (err) { gameViews = null }
const M = require('./mahjong')
const Replay=require('./replay')
const Skills=require('./skills')
const Opening=require('./opening')
const { randomInt } = require('crypto')

// 每类独立抽出一张不透明牌，红五与其他牌的概率一致。牌池没有摸牌顺序。
function prepareBag(tiles) {
  const groups = Array.from({length:34},()=>[])
  for (const tile of tiles) {
    tile.hidden = false
    groups[tile.t].push(tile)
  }
  for (const group of groups) group[randomInt(group.length)].hidden = true
}
function takeTile(g) {
  const pool = g.wall
  if (!g.settings.washizu) return pool.shift()
  const i = randomInt(pool.length)
  const tile = pool[i]
  pool[i] = pool[pool.length-1]
  pool.pop()
  return tile
}
function moveVersion(g) {
  return g.moveVersion == null ? g.version || 0 : g.moveVersion
}

let collectionReady = false
async function ensureCollection() {
  if (collectionReady) return
  await Promise.all(['games', 'gameViews'].map(async name => {
    try { await db.createCollection(name) } catch (err) {}
  }))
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
    isBot: p.isBot === true,
    ...(p.isBot ? { difficulty: p.difficulty || 'normal' } : {}),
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
  g.eventNumber=(g.eventNumber||0)+1
  g.log.push(Object.assign({ at: Date.now(),seq:g.eventNumber }, evt))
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
  return g.mode !== 2 && !g.players.some(q=>q.north) && !p.discards.length && g.players.every(q => !q.melds.length)
}

function whyDenied(g, sc) {
  if(!sc.yaku.some(y=>y.name!=='宝牌')) return '无役，宝牌不能单独和牌'
  return sc.han<g.minHan ? '仅 '+sc.han+' 番，需 '+g.minHan+' 番' : ''
}
function tsumoCheck(g, p, info) {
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
      north:p.north||0, riichi: p.riichi, doubleRiichi: p.doubleRiichi, ippatsu: p.ippatsu,
      tsumo: true, pact:p.magic?.contractDraw, rinshan: p.rinshan, houtei: !p.rinshan && !p.magic?.contractDraw && g.wall.length === 0,
      tenhou: firstTurn(g, p) && isDealer(g, p.seat),
      chihou: firstTurn(g, p) && !isDealer(g, p.seat),
      doraIndicators: g.doraIndicators, uraIndicators: p.riichi ? g.uraIndicators : [],
      fantaan: g.settings.fantaan
    },
    dealer: isDealer(g, p.seat),
    tsumo: true
  })
  const reason=whyDenied(g,sc)
  if (info && reason) info.noWin=reason
  return reason ? null : sc
}

// 对某玩家，能否荣和指定牌
function ronCheck(g, p, tile, ctxExtra, explain=false) {
  const types = M.typesOf(p.hand).concat([tile.t])
  if (!M.isWin(types, p.melds.length)) return null
  if (p.furiten || p.tempFuriten || p.magic?.suspended) {
    if(explain) p.noWin=furitenReason(p)
    return null
  }
  const sc = M.score({
    handTypes: types, handTiles: p.hand.concat(tile),
    melds: p.melds,
    ctx: Object.assign({
      mode: g.mode, bakaze: g.round.bakaze, jikaze: jikazeOf(g, p.seat),
      north:p.north||0, riichi: p.riichi, doubleRiichi: p.doubleRiichi, ippatsu: p.ippatsu,
      tsumo: false, houtei: g.mode !== 2 && g.wall.length === 0, chankan: false,
      doraIndicators: g.doraIndicators, uraIndicators: p.riichi ? g.uraIndicators : [],
      fantaan: g.settings.fantaan
    }, ctxExtra || {}),
    dealer: isDealer(g, p.seat),
    tsumo: false
  })
  const reason=whyDenied(g,sc)
  if (explain && reason) p.noWin=reason
  return reason ? null : sc
}

// 打出一张牌后，其他玩家可执行的鸣牌
function furitenReason(p) {
  if(p.magic?.suspended)return '回溯振听 · 下次正常摸牌解除'
  if (p.furiten) return '振听 · 自己打过待牌'
  if (p.tempFuriten) return p.riichi?'振听 · 立直后放过荣和':'同巡振听 · 下次摸牌解除'
  return ''
}
function canAbortNine(g,p) {
  if (Skills.locked(p) || g.settings.abortive===false || g.phase!=='play' || g.turn!==p.seat || p.drawnId==null || !firstTurn(g,p)) return false
  return new Set(M.typesOf(p.hand).filter(t=>t>=27 || t%9===0 || t%9===8)).size>=9
}
function abortAfterDiscard(g) {
  if (g.mode===2 || g.settings.abortive===false) return ''
  if (g.kanCount===4 && g.players.filter(p=>p.melds.some(m=>['ankan','kan','kakan'].includes(m.type))).length>1) return '四杠散了'
  if (g.mode!==4) return ''
  if (g.players.every(p=>p.riichi)) return '四家立直'
  const wind=g.players[0].discards[0]?.t
  if (g.discardCount===4 && wind>=27 && wind<=30 &&
      g.players.every(p=>!p.melds.length && p.discards.length===1 && p.discards[0].t===wind)) return '四风连打'
  return ''
}
function callOptions(g, discard, ronOnly) {
  const opts = {}
  g.players.forEach(p => {
    if (p.seat === discard.seat) return
    const o = {}
    const rc = ronCheck(g, p, discard.tile, null, true)
    if (rc) o.ron = true
    if (!ronOnly && g.mode !== 2 && !p.riichi && !Skills.locked(p) && g.wall.length) {
      const types = M.typesOf(p.hand)
      if (M.ponOption(types, discard.tile.t)) o.pon = true
      if (canKan(g) && M.kanOption(types, discard.tile.t)) o.kan = true
      const distance=(p.seat-discard.seat+4)%4
      if (seatCount(g.mode) === 4 && (distance===1 || p.magic?.wind===discard.seat)) {
        const chi = M.chiOptions(types, discard.tile.t, g.mode)
        if (chi.length) o.chi = chi
      }
      if (g.settings.chi3!==false && seatCount(g.mode) === 3 && (p.seat - discard.seat + 3) % 3 === 1) {
        const chi = M.chiOptions(types, discard.tile.t, g.mode)
        if (chi.length) o.chi = chi
      }
    }
    if(g.settings.kuikae){
      const canFollow=(kind,types)=>{
        const rest=p.hand.slice()
        for(const t of types)rest.splice(rest.findIndex(x=>x.t===t),1)
        const blocked=forbidden(kind,discard.tile.t,[discard.tile.t,...types])
        return rest.some(tile=>!blocked.includes(tile.t))
      }
      if(o.pon && !canFollow('pon',[discard.tile.t,discard.tile.t]))delete o.pon
      if(o.chi){
        o.chi=o.chi.filter(run=>canFollow('chi',run.filter(t=>t!==discard.tile.t)))
        if(!o.chi.length)delete o.chi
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
  if (type === 'ryuukyoku' && ctx?.reason) {
    result={type,deltas,abortive:true,reason:ctx.reason}
  } else if (type === 'ryuukyoku') {
    // 听牌方和未听牌方分别平分同一笔听牌费。
    const tenpai = {}
    g.players.forEach(p => { tenpai[p.seat] = M.isTenpai(p.hand, p.melds,g.mode) })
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
      parts:sc.parts,base:sc.base,payments:sc.payments,honba:g.round.honba,sticks,north:p.north||0,
      han: sc.han, fu: sc.fu, label: sc.label, yaku: sc.yaku, yakuman: sc.yakuman, deltas, dealer
    }
  }
  if(g.settings.skill)result.skills=g.players.map(p=>({opening:p.magic.opening,spent:p.magic.spent,uses:p.magic.uses,
    victim:p.magic.victim,restricted:p.magic.restricted,points:g.settings.economy==='B'}))
  // 仅正常结算展示最终手牌。十七步的牌池、待打区及内部编号始终不公开。
  const face=t=>({t:t.t,red:!!t.red})
  result.hands=g.players.map(p=>({
    seat:p.seat,hand:p.hand.map(face).sort((a,b)=>a.t-b.t),
    melds:p.melds.map(m=>m.tiles.map(face)),north:p.north||0
  }))
  if (winners.length) {
    const p = winners[0].player
    const win = type === 'tsumo' ? p.hand.find(t => t.id === p.drawnId) : g.callWindow.discard.tile
    result.reveal = {
      hand: p.hand.filter(t => t !== win).map(face),
      melds: p.melds.map(m => m.tiles.map(face)),
      win: face(win),
      dora: g.doraIndicators.slice(),
      ura: p.riichi ? (g.uraIndicators || []).slice() : []
    }
    result.tile = win.t
  }
  g.phase = 'end'
  beginConfirmation(g)
  g.result = result
  g.callWindow = null
  // 展示信息已在 result / previous 中，避免重复传输和牌图。
  const summary = Object.assign({}, result)
  delete summary.reveal
  delete summary.hands
  log(g, { type: 'result', result: summary })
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
    return { seat: p.seat, rank: i + 1, points, target, bonus, uma: uma[i], pool: i ? 0 : pool }
  })
}

function beginConfirmation(g) {
  g.nextDeadline=Date.now()+120000
  g.nextVersion=(g.version||0)+1
  g.nextReady=g.players.filter(p=>p.isBot).map(p=>p.seat)
}

function nextRound(g) {
  g.nextDeadline=0
  g.nextReady=[]
  g.nextVersion=0
  const r = g.result || {}
  const previous = {
    result: r, mode: g.mode, round: Object.assign({}, g.round),
    players: g.players.map(({ seat, nickname, score }) => ({ seat, nickname, score }))
  }
  const dealerContinues = r.type === 'ryuukyoku'
    ? r.abortive || (g.settings.tenpaiRepeat!==false && g.mode !== 2 && r.tenpai && r.tenpai[g.dealer])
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
  g.previous = previous
  dealRound(g)
  return true
}

function dealRound(g,random) {
  const n = seatCount(g.mode)
  const wall = M.buildWall(g.mode, g.settings.redFives,random)
  const players = g.players
  players.forEach((p, i) => {
    p.hand = []
    p.orderVersion = 0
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
    p.north=0
    p.forbidden=[]
    p.noWin = ''
    p.hosting=delegated(p)
    delete p.magic
    delete p.botAvoid
    p.buildDone = false
    p.drawnId = null
  })
  g.round.bakaze = Math.floor(g.round.kyoku / (g.mode===3?3:4))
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
    g.record=null
    g.phase = 'build'
    g.buildVersion=g.log.length ? (g.version||0)+1 : 0
    g.turn = g.dealer
    g.countdown = g.settings.buildTime || 180
    g.buildDeadline = Date.now() + g.countdown * 1000
    for (const p of players) if (p.isBot && !buildAutomatically(g, p)) return settle(g, 'ryuukyoku', [])
    log(g, { type: 'deal', mode: 2 })
    return
  }

  g.wall = wall
  if (g.settings.washizu) {
    prepareBag(wall)
    players.forEach(p => { p.hand = Array.from({length:13},()=>takeTile(g)) })
    // 随机留出 14 张，维持四麻流局张数和宝牌规则。杠后仍从公共池随机补摸。
    g.deadWall = Array.from({length:14},()=>takeTile(g))
  } else {
    players.forEach(p => { p.hand = wall.splice(0, 13) })
    g.deadWall = wall.splice(-14)
  }
  g.kanCount = 0
  if(g.settings.skill)g.rinshanUsed=0
  g.doraIndicators = [g.deadWall[4].t]
  g.uraIndicators = [g.deadWall[5].t]
  g.turn = g.dealer
  if(g.settings.skill){
    Skills.reset(g)
    if(Skills.custom(g) && Opening.market(g)){
      if(g.players.some(p=>Opening.waiting(g,p)))return
      Opening.exchange(g)
    }
  }
  firstDraw(g)
}

// 暗市完成后才开始记录手牌，不保存送牌、去向或交换顺序。
function firstDraw(g){
  const d=g.players[g.dealer]
  Replay.start(g)
  const first = takeTile(g)
  d.hand.push(first)
  d.drawnId = first.id
  Replay.event(g,'draw',d,first)
  g.phase = 'play'
  log(g, { type: 'deal', mode: g.mode })
}

function finishSetup(g){
  if(g.players.some(p=>Opening.waiting(g,p)))return
  if(g.phase==='draft')dealRound(g)
  else{
    Opening.exchange(g)
    firstDraw(g)
  }
}
function startMatch(g){
  if(Skills.custom(g) && Opening.draft(g))return
  dealRound(g)
}

// 扣点桌遇到公开改序事件就撤下旧快照，不重算、不追踪牌山。
function expireTide(g){
  if(g.settings.skill && g.settings.economy==='B'){
    for(const p of g.players)if(p.magic?.tide)delete p.magic.tide
  }
}

function useSkill(g,p,event){
  const effect=Skills.activate(g,p,event)
  if(!effect)return false
  if(event.id==='swallow' || event.id==='reforge')expireTide(g)
  log(g,effect)
  Replay.event(g,'skill',p)
  const row=g.record?.[g.record.length-1]
  if(row){
    row.name=effect.name
    if(effect.river!=null){
      row.river=effect.river
      const tile=p.discards[row.river]
      row.replacement=tile.t+(tile.red?34:0)
    }
  }
  if(event.id==='seal' || event.id==='cicada'){
    // 一次原子提交。真实荣和判定不写 noWin、振听、日志或响应窗口。
    const tile=p.hand.find(t=>t.id===event.ids[0])
    const swap=event.id==='cicada' && g.players.some(q=>q!==p && ronCheck(g,q,tile))
    const err=applyDiscard(g,p.seat,event.ids[Number(swap)],false,event.id==='seal')
    if(err)throw new Error(err)
  }
  return true
}

// 轮到下家摸牌（无人鸣牌时）
function advanceTurn(g) {
  const n = seatCount(g.mode)
  g.lastDiscard = null
  g.callWindow = null
  if (g.mode === 2) {
    // 十七步：双方各打 17 张后流局
    if (g.players.every(p => p.discards.length >= 17) || !g.players[(g.turn + 1) % n].queue.length) return settle(g, 'ryuukyoku', [])
    g.turn = (g.turn + 1) % n
    g.phase = 'play'
    return
  }
  if (!g.wall.length) return settle(g, 'ryuukyoku', [])
  g.turn = (g.turn + 1) % n
  const p = g.players[g.turn]
  if(p.magic){
    // 先令上次预测和借吃到期。燕返替代本次正常摸牌，牌山不动。
    delete p.magic.tide
    delete p.magic.wind
    p.magic.acted=false
    if(Skills.before(g,p)){
      g.phase='before'
      return
    }
  }
  normalDraw(g,p)
}
function normalDraw(g,p){
  const drawn = g.settings.skill ? Skills.draw(g,p) : takeTile(g)
  if(p.magic?.contractDraw)expireTide(g)
  if (!p.riichi) p.tempFuriten = false
  p.hand.push(drawn)
  p.drawnId = drawn.id
  Replay.event(g,'draw',p,drawn)
  g.phase = 'play'
}

function callRank(w,type,seat){
  // 正常吃优先于借吃。两家均为借吃时按放铳者之后的座次排序。
  if(type==='chi')return 1-(seat-w.discard.seat+3)%4/4
  return priority(type)
}
function answerCall(w,p,type,ids,avoid){
  const seat=p.seat
  if(!unanswered(w,seat))return '当前不能响应'
  const opts=w.eligible[seat]
  if(type==='pass'){
    w.passed.push(seat)
  }else if(type==='ron' && opts.ron){
    w.pendingRons.push(seat)
    return null
  }else{
    if(!['chi','pon','kan'].includes(type) || !opts[type])return '不能执行该操作'
    const old=w.pendingCall
    if(old && callRank(w,type,seat)<=callRank(w,old.type,old.seat))return '已有优先鸣牌，请选择荣和或跳过'
    const need=type==='kan'?3:2
    const t=w.discard.tile.t
    if(!Array.isArray(ids) || ids.length!==need)return '鸣牌张数不正确'
    const got=p.hand.filter(x=>ids.includes(x.id)).map(x=>x.t).sort()
    if(type==='chi'){
      if(got.length!==2 || !opts.chi.some(run=>run.filter(x=>x!==t).sort().join()===got.join()))return '吃牌组合不正确'
    }else if(got.length!==need || !got.every(x=>x===t))return '碰杠牌不正确'
    if(old)w.passed.push(old.seat)
    w.pendingCall={seat,type,data:{ids},...(avoid?{avoid}:{})}
  }
  if(opts.ron)p.tempFuriten=true
  return null
}

// 根据优先级处理鸣牌窗口
function resolveWindow(g) {
  const w = g.callWindow
  if (!w) return
  const decided = seat => w.passed.indexOf(seat) >= 0 || w.pendingRons.indexOf(seat) >= 0 || (w.pendingCall && w.pendingCall.seat === seat)
  // 先收集全部和牌意向，再比较鸣牌优先级，保留真人更高优先级的选择。
  for (const p of g.players) {
    if (!p.isBot || !w.eligible[p.seat] || decided(p.seat)) continue
    if (w.eligible[p.seat].ron) answerCall(w,p,'ron')
  }
  for (const p of g.players) {
    if (!p.isBot || !w.eligible[p.seat] || decided(p.seat)) continue
    const option=botStrategy(g,p).call(w.discard.tile,w.eligible[p.seat])
    if(!option || answerCall(w,p,option.type,option.data.ids,option.avoid))answerCall(w,p,'pass')
  }
  // 每张弃牌先经过同一段展示时间。即便无人可鸣、全是人机或有人秒过，也不能提前亮结果。
  if (w.showUntil && Date.now()<w.showUntil) return
  w.showUntil=0
  const undecided = Object.keys(w.eligible).map(Number).filter(s => !decided(s))
  const hasHigher = (minPri, exceptSeat) => undecided.some(s => s !== exceptSeat && Object.keys(w.eligible[s]).some(k => callRank(w,k,s) > minPri))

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
    const from=g.players[w.discard.seat]
    if (w.kanMove) {
      Replay.event(g,'robbed',from,tile)
      from.hand=from.hand.filter(t=>t.id!==tile.id)
      from.drawnId=null
      Skills.prune(g,from)
    } else if (tile.riichi && g.mode!==2) {
      // 宣言牌被荣和，立直未成立，不交本次供托。
      from.riichi=from.doubleRiichi=from.ippatsu=tile.riichi=false
      from.score+=1000
      g.round.riichiSticks--
    }
    log(g, { type: 'ron', seats: [winners[0].player.seat], tile: tile.t })
    settle(g, 'ron', winners, { fromSeat: w.discard.seat, tile: tile.t })
    return
  }

  if (w.pendingCall) {
    const pc = w.pendingCall
    if (hasHigher(callRank(w,pc.type,pc.seat), pc.seat)) return
    executeCall(g, pc)
    return
  }

  if (!undecided.length) finishUnclaimed(g, w)
}

function finishUnclaimed(g, w) {
  if (w.abortReason) return settle(g,'ryuukyoku',[],{reason:w.abortReason})
  if (w.kanMove) {
    g.callWindow=null
    g.phase='play'
    return applyKan(g,g.players[w.discard.seat],w.kanMove,true)
  }
  if (!w.chankan) return advanceTurn(g)
  g.callWindow = null
  drawRinshan(g, g.players.find(p => p.seat === w.discard.seat))
}

function canKan(g) {
  return g.mode !== 2 && g.wall.length > 0 && !!g.deadWall && g.kanCount < 4 && (!g.settings.skill || g.rinshanUsed < 4)
}

function concealedKans(g, p) {
  if (!canKan(g) || p.drawnId == null) return []
  const options = M.ankanOptions(p.hand)
  if(Skills.locked(p))return options.filter(t=>p.hand.some(x=>x.id===p.drawnId && x.t===t))
  if (!p.riichi) return options
  if (g.mode === 2) return null
  const drawn = p.hand.find(t => t.id === p.drawnId)
  const before = M.typesOf(p.hand.filter(t => t.id !== p.drawnId))
  return options.filter(t => drawn && drawn.t === t && M.canRiichiKan(before, p.melds.length, t))
}

function drawRinshan(g, p) {
  if (!canKan(g)) throw new Error('没有可用的岭上牌')
  const tile = g.settings.washizu ? takeTile(g) : g.settings.skill ? Skills.reserve(g) : g.deadWall[g.kanCount]
  if(!g.settings.skill && !g.settings.washizu)g.deadWall[g.kanCount]=g.wall.pop()
  if(p.magic)p.magic.contractDraw=false
  expireTide(g)
  g.kanCount++
  p.hand.push(tile)
  p.drawnId = tile.id
  if (!p.riichi) p.tempFuriten=false
  p.rinshan = true
  g.players.forEach(q => { q.ippatsu = false })
  g.doraIndicators.push(g.deadWall[4 + 2 * g.kanCount].t)
  g.uraIndicators.push(g.deadWall[5 + 2 * g.kanCount].t)
  Replay.event(g,'rinshan',p,tile)
  g.phase = 'play'
  g.turn = p.seat
}

// 暗杠、加杠与抢杠共用同一套校验和补牌流程。
function applyKan(g, me, event, confirmed=false) {
  const action = event.action
  if (g.phase !== 'play' || g.turn !== me.seat || !canKan(g) || me.drawnId == null) return '当前不能杠'
  const concealed=action==='ankan'
  const meldIndex=Number(event.meldIndex)
  const meld=me.melds[meldIndex]
  if(!concealed && Skills.locked(me))return '强锁中不能加杠'
  if (!concealed && me.riichi) return '立直后不能补杠'
  if (!concealed && meld?.type!=='pon') return '没有可补杠的刻子'
  const t=concealed ? Number(event.tileType) : meld.tiles[0].t
  if (concealed && !concealedKans(g,me).includes(t)) return '当前不能暗杠这张牌'
  const tiles=me.hand.filter(x=>x.t===t)
  if (tiles.length!==(concealed?4:1)) return '手牌不足'
  const tile=tiles.find(x=>x.id===me.drawnId) || tiles[0]
  if (!confirmed) {
    const eligible={}
    for (const p of g.players) {
      if (p===me) continue
      if (concealed && (p.melds.length || !M.isKokushi(M.countsOf(M.typesOf(p.hand).concat(t))))) continue
      if (ronCheck(g,p,tile,{chankan:true})) eligible[p.seat]={ron:true}
    }
    if (Object.keys(eligible).length) {
      const kanMove=concealed ? {action,tileType:t} : {action,meldIndex}
      g.callWindow={discard:{seat:me.seat,tile},eligible,passed:[],pendingRons:[],pendingCall:null,chankan:true,kanMove}
      g.phase='call'
      resolveWindow(g)
      return null
    }
  }
  me.hand=me.hand.filter(x=>x.t!==t)
  Skills.prune(g,me)
  if (concealed) me.melds.push({type:'ankan',tiles,from:me.seat})
  else { meld.tiles.push(tile); meld.type='kakan' }
  Replay.event(g,action,me,tile,concealed?tiles:meld.tiles)
  log(g,{type:'kan',seat:me.seat,kind:action,tileType:t})
  drawRinshan(g,me)
  return null
}

function forbidden(kind,t,types){
  if(kind==='kan')return []
  const result=[t]
  if(kind==='chi'){
    const other=t===Math.min(...types)?t+3:t===Math.max(...types)?t-3:null
    if(other!=null && Math.floor(t/9)===Math.floor(other/9))result.push(other)
  }
  return result
}

// 三麻好友规则：拔北从活牌尾补牌，不翻杠宝、不抢北，立直后仅可拔刚摸到的北。
function northTile(g,p){
  if(g.mode!==3 || !g.settings.nuki || g.phase!=='play' || g.turn!==p.seat || p.drawnId==null || !g.wall.length)return
  return p.hand.find(t=>t.t===30 && (!p.riichi || p.drawnId===t.id))
}
function takeNorth(g,p,tile){
  p.north=(p.north||0)+1
  p.hand.splice(p.hand.indexOf(tile),1)
  Replay.event(g,'north',p,tile)
  const draw=g.wall.pop()
  p.hand.push(draw)
  p.drawnId=draw.id
  Replay.event(g,'replacement',p,draw)
  p.rinshan=false
  if(!p.riichi)p.tempFuriten=false
  g.players.forEach(q=>{q.ippatsu=false})
  log(g,{type:'north',seat:p.seat})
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
  if (pc.type === 'chi') {
    if(p.magic?.wind===w.discard.seat){
      delete p.magic.wind
      p.magic.borrowed=true
    }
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
  Skills.prune(g,p)
  expireTide(g)
  if(g.settings.kuikae)p.forbidden=forbidden(pc.type,tile.t,M.typesOf(p.melds[p.melds.length-1].tiles))
  if (p.isBot && pc.type !== 'kan') p.botAvoid = pc.avoid
  // 牌河保留出牌记录，用标记避免在可见张数里重复计算被鸣走的牌。
  const source = g.players[w.discard.seat].discards.find(d => d.id === tile.id)
  if (source) source.called = true
  g.players.forEach(q => { q.ippatsu = false })
  p.drawnId = null
  g.lastDiscard = null
  Replay.event(g,pc.type,p,tile,p.melds[p.melds.length-1].tiles)
  log(g, { type: 'call', seat: p.seat, kind: pc.type, from: w.discard.seat, tile: tile.t })
  g.callWindow = null
  if (pc.type === 'kan') {
    drawRinshan(g, p)
  } else {
    g.phase = 'play'
    g.turn = p.seat
  }
}

function arrangedHand(p,ids){
  if(!Array.isArray(ids) || ids.length!==p.hand.length || new Set(ids).size!==ids.length)return null
  const hand=new Map(p.hand.map(t=>[t.id,t]))
  return ids.every(id=>hand.has(id)) ? ids.map(id=>hand.get(id)) : null
}

// 打牌裁决（玩家手动与超时托管共用）。成功返回 null，失败返回错误信息。
function applyDiscard(g, seat, tileId, wantRiichi, sealed=false) {
  const me = g.players.find(p => p.seat === seat)
  if (!me) return '玩家不存在'
  const isMyTurn = g.phase === 'play' && g.turn === seat
  if (!isMyTurn) return '还没轮到你打牌'

  const tsumogiri=tileId===me.drawnId
  if(Skills.locked(me)){
    if(wantRiichi)return '强锁中不能立直'
    if(!me.magic.escaping && !tsumogiri)return '强锁中只能摸切'
  }
  if(me.magic?.forced && wantRiichi)return '换牌后请正常切牌'
  let tile
  if (g.mode === 2) {
    if (me.discards.length >= 17) return '已打满 17 张'
    const qi = me.queue.findIndex(x => x.id === tileId)
    if (qi < 0) return '这张牌不在待打牌中'
    tile = me.queue.splice(qi, 1)[0]
  } else {
    const i = me.hand.findIndex(x => x.id === tileId)
    if (i < 0) return '这张牌不在手中'
    if (me.riichi && me.drawnId != null && me.drawnId !== tileId) return '立直后只能打出摸到的牌'
    if(me.forbidden?.includes(me.hand[i].t))return '禁止食替，请打出其他牌'
    tile = me.hand.splice(i, 1)[0]
    me.forbidden=[]
  }

  if (wantRiichi && g.mode !== 2) {
    if (g.wall.length<4) return '剩余不足四张，不能立直'
    if (me.melds.some(m => m.type !== 'ankan') || me.riichi || me.score < 1000) return '当前不能立直'
    if (!M.isTenpai(me.hand, me.melds,g.mode)) return '打出后未听牌，不能立直'
    me.riichi = true
    me.doubleRiichi = firstTurn(g, me)
    me.ippatsu = true
    me.score -= 1000
    g.round.riichiSticks += 1
    log(g, { type: 'riichi', seat: me.seat })
  }
  if (!wantRiichi) me.ippatsu = false
  delete me.botAvoid
  tile.riichi = !!wantRiichi
  me.drawnId = null
  me.discards.push(tile)
  me.rinshan = false
  if (!me.riichi) {
    me.ippatsu = false
    const waits = M.legalWaits(me.hand,me.melds,g.mode)
    if(me.magic)Skills.discarded(g,me,waits,tsumogiri)
    me.furiten = me.discards.some(d => waits.indexOf(d.t) >= 0)
  } else {
    const waits = M.legalWaits(me.hand,me.melds,g.mode)
    if(me.magic)Skills.prune(g,me)
    if (me.discards.some(d => waits.indexOf(d.t) >= 0)) me.furiten = true
  }
  g.players.forEach(p=>{p.noWin=''})
  g.recentSeat = me.seat
  g.lastDiscard = { seat: me.seat, tile }
  g.discardCount += 1
  Replay.event(g,wantRiichi?'riichi':'discard',me,tile)
  log(g, { type: 'discard', seat: me.seat, tile: tile.t, riichi: !!tile.riichi })

  g.phase = 'call'
  const abortReason=abortAfterDiscard(g)
  g.callWindow = { discard: g.lastDiscard, abortReason,
    showUntil:g.settings.uniformTurns && g.settings.thinkTime>0 ? Date.now()+900 : 0, eligible: callOptions(g, g.lastDiscard, abortReason || sealed), passed: [], pendingRons: [], pendingCall: null }
  resolveWindow(g)
  return null
}

// 超时默认摸切。吃碰后没有摸牌，固定选手牌末张。
function chooseAutoDiscard(g, p) {
  if (g.mode === 2) return p.queue.length ? p.queue[0].id : null
  if (p.drawnId != null && p.hand.some(t => t.id === p.drawnId)) return p.drawnId
  return p.hand.slice().reverse().find(t=>!p.forbidden?.includes(t.t))?.id ?? null
}

function botStrategy(g, p) {
  const visible = (g.mode===2 ? p.pool : p.hand).slice()
  const opponents = []
  const skills=g.settings.skill ? Skills.menu(g,p) : null
  if(skills && p.omit!=='blind')visible.push(...skills.marks)
  for (const q of g.players) {
    if (q!==p) {
      opponents.push({seat:q.seat,dealer:q.seat===g.dealer,score:q.score,open:q.melds.length,riichi:q.riichi, river:q.discards.map(x=>x.t)})
      if (g.settings.washizu) visible.push(...q.hand.filter(t=>!t.hidden))
      const shown=Skills.exposed(q)
      if(shown)visible.push(shown)
      if(q.magic?.wind!=null)opponents.at(-1).wind=q.magic.wind
    }
    if(q.north)visible.push(...Array(q.north).fill({t:30}))
    if (g.mode!==2 || q!==p) visible.push(...q.discards.filter(t=>!t.called))
    for (const m of q.melds) visible.push(...m.tiles)
  }
  visible.push(...g.doraIndicators.map(t=>({t})))
  const own=skills?{...p,magic:{...p.magic,seen:undefined,openId:undefined}}:p
  return require('./bot').strategy(own,{
    skills, economy:g.settings.economy, omit:p.omit, legacyBot:g.settings.legacyBot,
    mode:g.mode, bakaze:g.round.bakaze, jikaze:jikazeOf(g,p.seat), minHan:g.minHan,
    fantaan:g.settings.fantaan, indicators:g.doraIndicators, wallCount:g.wall.length,
    late:g.round.kyoku>=(g.mode===3?3:4)*(g.settings.rounds==='south'?2:1)-1,
    visible:visible.map(x=>x.t), opponents
  })
}

function hostTimeoutMs(g) {
  if(g.phase==='draft')return 60000
  if(g.phase==='market')return 18000
  if(g.phase==='before')return g.players[g.turn].isBot?350:Math.min(12000,Math.max(5000,g.settings.thinkTime*1000||5000))
  if (g.phase === 'play' && g.players[g.turn]?.isBot) return 500
  const sec = Number(g.settings.thinkTime)
  return [0, 3, 5, 10, 20, 30, 40, 60, 300].includes(sec) ? sec * 1000 : 5000
}

const delegated=p=>!!(p && (p.away || p.delegate))
function unanswered(w,seat){
  return w.eligible[seat] && !w.passed.includes(seat) && !w.pendingRons.includes(seat) && w.pendingCall?.seat!==seat
}
function responseMs(g){
  const sec=Number(g.settings.thinkTime)
  return [0,3,5,10,20,30,40,60,300].includes(sec)?sec*1000:20000
}
function responseDue(g,seat){
  const w=g.callWindow
  return w.startedAt==null ? g.autoDeadline : w.startedAt+responseMs(g,seat)
}
function armCalls(g,now){
  const w=g.callWindow
  if(w.startedAt==null)w.startedAt=now
  const waiting=g.players.filter(p=>unanswered(w,p.seat))
  g.autoDeadline=waiting.length?responseDue(g,waiting[0].seat):Math.max(now,w.showUntil||0)
}
function effectiveDue(g) {
  if((g.phase==='play' || g.phase==='before') && delegated(g.players[g.turn]))return Math.min(g.autoDeadline,(g.armedAt||0)+500)
  if(g.phase==='call' && g.callWindow.showUntil)return g.callWindow.showUntil
  if(g.phase==='call' && g.players.some(p=>delegated(p) && unanswered(g.callWindow,p.seat)))return 1
  return g.autoDeadline
}

function autoSig(g) {
  const w = g.callWindow
  return [
    g.phase, g.turn, g.discardCount, g.kanCount || 0, g.players[g.turn]?.north||0,
    g.lastDiscard && g.lastDiscard.tile ? g.lastDiscard.tile.id : '',
    w ? [
      w.discard.seat, w.discard.tile.id
    ].join('_') : '',
    g.result ? g.result.type + ':' + (g.result.winnerSeat || '') : ''
  ].join('|')
}

// 超时/掉线托管：在任意请求进入时惰性推进一个超时动作。返回是否发生变更。
function maybeAutoAct(g) {
  if (!g || g.status !== 'playing') return false
  if (g.phase === 'end' || g.phase === 'build') return false // 组牌超时由 advanceExpired 处理

  const sig = autoSig(g)
  const now = Date.now()
  if (g.autoSig !== sig || !g.autoDeadline) {
    g.autoSig = sig
    g.armedAt=now
    if(g.phase==='call')armCalls(g,now)
    else g.autoDeadline = now + hostTimeoutMs(g)
    return true // 首次设置截止时间也需要持久化
  }
  if(g.phase==='draft' || g.phase==='market'){
    if(!Opening.expire(g))return false
    finishSetup(g)
    return true
  }
  if (!g.autoDeadline || now < effectiveDue(g)) return false
  if(g.phase==='before'){
    const p=g.players[g.turn]
    const move=p.isBot && botStrategy(g,p).skill()
    if(!move || !useSkill(g,p,move))normalDraw(g,p)
    return true
  }

  // 截止：清空签名，动作后状态变化会重新计时
  if (g.phase === 'play') {
    g.autoSig=''
    g.autoDeadline=0
    const p = g.players.find(q => q.seat === g.turn)
    if (!p) return false
    p.hosting = !p.isBot
    const win = tsumoCheck(g, p)
    if (win) {
      log(g, { type: 'tsumo', seat: p.seat, han: win.han, auto: true })
      settle(g, 'tsumo', [{ player: p, score: win }], {})
      return true
    }
    const north=northTile(g,p)
    if(p.isBot && north && p.hand.filter(t=>t.t===30).length===1 &&
      !M.isTenpai(p.hand.filter(t=>t.id!==p.drawnId),p.melds,3)){
      takeNorth(g,p,north)
      return true
    }
    const bot = p.isBot ? botStrategy(g,p) : null
    if (bot && canKan(g) && p.drawnId!=null) {
      const move = bot.kan(concealedKans(g,p),p.riichi || Skills.locked(p) ? [] : M.kakanOptions(p.hand,p.melds))
      if (move && !applyKan(g,p,move)) return true
    }
    if(bot && g.settings.skill){
      const move=bot.skill()
      if(move && useSkill(g,p,move))return true
    }
    const {tileId,riichi=false} = bot ? bot.discard() : {tileId:chooseAutoDiscard(g,p)}
    if (tileId == null) {
      settle(g, 'ryuukyoku', [])
      return true
    }
    const err = applyDiscard(g, p.seat, tileId, riichi)
    if (err) return false
    if (!p.isBot) log(g, { type: 'host', seat: p.seat, action: 'discard' })
    return true
  }

  if (g.phase === 'call' && g.callWindow) {
    const w = g.callWindow
    w.showUntil=0
    Object.keys(w.eligible).map(Number).forEach(seat => {
      const opts = w.eligible[seat]
      const decided = w.passed.indexOf(seat) >= 0 ||
        w.pendingRons.indexOf(seat) >= 0 ||
        (w.pendingCall && w.pendingCall.seat === seat)
      if (decided) return
      const p = g.players.find(q => q.seat === seat)
      if (!delegated(p) && now<responseDue(g,seat)) return
      if (p) p.hosting = true
      // 稳守托管：能荣和则和，其余鸣牌（吃/碰/杠）一律跳过，避免冒进
      if (opts.ron) {
        w.pendingRons.push(seat)
      } else {
        w.passed.push(seat)
      }
    })
    resolveWindow(g)
    if(g.callWindow===w)armCalls(g,now)
    return true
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
    moveVersion: moveVersion(g),
    settings: { nuki:!!g.settings.nuki,chi3:g.settings.chi3!==false,kuikae:!!g.settings.kuikae,washizu: !!g.settings.washizu, fantaan: g.settings.fantaan, redFives: g.settings.redFives, rounds: g.settings.rounds, initialPoints: g.settings.initialPoints, thinkTime: g.settings.thinkTime,callTime:g.settings.thinkTime,ronTime:g.settings.thinkTime, buildTime:g.settings.buildTime },
    lastDiscard: g.lastDiscard ? { seat: g.lastDiscard.seat, tile: {t:g.lastDiscard.tile.t,red:!!g.lastDiscard.tile.red} } : null,
    meSeat: me ? me.seat : null,
    buildDeadline: g.buildDeadline || 0,
    autoDeadline: g.autoSig === autoSig(g) ? (g.phase==='call' && me && unanswered(g.callWindow,me.seat) ?
      responseDue(g,me.seat) : g.phase==='play'?effectiveDue(g):g.autoDeadline) || 0 : 0,
    syncDeadline:g.phase==='build'?g.buildDeadline:effectiveDue(g)||0,
    version: g.version || 0,
    updatedAt: g.updatedAt || 0,
    discardCount: g.discardCount,
    result: g.result,
    previous: g.previous || null,
    nextDeadline:g.nextDeadline || 0,
    nextReady:g.nextReady || [],
    recentSeat: g.discardCount ? g.recentSeat : null,
    log: g.log.filter(e=>!['pass','ronPending'].includes(e.type)).slice(-12),
    players: g.players.map(p => ({
      seat: p.seat,
      nickname: p.nickname,
      score: p.score,
      handCount: p.hand.length,
      melds: p.melds.map(m => ({ type: m.type, tiles: m.tiles.map(t => ({ t: t.t, red: !!t.red })), from: m.from })),
      discards: p.discards.map(d => ({ t: d.t, red: !!d.red, riichi: !!d.riichi, called: !!d.called,...(d.returned?{returned:true}:{}) })),
      riichi: p.riichi,
      buildDone: p.buildDone,
      isBot: !!p.isBot,
      ...(p.isBot ? { difficulty: p.difficulty || 'normal' } : {}),
      north:p.north||0,
      hosting: !!p.hosting || delegated(p),
      delegated: delegated(p),
      ...(p===me ? {furiten:!!(p.furiten || p.tempFuriten || p.magic?.suspended)} : {})
    }))
  }
  if(g.settings.skill){
    if(Skills.custom(g))view.settings.format=g.settings.format
    if(me && (g.phase==='draft'||g.phase==='market'))view.choice=Opening.view(g,me)
    view.settings.skill=true
    view.settings.economy=g.settings.economy
    view.settings.rescue=g.settings.rescue
    if(me?.magic)view.skills=Skills.menu(g,me)
    for(const p of g.players){
      const m=p.magic
      if(!m)continue
      const shown=Skills.exposed(p)
      if(shown)view.players[p.seat].shown=shown
      view.players[p.seat].magic={lock:m.lock,pact:m.pact,spent:m.spent,energy:m.energy,
        usedLock:!!p.lockUsed,contractDraw:m.contractDraw,
        ...(m.wind!=null?{wind:m.wind}:{}),...(p===me && m.incoming?{incoming:m.incoming}:{})}
    }
  }
  if (me) {
    if(g.phase==='end' && g.record && !g.aborted){
      view.recordNo=g.recordNo
      view.replay=Replay.view(g,me.seat)
    }
    const mine = view.players.find(p => p.seat === me.seat)
    mine.hand = me.hand.map(t => ({ id: t.id, t: t.t, red: !!t.red,
      ...(t.id===me.magic?.openId?{shown:true}:{}) }))
    if (g.settings.washizu) {
      for (const p of g.players) {
        if (p === me) {
          mine.hand.forEach((tile,i) => { tile.hidden = !!p.hand[i].hidden })
          continue
        }
        // 编号本身可推断牌值。暗牌只发空位，明牌也不发送实体编号。
        view.players[p.seat].visibleHand = p.hand.map(t => t.hidden ? null : {t:t.t,red:!!t.red})
      }
    } else {
      mine.hand.sort((a, b) => Number(a.id === me.drawnId) - Number(b.id === me.drawnId) || a.t - b.t || a.id - b.id)
    }
    mine.pool = me.pool.map(t => ({ id: t.id, t: t.t, red: !!t.red }))
    mine.queue = me.queue.map(t => ({ id: t.id, t: t.t, red: !!t.red }))
    mine.drawnId = me.drawnId == null ? null : me.drawnId
    mine.melds = me.melds.map(m => ({ type: m.type, tiles: m.tiles.map(t => ({ t: t.t, red: !!t.red })), from: m.from }))
    mine.jikaze = jikazeOf(g, me.seat)
    const myTurn = g.phase === 'play' && g.turn === me.seat
    if(myTurn && g.settings.economy==='B' && me.drawnId!=null && !me.rinshan &&
      (view.skills?.tide || view.skills?.items.some(x=>x.id==='tide' && !x.reason))){
      view.skills.tideGuide=botStrategy(g,me).tideGuide()
    }
    mine.canNorth=!!northTile(g,me)
    mine.forbidden=me.forbidden||[]
    mine.canAbortNine = canAbortNine(g,me)
    mine.canRiichi = !Skills.locked(me) && !me.magic?.forced && g.mode !== 2 && g.wall.length>=4 && myTurn && me.melds.every(m => m.type === 'ankan') && !me.riichi && me.score >= 1000 &&
      me.hand.some(tile => M.isTenpai(me.hand.filter(x => x.id !== tile.id), me.melds,g.mode))
    mine.temporaryFuriten=!!me.tempFuriten
    mine.furitenReason=furitenReason(me)
    mine.noWin=me.noWin || ''
    mine.tsumo = myTurn ? tsumoCheck(g, me, mine) : null
    if(mine.tsumo) mine.noWin=''
    mine.rinshan = me.rinshan
    mine.ankan = myTurn ? concealedKans(g, me) : []
    mine.kakan = !Skills.locked(me) && myTurn && canKan(g) && me.drawnId != null && !me.riichi ? M.kakanOptions(me.hand, me.melds).map(m => ({ meldIndex: me.melds.indexOf(m), tiles: m.tiles.map(t => t.t), from: m.from })) : []
    if (g.phase === 'call' && g.callWindow) {
      const w = g.callWindow
      const decided = w.passed.indexOf(me.seat) >= 0 || w.pendingRons.indexOf(me.seat) >= 0 || (w.pendingCall && w.pendingCall.seat === me.seat)
      mine.options = decided ? null : (w.eligible[me.seat] || null)
      mine.passed = w.passed.indexOf(me.seat) >= 0
      // 仅可操作的本人知道可以做什么。其他人始终看到下家等出牌的普通提示。
      view.turn=w.kanMove?w.discard.seat:(w.discard.seat+1)%g.players.length
      view.autoDeadline=responseDue(g,me.seat)
      view.callWaiting=mine.options?[me.seat]:[]
      if(w.showUntil && Date.now()<w.showUntil)view.syncDeadline=w.showUntil
      view.callDiscard = {seat:w.discard.seat,tile:{t:w.discard.tile.t,red:!!w.discard.tile.red}}
      view.chankan = !!w.chankan
    } else {
      mine.options = null
      mine.passed = false
    }
  }
  return view
}

async function findGame(roomId) {
  return (await games.where({ _id: 'g_' + roomId }).limit(1).get()).data[0] || null
}

function publishViews(g) { return measure('publish',()=>writeViews(g)) }
async function writeViews(g) {
  if (!gameViews) return
  try {
    await Promise.all(g.players.filter(p => !p.isBot).map(async p => {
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

async function saveGame(g, human = true, orderOnly = false, leavingResult = false) {
  // 动作落库时同时启动计时，避免下一次轮询仅为计时而改变版本。
  if (g.status === 'playing' && g.phase !== 'build' && g.autoSig !== autoSig(g)) maybeAutoAct(g)
  if(g.phase==='call' && g.callWindow) armCalls(g,Date.now())
  const hasVersion = Number.isInteger(g.version)
  const version = g.version || 0
  // 同一张弃牌的多位应答者共享窗口，版本范围不能跨到下一次鸣牌。
  if(g.phase==='call' && g.callWindow && g.callWindow.openVersion==null)
    g.callWindow.openVersion=version+1
  if(g.phase==='build' && g.buildVersion==null)g.buildVersion=version+1
  g.moveVersion = orderOnly ? moveVersion(g) : version + 1
  g.version = version + 1
  g.lastHumanAt = human ? Date.now() : (g.lastHumanAt || g.updatedAt || g.createdAt)
  g.updatedAt = Date.now()
  const data = clone(g)
  delete data._id
  // 常规操作用版本条件原子更新，旧局首次写入和跨集合终局仍用事务。
  if (hasVersion && g.status === 'playing' && g.phase!=='end' && !leavingResult) {
    for (const key of ['round', 'lastDiscard', 'callWindow', 'result', 'previous']) {
      if (data[key]) data[key] = db.command.set(data[key])
    }
    const result = await measure('write',()=>games.where({ _id: g._id, version, status: 'playing' }).update({ data }))
    if (!result.stats || result.stats.updated !== 1) throw new Error('牌局已更新，请刷新后重试')
    return publishViews(g)
  }
  await measure('write',()=>db.runTransaction(async tx => {
    const ref = tx.collection('games').doc(g._id)
    const current = (await ref.get()).data
    if (!current || current.status === 'end' || (current.version || 0) !== version) {
      throw new Error('牌局已更新，请刷新后重试')
    }
    // 结算和房间共用截止时间，房间查询、牌桌查询和定时任务都能触发回收。
    if (g.status==='end' || g.phase==='end' || leavingResult) {
      const room = tx.collection('rooms').doc(g.roomId)
      const snapshot = (await room.get()).data
      if (!snapshot || snapshot.status !== 'playing') throw new Error('房间已关闭')
      if (current.phase==='end' && current.nextDeadline && Date.now()>=current.nextDeadline)
        throw new Error('确认已超时')
      const patch={nextDeadline:g.nextDeadline||0,version:(snapshot.version||0)+1}
      if(g.status==='end') Object.assign(patch,{status:'ended',endedReason:'finished',updatedAt:g.updatedAt})
      await room.update({data:patch})
    }
    await ref.set({ data })
  }))
  await publishViews(g)
}

function buildAutomatically(g, p) {
  const search = require('./suggest').search(g, Object.assign({},p,{jikaze: jikazeOf(g,p.seat)}))
  const limit = !p.isBot ? 240 : p.difficulty==='easy' ? 6 : p.difficulty==='hard' ? 96 : 40
  search.advance(45,limit)
  const hand = search.results()[0]?.hand || M.pickTenpai(p.pool)
  if (!hand) return false
  p.hand = hand
  p.queue = p.pool.filter(t => !hand.includes(t))
  p.buildDone = true
  p.hosting = !p.isBot
  return true
}

function advanceExpired(g) {
  if (g.status !== 'playing') return false
  if (g.phase !== 'build') {
    if (g.phase === 'play') {
      const p = g.players[g.turn]
      if (!(g.mode === 2 ? p.queue : p.hand).length) {
        settle(g, 'ryuukyoku', [])
        return true
      }
    }
    return maybeAutoAct(g)
  }
  const expired=Date.now()>=g.buildDeadline
  let changed=false
  for (const p of g.players) {
    if (p.buildDone || (!expired && !delegated(p))) continue
    changed=true
    if (!buildAutomatically(g, p)) {
      settle(g, 'ryuukyoku', [])
      return true
    }
  }
  if(!g.players.every(p=>p.buildDone))return changed
  g.phase = 'play'
  g.turn = g.dealer
  g.players.forEach(p => { p.riichi = true })
  Replay.start(g)
  log(g, { type: 'buildDone', auto: true })
  return true
}

// 即使所有人离线，定时触发器也能推进超时回合并回收旧房间。
async function sweep() {
  const active = await rooms.where({ status: db.command.in(['waiting', 'playing']) }).limit(100).get()
  await Promise.all(active.data.map(async room => {
    try {
      const r = await expire(db, room)
      if (!r || r.status !== 'playing') return
      const g = await findGame(r._id)
      if (g && advanceExpired(g)) await saveGame(g, false)
    } catch (err) {
      console.warn('[clock]', room._id, err.message)
    }
  }))
  return ok({ checked: active.data.length })
}

const {measure,instrument}=require('./perf')
async function main(event, retries = 3) {
  const { OPENID } = cloud.getWXContext()
  const action = event.action
  if (!OPENID && event.Type === 'Timer' && event.TriggerName === 'friendRoomClock') return sweep()
  if (!OPENID) return fail('需要登录')

  try {
    if (action === 'init') {
      const roomId = String(event.roomId || '')
      if (!roomId) return fail('缺少房间参数')
      const [raw, exist] = await measure('read',()=>Promise.all([rooms.doc(roomId).get(),
        findGame(roomId).catch(async err => {
          await ensureCollection()
          return findGame(roomId)
        })]))
      const room = await expire(db, raw.data)
      if (!room || room.status !== 'playing') return fail('房间不存在或未开局')
      if (!room.players.some(p => p.openid === OPENID)) return fail('你不在该房间中')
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
      settings.washizu = mode === 4 && inputSettings.washizu === true
      settings.skill = mode===4 && !settings.washizu && inputSettings.skill===true
      if(settings.skill){
        settings.economy=settings.economy==='B'?'B':'A'
        if(!Skills.custom({settings}))delete settings.format
        settings.rescue=!settings.format && settings.rescue===true
        settings.original=settings.previous=settings.legacyBot=false
        settings.rounds='south'
        settings.initialPoints=settings.economy==='B'?40000:25000
        settings.returnPoints=settings.initialPoints+5000
      }
      const players = room.players.map((p, i) => ({...newPlayer(p,i,settings.initialPoints),away:(room.quitSeats||[]).includes(i)}))
      if (players.length !== seatCount(mode)) return fail('人数与模式不符')

      // 同一房间只建一份牌局：固定 _id，重复创建时返回已有牌局
      const g = {
        _id: 'g_' + roomId,
        version: 0,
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
        lastHumanAt: room.updatedAt || Date.now(),
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      g.firstDealer = g.dealer
      startMatch(g)
      if (hostTimeoutMs(g) > 0) maybeAutoAct(g)
      const data = clone(g)
      delete data._id
      try {
        await measure('write',()=>games.add({ data: Object.assign({ _id: g._id }, data) }))
        await publishViews(g)
      } catch (err) {
        // 已被其他玩家抢先创建：以已有牌局为准
        const exist2 = await findGame(roomId)
        if (exist2) return ok(publicView(exist2, OPENID))
        throw err
      }
      return ok(publicView(g, OPENID))
    }

    const g = await measure('read',()=>findGame(String(event.roomId || '')))
    if (!g) return fail('对局不存在')
    const me = g.players.find(p => p.openid === OPENID)
    if (!me) return fail('你不在该对局中')
    if (g.status==='playing' && g.phase==='end' && !g.nextDeadline) {
      // 升级时已停在旧版结算页的对局，从首次读取起计时。
      beginConfirmation(g)
      g.nextVersion=g.version||0
      await saveGame(g,false)
    }
    if (g.status === 'playing' && ((g.nextDeadline && Date.now()>=g.nextDeadline) ||
        Date.now() - (g.lastHumanAt || g.updatedAt) >= IDLE)) {
      const r = await expire(db, (await rooms.doc(g.roomId).get()).data)
      if (!r || r.status === 'ended') return ok(publicView(await findGame(g.roomId), OPENID))
    }
    // 理牌也要同步，但其他座位的理牌不会让原本有效的出牌和鸣牌失效。
    const sameResult=action==='next' && g.phase==='end' && Number.isInteger(event.expectedVersion) &&
      event.expectedVersion>=g.nextVersion && event.expectedVersion<=g.version
    const sharedBase=
      g.phase==='call' && (action==='call'||action==='pass') ? g.callWindow?.openVersion :
      g.phase==='build' && action==='build' ? g.buildVersion :
      (g.phase==='draft'||g.phase==='market') && action===g.phase ? g.setupVersion : null
    const sameWindow=Number.isInteger(sharedBase) && Number.isInteger(event.expectedVersion) &&
      event.expectedVersion>=sharedBase && event.expectedVersion<=g.version
    if (!sameWindow && !sameResult && action !== 'get' && event.expectedVersion != null &&
        (!Number.isInteger(event.expectedVersion) || event.expectedVersion < moveVersion(g) ||
         event.expectedVersion > (g.version || 0))) {
      return fail('牌局已更新，请刷新后重试')
    }

    // 服务端在受理动作前判定截止时间，晚到的点击不会作用到下一轮。
    const beforeWindow=g.phase==='call' ? g.callWindow : null
    const armed = g.autoSig === autoSig(g) && g.autoDeadline
    if ((action!=='delegate' || !me.delegate) && (action === 'get' || g.phase === 'build' || armed) && advanceExpired(g)) {
      // 统一展示时间到达时，如果仍在同一响应窗口，保留玩家正在点选的操作。
      try { await saveGame(g, false, !!beforeWindow && beforeWindow===g.callWindow) } catch (err) {
        if (err.message !== '牌局已更新，请刷新后重试') throw err
        if(sameWindow && retries>0)return main(event,retries-1)
        return ok(publicView(await findGame(g.roomId), OPENID))
      }
      // 其他座位先到期时，本人的有效应答仍须处理。
      if(sameWindow && (g.phase===action && Opening.waiting(g,me) ||
        (action==='build' && g.phase==='build' && !me.buildDone) ||
        (g.phase==='call' && g.callWindow.openVersion===sharedBase && unanswered(g.callWindow,me.seat))))
        return main(event,retries)
      return ok(publicView(g, OPENID))
    }
    if (action === 'get') {
      if(Number.isInteger(event.knownVersion) && g.version===event.knownVersion && g.status==='playing')
        return ok({roomId:g.roomId,version:g.version,unchanged:true})
      return ok(publicView(g, OPENID))
    }
    if (g.status === 'end') return fail('对局已结束')
    if(me.away)return fail('请先重新进入房间')
    if(action==='delegate'){
      if(typeof event.enabled!=='boolean' || g.phase==='end')return fail('当前不能切换托管')
      me.delegate=event.enabled
      me.hosting=event.enabled
      const phase=g.phase
      if(me.delegate && (g.phase==='build' && !me.buildDone || Opening.waiting(g,me)))advanceExpired(g)
      await saveGame(g,true,g.phase===phase)
      return ok(publicView(g,OPENID))
    }
    if(me.delegate && !['next','message'].includes(action))return fail('请先取消托管')
    if(action==='draft' || action==='market'){
      if(!sameWindow || !Opening.submit(g,me,event))return fail('已确认或选择无效')
      finishSetup(g)
      await saveGame(g)
      return ok(publicView(g,OPENID))
    }
    if(action==='draw'){
      if(g.phase!=='before' || g.turn!==me.seat || event.expectedVersion!==g.version)return fail('摸牌时机已过')
      normalDraw(g,me)
      await saveGame(g)
      return ok(publicView(g,OPENID))
    }
    if(action==='skill'){
      if(!Number.isInteger(event.expectedVersion) || event.expectedVersion!==g.version || !useSkill(g,me,event))return fail('当前不能发动技能')
      // 发动不重置出牌倒计时。
      await saveGame(g)
      return ok(publicView(g,OPENID))
    }
    if (action === 'reorder') {
      if (!g.settings.washizu || !['play','call'].includes(g.phase)) return fail('当前不能理牌')
      if (!Number.isInteger(event.expectedVersion) || event.expectedVersion < (me.orderVersion || 0))
        return fail('手牌已更新，请重试')
      const ids = event.ids
      const ordered=arrangedHand(me,ids)
      if(!ordered)return fail('手牌顺序无效')
      if (ids.every((id,i)=>id===me.hand[i].id)) return ok(publicView(g, OPENID))
      me.hand=ordered
      // 同一出牌间隔内只保留每家最后的排列，拖动次数不影响牌谱大小。
      Replay.order(g,me)
      me.orderVersion = g.version + 1
      await saveGame(g,true,true)
      return ok(publicView(g, OPENID))
    }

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
        Replay.start(g)
        log(g, { type: 'buildDone' })
      }
      await saveGame(g,event.assisted!==true)
      return ok(publicView(g, OPENID))
    }

    // ---------- 打牌 ----------
    if (action === 'discard') {
      const tileId = Number(event.tileId)
      const wantRiichi = !!event.riichi && g.mode !== 2
      // 拖动后立即出牌，两次请求可能乱序。把最终排列与出牌一次性落库。
      if(g.settings.washizu && event.handOrder!=null){
        const ordered=arrangedHand(me,event.handOrder)
        if(!ordered)return fail('手牌顺序无效')
        if(ordered.some((tile,i)=>tile!==me.hand[i])){
          me.hand=ordered
          Replay.order(g,me)
        }
      }
      const err = applyDiscard(g, me.seat, tileId, wantRiichi)
      if (err) return fail(err)
      me.hosting = false
      await saveGame(g,event.assisted!==true)
      return ok(publicView(g, OPENID))
    }

    if (action==='kyuushu') {
      if (!canAbortNine(g,me)) return fail('仅首巡未鸣牌且有九种以上幺九牌时可流局')
      settle(g,'ryuukyoku',[],{reason:'九种九牌'})
      await saveGame(g)
      return ok(publicView(g,OPENID))
    }

    if(action==='north'){
      const tile=northTile(g,me)
      if(!tile)return fail('当前不能拔北')
      takeNorth(g,me,tile)
      me.hosting=false
      await saveGame(g)
      return ok(publicView(g,OPENID))
    }

    // ---------- 自摸 ----------
    if (action === 'tsumo') {
      if (g.phase !== 'play' || g.turn !== me.seat) return fail('当前不能自摸')
      const sc = tsumoCheck(g, me)
      if (!sc) return fail('未达到和牌条件或番数不足')
      me.hosting = false
      log(g, { type: 'tsumo', seat: me.seat, han: sc.han })
      settle(g, 'tsumo', [{ player: me, score: sc }], {})
      await saveGame(g,event.assisted!==true)
      return ok(publicView(g, OPENID))
    }

    // ---------- 暗杠 / 补杠 ----------
    if (action === 'ankan' || action === 'kakan') {
      const error = applyKan(g, me, event)
      if (error) return fail(error)
      me.hosting = false
      await saveGame(g,event.assisted!==true)
      return ok(publicView(g, OPENID))
    }

    // ---------- 鸣牌 / 荣和 / 跳过 ----------
    if (action === 'call' || action === 'pass') {
      const w = g.callWindow
      if (g.phase !== 'call' || !w) return fail('当前没有可响应的牌')
      const type=action==='pass'?'pass':event.type
      if(action==='call' && type==='pass')return fail('不能执行该操作')
      const error=answerCall(w,me,type,event.ids)
      if(error)return fail(error)
      me.hosting=false
      resolveWindow(g)
      await saveGame(g,event.assisted!==true,g.callWindow===w)
      return ok(publicView(g, OPENID))
    }

    // ---------- 下一局 ----------
    if (action === 'next') {
      if (g.phase !== 'end') return fail('本局尚未结束')
      if (g.nextReady.includes(me.seat)) return ok(publicView(g,OPENID))
      g.nextReady.push(me.seat)
      const everyone=g.players.every(p=>p.isBot || g.nextReady.includes(p.seat))
      if (everyone) nextRound(g)
      await saveGame(g,true,false,everyone)
      return ok(publicView(g, OPENID))
    }

    return fail('未知操作：' + action)
  } catch (err) {
    if ((err.message==='确认已超时' || err.message==='牌局已更新，请刷新后重试') && retries>0 && (action==='next' || action==='get' || Number.isInteger(event.expectedVersion)))
      return main(event, retries - 1)
    if (err.message !== '牌局已更新，请刷新后重试') console.error('[game]', action, err)
    return fail(err.message || '服务异常，请稍后重试')
  }
}
exports.main=instrument(main)
// 供本地自博弈复用完整发牌、AI 和裁决逻辑。云端入口仅 main。
exports.simulation={newPlayer,startMatch,dealRound,nextRound,maybeAutoAct,botStrategy,applyKan,applyDiscard,advanceTurn,callOptions,tsumoCheck,ronCheck,publicView,useSkill,settle}
