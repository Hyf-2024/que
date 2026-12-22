// 雀魂对局助手 · 微信小游戏版（横屏牌桌）
// canvas 手绘 UI：真实牌面、拖动打牌、四方座位、河牌、副露来源、中央场风/局数/宝牌
const { state, getProfile, setProfile, callRoom, callGame, initCloud, ensureOpenid, watchGameView } = require('./utils/game-cloud')
const { OPTIONS, defaultsFor, MODE_LABEL, settingsLabels, minHanLabel, labelOf } = require('./utils/settings')
const { YAKU, hanText } = require('./utils/yaku')
const M = require('./utils/mahjong')
const Table = require('./utils/table')
const { prefs, cue, toggle, unlock } = require('./utils/feedback')
const { drawFace } = require('./utils/faces')
const { groups, scores } = require('./utils/examples')
const analyzer = require('./utils/analyzer')

const sys = wx.getSystemInfoSync()
const canvas = wx.createCanvas()
const ctx = canvas.getContext('2d')
const dpr = sys.pixelRatio || 1
canvas.width = Math.floor(sys.windowWidth * dpr)
canvas.height = Math.floor(sys.windowHeight * dpr)
ctx.scale(dpr, dpr)

const GW = sys.windowWidth
const GH = sys.windowHeight
const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : cb => setTimeout(cb, 16)

const C = {
  bg: '#0c1c2a',
  felt: '#12635c',
  feltDark: '#09383b',
  header: '#102733',
  card: '#163644',
  card2: '#205360',
  line: '#39616b',
  text: '#fff9eb',
  sub: '#aac6cc',
  accent: '#f2ce82',
  danger: '#ff957f',
  tile: '#f7f2e6',
  tileEdge: '#d6cdb4',
  red: '#d8322b',
  back: '#2f8c67'
}

let screen = 'home'
let scrollY = 0
let maxScroll = 0
let currentOffsetY = 0
let panelX = 0
let regions = []
let lastTouchY = 0
let inputState = null
let busy = false
let statusText = '正在连接云开发…'

let createMode = 4
let createSettings = defaultsFor(4)

let room = null
let roomError = ''
let pollTimer = null
let roomPollAlive = false
let roomFailCount = 0
let roomWatch = null
let overlay = null
let pendingDiscard = null
let deadlineTimer = null
let session = 0
let roomPending = ''
function goHome(reason) {
  clearLastRoom()
  busy = false
  roomPending = ''
  stopPolling()
  stopGamePolling()
  gameRoomId = ''
  gameState = room = overlay = pendingDiscard = null
  setScreen('home')
  if (reason) wx.showToast({ title: reason, icon: 'none' })
}
function acceptRoom(data) {
  if (!room || !data || data.roomId !== room.roomId || (data.version || 0) < (room.version || 0)) return
  room = data
  dirty=true
  if (data.status === 'ended') {
    if (data.endedReason !== 'finished') goHome(data.endedReason === 'idle' ? '10 分钟无人操作，房间已解散' : '房间已解散')
    else clearLastRoom()
    return
  }
  handleRoomVote(data, false)
  if (screen === 'room' && data.status === 'playing' && data.players.some(p => p.openid === state.openid)) enterGame()
}
function watchRoom(id) {
  if (roomWatch || !wx.cloud || !wx.cloud.database || state.localMode) return
  try {
    roomWatch = wx.cloud.database().collection('rooms').doc(id).watch({
      onChange: snap => {
        const r = snap.docs && snap.docs[0]
        if (r && r._id === id) acceptRoom(Object.assign({},r,{roomId:id}))
      },
      onError: () => { roomWatch = null }
    })
  } catch (_) { roomWatch = null }
}

let gameState = null
let gameRoomId = ''
let gamePollTimer = null
let gamePollAlive = false
let gameWatcher = null
let gamePushReady = false
let gameSyncTick = 0
let gameError = ''
let gameFailCount = 0
let votePromptKey = ''
let buildSelection = []
let selectedTileId = null // 手牌中点选要打的牌
let riichiMode = false
let drag = null
let lastLogText = ''
let lastCtxKey = ''
let latency = null
let effect = null
let flight = null
let turnStarted = 0
let alertKey = ''
let revealAt = 0
let focusType = null
let handOrder = []
let waitKey = '', waitInfo = null
let reviewPage = 0
let visible = true
function trackLatency(start) {
  const ms = Math.max(1,Date.now()-start)
  latency = latency == null ? ms : Math.round(latency*.6 + ms*.4)
}
function observeTable(before, g) {
  if (before && before.version === g.version && before.phase === g.phase) return
  const me = meOf(g)
  if (!me) return
  const myTurn = g.phase === 'play' && g.turn === g.meSeat
  if (!before || before.phase === 'end' && g.phase !== 'end') {
    handOrder = []
    effect = flight = null
    selectedTileId = null
    reviewPage = 0
  }
  if (before && before.version !== g.version && !(before.phase==='build' && g.phase==='build' && !me.buildDone)) cancelGesture()
  if (g.phase === 'end' && (!before || before.phase !== 'end')) {
    reviewPage=0
    revealAt = Date.now()
    handOrder = []
    cue(g.result && g.result.type === 'ryuukyoku' ? 'end' : 'win', true)
    return
  }
  const now = Date.now()
  const prev = before && meOf(before)
  const draw = myTurn && (!prev || before.turn !== g.turn || before.phase !== g.phase || prev.drawnId !== me.drawnId)
  if (draw) turnStarted = now
  const last = (g.log || []).slice().reverse().find(e=>['discard','call','kan','deal'].includes(e.type))
  const discarded = before && g.discardCount > before.discardCount
  if (last && before && (discarded || before.phase === 'call' && g.phase === 'play' || last.type === 'kan' && draw)) {
    const title = last.riichi ? '立直' : last.type === 'kan' ? '杠' :
      last.type === 'call' ? ({chi:'吃',pon:'碰',kan:'杠'})[last.kind] : ''
    if (title) {
      effect = { at: now, title, seat: last.seat }
      cue(last.riichi ? 'riichi' : 'call', draw)
      return
    }
  }
  if (draw || g.phase === 'call' && me.options && !(prev && prev.options)) cue('draw', true)
  else if (discarded && g.recentSeat !== me.seat) cue('drop')
}
function clockCue(g, me) {
  const deadline = g.phase==='build' ? g.buildDeadline : g.autoDeadline
  const active = g.phase==='play' && g.turn===me.seat || g.phase==='call' && me.options || g.phase==='build' && !me.buildDone
  const left = Math.ceil((deadline-Date.now())/1000)
  if (visible && active && left>0 && left<=3 && alertKey!==deadline+'-'+left) {
    alertKey=deadline+'-'+left
    cue('tick')
  }
}
let toast = { text: '', until: 0 }

const HONORS = ['东', '南', '西', '北', '白', '发', '中']
const SUITS = ['万', '筒', '条']
const WINDS = ['东', '南', '西', '北']
function tileName(i) {
  return i >= 27 ? HONORS[i - 27] : ((i % 9) + 1) + SUITS[Math.floor(i / 9)]
}

let selectedYaku = null
let pendingRoomNo = ''
try {
  const launch = wx.getLaunchOptionsSync && wx.getLaunchOptionsSync()
  if (launch && launch.query && launch.query.roomNo) pendingRoomNo = String(launch.query.roomNo)
} catch (err) {}

// 掉线/杀进程后自动回到原房间与牌局
const LAST_ROOM_KEY = 'quehun_last_room_v1'
function saveLastRoom(data) {
  if (!data || !data.roomId) return
  try {
    wx.setStorageSync(LAST_ROOM_KEY, {
      roomId: data.roomId,
      roomNo: data.roomNo || '',
      mode: data.mode,
      savedAt: Date.now()
    })
  } catch (err) {}
}
function readLastRoom() {
  try { return wx.getStorageSync(LAST_ROOM_KEY) || null } catch (err) { return null }
}
function clearLastRoom() {
  try { wx.removeStorageSync(LAST_ROOM_KEY) } catch (err) {}
}

// ---------- 基础绘制 ----------

function roundRect(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  ctx.lineTo(x + rr, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr)
  ctx.lineTo(x, y + rr)
  ctx.quadraticCurveTo(x, y, x + rr, y)
  ctx.closePath()
}

function drawText(text, x, y, size, color, align, weight) {
  ctx.font = (weight ? weight + ' ' : '') + size + 'px sans-serif'
  ctx.fillStyle = color || C.text
  ctx.textAlign = align || 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(text == null ? '' : text), x, y)
}

function pushRegion(x, y, w, h, onClick) {
  regions.push({ x: x + panelX, y: y - currentOffsetY, w, h, onClick })
}

function button(x, y, w, h, text, onClick, opts) {
  opts = opts || {}
  ctx.fillStyle = opts.bg || C.card
  roundRect(x, y, w, h, opts.radius == null ? 10 : opts.radius)
  ctx.fill()
  if (opts.border) {
    ctx.strokeStyle = opts.border
    ctx.lineWidth = opts.borderW || 1
    ctx.stroke()
  }
  drawText(text, x + w / 2, y + h / 2, opts.size || 16, opts.fg || C.text, 'center', opts.weight)
  if (onClick) pushRegion(x, y, w, h, onClick)
}

function header(title, backTo, w) {
  ctx.fillStyle = C.header
  ctx.fillRect(0, 0, w || GW, 56)
  drawText(title, (w || GW) / 2, 28, 18, C.text, 'center', 'bold')
  if (backTo) {
    button(12, 12, 62, 32, '返回', () => setScreen(backTo), {
      bg: 'transparent', border: C.line, size: 14, radius: 8
    })
  }
}

function beginScroll(top, bottom) {
  currentOffsetY = scrollY
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, top, GW, bottom - top)
  ctx.clip()
  ctx.translate(0, -scrollY)
}

// 自动缩小字号以适配最大宽度
function fitText(text, x, y, maxW, size, color, align, weight) {
  let s = size
  ctx.font = (weight ? weight + ' ' : '') + s + 'px sans-serif'
  while (s > 9 && ctx.measureText(String(text)).width > maxW) {
    s -= 1
    ctx.font = (weight ? weight + ' ' : '') + s + 'px sans-serif'
  }
  let clipped = String(text)
  while (clipped.length && ctx.measureText(clipped).width > maxW) clipped = clipped.slice(0, -1)
  drawText(clipped.length < String(text).length ? clipped.slice(0, -1) + '…' : text, x, y, s, color, align, weight)
}

function endScroll(contentHeight, top, bottom) {
  ctx.restore()
  currentOffsetY = 0
  maxScroll = Math.max(0, contentHeight - (bottom - top))
  if (scrollY > maxScroll) scrollY = maxScroll
}

function wrapText(text, x, y, maxW, lineH, maxLines) {
  ctx.font = '14px sans-serif'
  const chars = String(text || '').split('')
  const lines = []
  let line = ''
  for (let i = 0; i < chars.length; i++) {
    if (ctx.measureText(line + chars[i]).width > maxW && line) {
      lines.push(line)
      line = chars[i]
    } else {
      line += chars[i]
    }
  }
  if (line) lines.push(line)
  const shown = maxLines ? lines.slice(0, maxLines) : lines
  for (let i = 0; i < shown.length; i++) {
    drawText(shown[i], x, y + i * lineH, 14, C.sub)
  }
  return y + shown.length * lineH
}

// 牌面：x,y 为左上角；rot 旋转角度（0/90/180/-90，绕牌中心）
const porcelain = new Map()
function ivory(h) {
  h = Math.round(h)
  if (!porcelain.has(h)) {
    const shade=ctx.createLinearGradient(0,0,0,h)
    shade.addColorStop(0,'#fffef7')
    shade.addColorStop(.82,'#faf5e9')
    shade.addColorStop(1,'#ebe2cd')
    porcelain.set(h,shade)
  }
  return porcelain.get(h)
}
function drawTileFace(x, y, w, h, t, red, rot, opts) {
  opts = opts || {}
  ctx.save()
  ctx.translate(x + w / 2, y + h / 2)
  if (rot) ctx.rotate(rot * Math.PI / 180)
  ctx.translate(-w / 2, -h / 2)
  // 阴影与厚度
  ctx.fillStyle = 'rgba(0,0,0,0.35)'
  roundRect(1, 3, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.fillStyle = '#bd9858'
  roundRect(0, 3, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.fillStyle = C.tileEdge
  roundRect(0, 1, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.fillStyle = ivory(h)
  roundRect(0, 0, w, h - 2, Math.max(2, w * 0.12))
  ctx.fill()
  if (opts.highlight) {
    ctx.strokeStyle = C.accent
    ctx.lineWidth = 2
    roundRect(1, 1, w - 2, h - 4, Math.max(2, w * 0.12))
    ctx.stroke()
  }
  if (t == null) {
    ctx.restore()
    return
  }
  drawFace(ctx, t, red, w, h - 2)
  ctx.restore()
}

function drawTileBack(x, y, w, h, rot) {
  ctx.save()
  ctx.translate(x + w / 2, y + h / 2)
  if (rot) ctx.rotate(rot * Math.PI / 180)
  ctx.translate(-w / 2, -h / 2)
  ctx.fillStyle = 'rgba(0,0,0,0.35)'
  roundRect(1, 3, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.fillStyle = C.back
  roundRect(0, 0, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.strokeStyle = '#7fd3ad'
  ctx.lineWidth = 1
  roundRect(w * 0.14, h * 0.12, w * 0.72, h * 0.72, 3)
  ctx.stroke()
  ctx.fillStyle = '#7fd3ad'
  ctx.beginPath()
  ctx.moveTo(w / 2, h * 0.3)
  ctx.lineTo(w * 0.7, h / 2)
  ctx.lineTo(w / 2, h * 0.7)
  ctx.lineTo(w * 0.3, h / 2)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

// ---------- 通用状态 ----------

function setScreen(name) {
  if (screen === 'room' && name !== 'room') stopPolling()
  if (screen === 'gameplay' && name !== 'gameplay') stopPolling()
  if (screen === 'gameplay' && name !== 'gameplay') stopGamePolling()
  cancelGesture()
  screen = name
  scrollY = 0
  maxScroll = 0
  busy = false
  panelX = 0
}

function stopPolling() {
  if (roomWatch) { try { roomWatch.close() } catch (_) {} roomWatch = null }
  roomPollAlive = false
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

function stopGamePolling() {
  session++
  if (deadlineTimer) clearTimeout(deadlineTimer)
  overlay = pendingDiscard = null
  gamePollAlive = false
  gamePushReady = false
  if (gamePollTimer) {
    clearTimeout(gamePollTimer)
    gamePollTimer = null
  }
  if (gameWatcher) {
    try { gameWatcher.close() } catch (err) {}
    gameWatcher = null
  }
}

// 推送、轮询和操作响应统一按版本接收，终局不可回退。
function applyPushedView(data) {
  if (!data || data.roomId !== gameRoomId || screen !== 'gameplay') return
  if (data.result && data.result.type === 'aborted') return goHome(data.result.reason || '房间已解散')
  if (gameState && gameState.roomId === data.roomId) {
    if (gameState.status === 'end' && data.status !== 'end') return
    if ((data.version || 0) < (gameState.version || 0)) return
    if (data.version === gameState.version && data.updatedAt < gameState.updatedAt) return
  }
  if (gameState && (gameState.phase !== data.phase || gameState.turn !== data.turn)) {
    if (overlay !== 'menu' || data.status === 'end') overlay = null
    if (data.phase === 'build') buildSelection = []
  }
  if (data.status==='end' && gameState && gameState.status!=='end') overlay=null
  if (pendingDiscard && data.version !== pendingDiscard.version) pendingDiscard = null
  observeTable(gameState,data)
  gameState = data
  if (deadlineTimer) clearTimeout(deadlineTimer)
  const due = data.phase === 'build' ? data.buildDeadline : data.autoDeadline
  if (due && data.status === 'playing') {
    const id = gameRoomId
    deadlineTimer = setTimeout(() => {
      if (gameRoomId === id && gamePollAlive && !busy) refreshGame()
    }, Math.max(180, due - Date.now() + 35))
  }
  gameError = ''
  gameFailCount = 0
}

// 对局中快速兜底，失败时退避
function gamePollDelay() {
  if (gameFailCount) {
    return Math.min(5000, Math.round(1500 * Math.pow(1.6, Math.min(gameFailCount, 5))))
  }
  return gameState && gameState.status === 'end' ? 6000 : gamePushReady ? 1800 : 750
}

function showToast(text) {
  toast = { text, until: Date.now() + 2200 }
}

function refreshGame() {
  if (!gameRoomId) return Promise.resolve()
  const token = session
  const start = Date.now()
  return callGame({ action: gameState ? 'get' : 'init', roomId: gameRoomId }, true).then(data => {
    if (token === session) { trackLatency(start); applyPushedView(data) }
  }).catch(err => {
    if (token !== session) return
    gameFailCount++
    const msg = err && err.message ? String(err.message) : ''
    if (/房间不存在|房间已关闭/.test(msg)) return goHome('房间已关闭')
    // 已有牌面时不清空，仅累计失败，轮询退避，避免掉线瞬间白屏
    if (!gameState) gameError = msg || '牌局加载失败，请确认 game 云函数已部署'
  })
}

function gamePollLoop() {
  if (!gamePollAlive) return
  const token = session
  refreshGame().then(() => {
    if (!gamePollAlive || token !== session) return
    // 实时监听正常时放慢兜底读取，保持投票同步频率。
    gameSyncTick++
    if (gameSyncTick % 2 === 0 || gamePushReady) syncRoomVote()
    gamePollTimer = setTimeout(gamePollLoop, gamePollDelay())
  })
}

function startGamePolling() {
  session++
  gamePollAlive = true
  watchRoom(gameRoomId)
  gameSyncTick = 0
  if (gamePollTimer) clearTimeout(gamePollTimer)
  // 实时推送（权限未配置时 watcher 为 null，自动靠自适应轮询）
  if (!gameWatcher && state.openid) {
    const token = session
    gameWatcher = watchGameView(gameRoomId, state.openid, data => {
      if (token !== session) return
      gamePushReady = true
      applyPushedView(data)
    }, () => { if (token === session) gamePushReady = false })
  }
  gamePollLoop()
}

function enterGame() {
  if (!room || screen === 'gameplay') return
  gameRoomId = room.roomId
  gameState = null
  gameError = ''
  gameFailCount = 0
  buildSelection = []
  selectedTileId = null
  riichiMode = false
  drag = null
  lastLogText = ''
  latency = null
  alertKey = ''
  lastCtxKey = ''
  saveLastRoom(room)
  setScreen('gameplay')
  startGamePolling()
}

function gameAction(data, silent) {
  if (busy || !gameState || gameState.status === 'end') return Promise.resolve(null)
  const token = session
  const start = Date.now()
  if (data.action === 'discard') {
    const me = meOf(gameState)
    const tiles = gameState.mode === 2 ? me.queue : me.hand
    const tile = tiles.find(t=>t.id===data.tileId)
    if (!tile) return Promise.resolve(null)
    if (data.riichi && !M.isTenpai(tiles.filter(t=>t!==tile),me.melds)) {
      wx.showToast({ title:'打出后未听牌，请换一张',icon:'none' })
      return Promise.resolve(null)
    }
    const from = handRects.find(r=>r.id===data.tileId)
    if (from) flight = { at:start, from, tile, old:handRects.slice(), index:me.discards.length }
    pendingDiscard = { id: data.tileId, version: gameState.version }
    cue('drop')
  }
  busy = true
  dirty=true
  return callGame(Object.assign({ roomId: gameRoomId, expectedVersion: gameState && gameState.version }, data), silent).then(result => {
    if (token !== session) return null
    trackLatency(start)
    pendingDiscard = null
    applyPushedView(result)
    busy = false
    return result
  }).catch(() => {
    if (token !== session) return null
    dirty=true
    pendingDiscard = flight = null
    busy = false
    refreshGame()
    return null
  })
}

// ---------- 解散投票 ----------

function confirmModal(title, content, okText, cancelText) {
  return new Promise(resolve => {
    try {
      if (wx.showModal) {
        wx.showModal({
          title,
          content,
          confirmText: okText || '确定',
          cancelText: cancelText || '取消',
          confirmColor: '#c8a24a',
          success: r => resolve(!!r.confirm),
          fail: () => resolve(null)
        })
        return
      }
    } catch (err) {}
    if (typeof globalThis !== 'undefined' && typeof globalThis.confirm === 'function') {
      try { resolve(globalThis.confirm(title + '\n' + content)) } catch (e) { resolve(null) }
    } else {
      resolve(null)
    }
  })
}

function voteAgree(agree) {
  if (!room || !room.roomId) return
  callRoom({ action: 'voteDissolve', roomId: room.roomId, agree: !!agree }, true).then(data => {
    acceptRoom(data)
  }).catch(() => {})
}

function proposeDissolve() {
  if (!room || !room.roomId) return
  const id = room.roomId
  confirmModal('申请解散', '解散房间需要所有玩家同意。通过后，所有人将返回首页。是否发起投票？', '发起投票', '再想想').then(ok => {
    if (!ok || !room || room.roomId !== id) return
    callRoom({ action: 'proposeDissolve', roomId: id }).then(data => {
      votePromptKey = ''
      acceptRoom(data)
    }).catch(() => {})
  })
}

function voteKey(r) {
  const v = r && r.dissolveVote
  return r.roomId + ':' + (v && v.startedAt) + ':' + (v && v.status)
}

function handleRoomVote(r, force) {
  if (!r || r.status !== 'playing') return
  const v = r.dissolveVote
  if (!v || v.status !== 'open') return
  const openid = state.openid
  if (!openid) return
  if (v.votes && v.votes[openid] != null) return
  const key = voteKey(r)
  if (!force && votePromptKey === key) return
  votePromptKey = key
  confirmModal(
    '解散投票',
    (v.by === openid ? '你发起的解散申请正在等待其他玩家表决。' : '有玩家申请解散当前对局。') +
      '\n同意后本局立即结束；任一玩家反对即否决。',
    '同意解散',
    '反对'
  ).then(ok => {
    if (ok === null) return // 系统关闭，不代表反对；可通过投票条再次操作
    voteAgree(ok)
  })
}

// 牌局页轮询时低频同步房间投票
function syncRoomVote() {
  if (!gameRoomId) return
  callRoom({ action: 'get', roomId: gameRoomId }, true).then(data => {
    if (!data) return
    acceptRoom(data)
  }).catch(() => {})
}

// ---------- 首页 / 建房 / 房间（居中面板） ----------

function withPanel(width, draw) {
  const VW = Math.min(GW - 24, width)
  panelX = (GW - VW) / 2
  ctx.save()
  ctx.translate(panelX, 0)
  ctx.fillStyle = 'rgba(12,31,44,0.97)'
  roundRect(0, 0, VW, GH, 12)
  ctx.fill()
  ctx.save()
  roundRect(0, 0, VW, GH, 12)
  ctx.clip()
  draw(VW)
  ctx.restore()
  ctx.restore()
  panelX = 0
}

function askText(title, value, hint, onConfirm) {
  inputState = { title, value: value || '', onConfirm }
  try {
    wx.showKeyboard({ defaultValue: value || '', maxLength: 20, hint: hint || '', confirmType: 'done', fail: () => { inputState = null } })
  } catch (err) {
    inputState = null
    wx.showToast({ title: '当前环境不支持键盘输入', icon: 'none' })
  }
}

wx.onKeyboardInput(e => {
  if (inputState && typeof e.value === 'string') inputState.value = e.value
})
wx.onKeyboardConfirm(e => {
  if (!inputState) return
  const value = (e && typeof e.value === 'string') ? e.value : inputState.value
  const cb = inputState.onConfirm
  inputState = null
  if (wx.hideKeyboard) wx.hideKeyboard()
  if (cb) cb(value)
})
wx.onKeyboardComplete(() => {
  if (inputState) inputState = null
})

function ensureOpenidSafe() {
  return ensureOpenid().catch(() => '')
}

function enterRoom(roomId, roomNo, opts) {
  opts = opts || {}
  room = null
  roomError = ''
  votePromptKey = ''
  setScreen('room')
  busy = true
  Promise.all([ensureOpenidSafe(), callRoom({ action: 'get', roomId: roomId || undefined, roomNo: roomNo || undefined }, true)]).then(([,data]) => {
    if (screen !== 'room') return
    room = data
    busy = false
    if (data.status === 'ended') return goHome('房间已关闭')
    saveLastRoom(data)
    if (data.status === 'playing' && data.players.some(p=>p.openid===state.openid)) return enterGame()
    startPolling(data.roomId)
  }).catch(err => {
    roomError = (err && err.message) || '房间不存在或已结束'
    busy = false
    if (/不存在|已结束/.test(err && err.message || '')) clearLastRoom()
  })
}

function roomPollLoop(roomId) {
  if (!roomPollAlive) return
  callRoom({ action: 'get', roomId }, true).then(data => {
    if (!roomPollAlive || screen !== 'room' || !room || room.roomId !== roomId) return
    roomError = ''
    roomFailCount = 0
    acceptRoom(data)
  }).catch(() => {
    // 网络抖动：保留当前房间画面，退避重试
    roomFailCount++
  }).then(() => {
    if (roomPollAlive) {
      const delay = roomFailCount
        ? Math.min(8000, Math.round(3000 * Math.pow(1.5, Math.min(roomFailCount, 5))))
        : 650
      pollTimer = setTimeout(() => roomPollLoop(roomId), delay)
    }
  })
}

function startPolling(roomId) {
  stopPolling()
  if (!roomId) return
  roomPollAlive = true
  watchRoom(roomId)
  roomFailCount = 0
  pollTimer = setTimeout(() => roomPollLoop(roomId), 650)
}

function act(data, onDone) {
  if (busy) return
  busy = true
  roomPending = data.action
  callRoom(data).then(result => {
    roomPending = ''
    busy = false
    if (result && result.players) acceptRoom(result)
    else if (!onDone && room) callRoom({ action: 'get', roomId: room.roomId }, true).then(acceptRoom).catch(() => {})
    if (onDone) onDone()
  }).catch(() => {
    roomPending = ''
    busy = false
  })
}

function drawHome() {
  withPanel(760, W => {
    const left = Math.floor(W * 0.43)
    const x = left + 18
    const w = W - x - 24
    const rows = pendingRoomNo ? 4 : 3
    const h = Math.min(48, Math.floor((GH - 90) / rows) - 9)
    const top = Math.floor((GH - rows * (h + 9)) / 2)
    const cx = left / 2
    ctx.fillStyle = C.feltDark
    roundRect(12, 14, left - 20, GH - 28, 18)
    ctx.fill()
    ;[0, 4, 8].forEach((t, i) => drawTileFace(cx - 56 + i * 39, GH / 2 - 91, 34, 49, t, i === 1, 0))
    drawText('雀魂对局助手', cx, GH / 2 - 11, 24, C.accent, 'center', 'bold')
    drawText('十七步   /   三人   /   四人', cx, GH / 2 + 19, 13, C.sub, 'center')
    const profile = getProfile()
    button(28, GH / 2 + 50, left - 52, 36, '昵称 · ' + Array.from(profile.nickname || '点击设置').slice(0, 8).join(''), () => {
      askText('修改昵称', profile.nickname, '请输入昵称', value => {
        const name = String(value || '').trim()
        if (name) setProfile({ nickname: name.slice(0, 20), avatar: profile.avatar })
      })
    }, { size: 15 })
    button(x, top, w, h, '创建好友房', () => {
      if (!getProfile().nickname) {
        wx.showToast({ title: '请先填写昵称', icon: 'none' })
        return
      }
      createSettings = defaultsFor(createMode)
      setScreen('create')
    }, { bg: C.accent, fg: C.bg, size: 17, weight: 'bold' })
    button(x, top + h + 9, w, h, '输入房间号加入', () => {
      askText('输入 6 位房间号', '', '例如 385721', value => {
        const no = String(value || '').trim()
        if (!/^\d{6}$/.test(no)) {
          wx.showToast({ title: '请输入 6 位房间号', icon: 'none' })
          return
        }
        enterRoom('', no)
      })
    })
    if (pendingRoomNo) {
      button(x, top + 2 * (h + 9), w, h, '加入分享房间 ' + pendingRoomNo, () => enterRoom('', pendingRoomNo), { border: C.accent, bg: C.card, fg: C.accent })
    }
    button(x, top + (rows - 1) * (h + 9), w, h, '番型查询', () => setScreen('yaku'), { size: 14 })
    fitText(statusText, x + w / 2, GH - 24, w, 11, C.sub, 'center')
  })
}

function createRows() {
  const rows = [
    { field: 'rounds', label: '对局长度', opt: OPTIONS.rounds },
    { field: 'initialPoints', label: '起始点数', opt: OPTIONS.initialPoints }
  ]
  if (createMode === 2) {
    rows.push({ field: 'minHan', label: '番缚', opt: OPTIONS.minHan2 })
    rows.push({ field: 'thinkTime', label: '出牌限时', opt: OPTIONS.thinkTime })
    rows.push({ field: 'buildTime', label: '组牌时间', opt: OPTIONS.buildTime })
    rows.push({ field: 'redFives', label: '红宝牌', toggle: true })
  } else {
    rows.push({ label: '返点', value: '30000 点', fixed: true })
    rows.push({ field: 'uma', label: '顺位马点', opt: OPTIONS.uma })
    rows.push({ field: 'thinkTime', label: '思考时间', opt: OPTIONS.thinkTime })
    rows.push({ field: 'minHan', label: '番缚', opt: OPTIONS.minHan })
    rows.push({ field: 'fantaan', label: '食断', toggle: true })
    rows.push({ field: 'redFives', label: '红宝牌', toggle: true })
  }
  return rows
}

function cycleRow(row, dir) {
  if (row.toggle) {
    createSettings[row.field] = !createSettings[row.field]
    return
  }
  if (!row.opt) return
  const values = row.opt.values
  const idx = values.indexOf(createSettings[row.field])
  const next = ((idx < 0 ? 0 : idx) + dir + values.length) % values.length
  createSettings[row.field] = values[next]
}

function rowValue(row) {
  if (row.toggle) return createSettings[row.field] ? '开' : '关'
  if (row.fixed) return row.value
  if (row.opt === OPTIONS.minHan2) return minHanLabel(createSettings[row.field], 2)
  if (row.opt === OPTIONS.minHan) return minHanLabel(createSettings[row.field], createMode)
  if (row.opt) return labelOf(row.field === 'minHan' ? 'minHan' : row.field, createSettings[row.field])
  return String(createSettings[row.field])
}

function drawCreate() {
  withPanel(680, W => {
    header('创建房间', 'home', W)
    const modes = [
      { value: 2, label: '2 人 · 十七步' },
      { value: 3, label: '3 人' },
      { value: 4, label: '4 人' }
    ]
    const bw = (W - 48 - 16) / 3
    modes.forEach((m, i) => {
      button(24 + i * (bw + 8), 68, bw, 38, m.label, () => {
        createMode = m.value
        createSettings = defaultsFor(m.value)
        scrollY = 0
      }, { bg: createMode === m.value ? C.accent : C.card, fg: createMode === m.value ? C.bg : C.text, size: 14 })
    })
    const hints = { 2: '34 张起手 · 组 13 张 · 番缚可调', 3: '108 张 · 无二至八万', 4: '136 张 · 标准规则' }
    drawText(hints[createMode], W / 2, 120, 12, C.sub, 'center')
    const top = GH < 365 ? 130 : 138
    const rows = createRows()
    const rowH = Math.min(38,Math.floor((GH-208)/4))
    const gapY = GH < 365 ? 3 : 6
    const perCol = 4
    const cols = rows.length > perCol ? 2 : 1
    const colW = cols === 2 ? (W - 48 - 16) / 2 : W - 48
    rows.forEach((row, i) => {
      const col = Math.floor(i / perCol)
      const r = i % perCol
      const x = 24 + col * (colW + 16)
      const y = top + r * (rowH + gapY)
      ctx.fillStyle = C.card
      roundRect(x, y, colW, rowH, 8)
      ctx.fill()
      drawText(row.label, x + 14, y + rowH / 2, 14, C.text)
      const rx = x + colW
      if (row.fixed) {
        drawText(rowValue(row), rx - 14, y + rowH / 2, 13, C.sub, 'right')
      } else if (row.toggle) {
        button(rx - 78, y + 6, 64, rowH - 12, rowValue(row), () => cycleRow(row, 1), { bg: rowValue(row) === '开' ? C.card2 : 'transparent', border: C.line, size: 13, radius: 6 })
      } else {
        button(rx - 150, y + 6, 28, rowH - 12, '‹', () => cycleRow(row, -1), { bg: C.card2, size: 17, radius: 6 })
        fitText(rowValue(row), rx - 93, y + rowH / 2, 62, 13, C.accent, 'center')
        button(rx - 56, y + 6, 28, rowH - 12, '›', () => cycleRow(row, 1), { bg: C.card2, size: 17, radius: 6 })
      }
    })
    button(24, GH - 56, W - 48, 44, '创建并进入房间', () => {
      if (busy) return
      busy = true
      callRoom({ action: 'create', mode: createMode, settings: createSettings, profile: getProfile() }).then(data => {
        busy = false
        enterRoom(data.roomId)
      }).catch(() => { busy = false })
    }, { bg: C.card2, size: 17, weight: 'bold' })
  })
}

function drawRoom() {
  withPanel(640, W => {
    header('房间', 'home', W)
    if (busy && !room) {
      drawText('正在加载房间…', W / 2, GH / 2, 16, C.sub, 'center')
      return
    }
    if (roomError) {
      drawText(roomError, W / 2, GH / 2 - 20, 16, C.danger, 'center')
      button(W / 2 - 100, GH / 2 + 20, 200, 44, '返回首页', () => setScreen('home'))
      return
    }
    if (!room) return

    if (room.status === 'ended') {
      const dissolved = room.endedReason === 'dissolved' || (room.dissolveVote && room.dissolveVote.status === 'approved')
      drawText(dissolved ? '对局已解散' : '对局已结束', W / 2, GH / 2 - 18, 18, C.accent, 'center', 'bold')
      drawText(dissolved ? '全员同意解散本局' : '房间已关闭', W / 2, GH / 2 + 8, 13, C.sub, 'center')
      button(W / 2 - 100, GH / 2 + 28, 200, 42, '返回首页', () => { clearLastRoom(); setScreen('home') }, { bg: C.accent, fg: C.bg, weight: 'bold' })
      return
    }

    const openid = state.openid
    const me = (room.players || []).find(p => p.openid === openid)
    const isOwner = room.ownerOpenid === openid
    const isReady = !!(me && me.ready)
    const players = room.players || []

    const left = 24
    const right = W - 24
    const cardY = 68
    const cardH = 86

    // 左：房间号
    ctx.fillStyle = C.card
    roundRect(left, cardY, 150, cardH, 10)
    ctx.fill()
    drawText('房间号', left + 75, cardY + 16, 11, C.sub, 'center')
    drawText(room.roomNo, left + 75, cardY + 44, 28, C.accent, 'center', 'bold')
    drawText(MODE_LABEL[room.mode] || room.mode + ' 人模式', left + 75, cardY + 71, 11, C.sub, 'center')

    // 右：规则摘要
    const rx = left + 162
    const rw = right - rx
    ctx.fillStyle = C.card
    roundRect(rx, cardY, rw, cardH, 10)
    ctx.fill()
    drawText('对局规则', rx + 14, cardY + 16, 11, C.sub, 'left')
    const labels = settingsLabels(room.settings, room.mode)
    wrapText(labels.map(l => (l.label === '食断' || l.label === '红宝牌' ? l.label + ' ' : '') + l.value).join('  ·  '), rx + 14, cardY + 38, rw - 28, 20, 3)

    // 座位：一行排开
    const seatsTop = 168
    const seatH = 60
    const seatW = (W - 48 - (room.mode - 1) * 8) / room.mode
    for (let i = 0; i < room.mode; i++) {
      const p = players.find(x => x.seat === i)
      const x = left + i * (seatW + 8)
      ctx.fillStyle = p ? C.card2 : C.card
      roundRect(x, seatsTop, seatW, seatH, 10)
      ctx.fill()
      if (p) {
        const tag = p.openid === room.ownerOpenid ? '房主' : ''
        const name = (p.openid === openid ? '你 · ' : '') + (p.nickname || '雀士')
        fitText(name, x + seatW / 2, seatsTop + 20, seatW - 10, 14, C.text, 'center', 'bold')
        let st = p.openid === room.ownerOpenid ? '房主' : (p.ready ? '已准备' : '未准备')
        if (p.openid === room.ownerOpenid && p.ready) st = '房主 · 已准备'
        drawText(st, x + seatW / 2, seatsTop + 42, 11, p.ready || p.openid === room.ownerOpenid ? C.accent : C.sub, 'center')
      } else {
        drawText('空位 ' + (i + 1), x + seatW / 2, seatsTop + 24, 13, C.sub, 'center')
        drawText('等待加入', x + seatW / 2, seatsTop + 43, 11, C.sub, 'center')
      }
    }

    const by = Math.min(246,GH-83)
    const bh = 44
    const invite = () => {
      wx.shareAppMessage({ title: '雀魂房间 ' + room.roomNo + '，快来加入', query: 'roomNo=' + room.roomNo })
    }
    if (room.status === 'playing') {
      const vote = room.dissolveVote
      const voting = vote && vote.status === 'open'
      const myVote = vote && vote.votes ? vote.votes[openid] : undefined
      drawText(voting
        ? '解散投票中：同意 ' + (vote.yes || 0) + ' · 反对 ' + (vote.no || 0) + ' · 待表决 ' + (vote.pending || 0)
        : '对局进行中 · ' + players.length + '/' + room.mode + ' 人', left, by + 62, 12, voting ? C.accent : C.sub, 'left')

      const gap = 8
      const dissolveW = voting ? 110 : 132
      const inviteW = 110
      const enterW = W - 48 - dissolveW - inviteW - gap * 2
      let bx = left
      button(bx, by, enterW, bh, '进入对局', () => enterGame(), { bg: C.accent, fg: C.bg, weight: 'bold', size: 17 })
      bx += enterW + gap
      button(bx, by, inviteW, bh, '邀请好友', invite, { border: C.accent, fg: C.accent, size: 14 })
      bx += inviteW + gap
      if (voting) {
        if (myVote == null) {
          button(bx, by, dissolveW / 2 - 3, bh, '同意', () => voteAgree(true), { bg: C.accent, fg: C.bg, size: 14 })
          button(bx + dissolveW / 2 + 3, by, dissolveW / 2 - 3, bh, '反对', () => voteAgree(false), { border: C.danger, fg: C.danger, size: 14 })
        } else {
          button(bx, by, dissolveW, bh, myVote ? '已同意' : '已反对', () => {}, { border: C.line, fg: C.sub, size: 14 })
        }
      } else {
        button(bx, by, dissolveW, bh, '申请解散', proposeDissolve, { border: C.danger, fg: C.danger, size: 14 })
      }
      if (voting && myVote == null) {
        drawText('全员同意后本局结束；任一反对即否决', W / 2, by + 82, 11, C.sub, 'center')
      }
      return
    }
    if (!me) {
      button(left, by, W - 48 - 180, bh, '加入房间', () => act({ action: 'join', roomId: room.roomId, profile: getProfile() }), { bg: C.accent, fg: C.bg, weight: 'bold', size: 16 })
      button(right - 170, by, 170, bh, '返回首页', () => setScreen('home'), { bg: 'transparent', border: C.line, fg: C.sub, size: 14 })
      drawText('房间号 ' + room.roomNo + ' · 分享给好友即可一起加入', W / 2, by + 64, 12, C.sub, 'center')
      return
    }
    const items = [{ text: roomPending === 'ready' ? '同步中…' : isReady ? '取消准备' : '准备', bg: isReady ? C.card : C.card2, onClick: () => act({ action: 'ready', roomId: room.roomId, ready: !isReady }) }]
    if (isOwner) items.push({ text: roomPending === 'start' ? '开局中…' : '开始对局', bg: C.accent, fg: C.bg, onClick: () => act({ action: 'start', roomId: room.roomId }) })
    items.push({ text: '邀请好友', bg: 'transparent', border: C.accent, fg: C.accent, onClick: invite })
    items.push({ text: '离开房间', bg: 'transparent', border: C.line, fg: C.sub, onClick: () => act({ action: 'leave', roomId: room.roomId }, () => { clearLastRoom(); setScreen('home') }) })
    const iw = (W - 48 - (items.length - 1) * 8) / items.length
    items.forEach((it, i) => {
      button(left + i * (iw + 8), by, iw, bh, it.text, it.onClick, { bg: it.bg, fg: it.fg || C.text, border: it.border, size: it.text.length > 2 ? 14 : 16, weight: it.bg === C.accent ? 'bold' : null })
    })
    const allReady = players.length === room.mode && players.every(p => p.openid === room.ownerOpenid || p.ready)
    const tip = players.length < room.mode
      ? '还差 ' + (room.mode - players.length) + ' 人，邀请好友加入'
      : (allReady ? '全员已准备' + (isOwner ? '，点击「开始对局」' : '，等待房主开始') : '等待其他玩家准备…')
    drawText(tip, W / 2, by + 64, 12, allReady ? C.accent : C.sub, 'center')
  })
}

function example(id, x, y, width, maxW) {
  const parts = groups(id)
  if (!parts.length) {
    drawText(scores[id] || '点数等级', x, y+16, 14, C.accent)
    return
  }
  const count = parts.reduce((n,a)=>n+a.length,0)
  const w = Math.min(maxW, Math.floor((width - 5*parts.length)/count)-1)
  for(const group of parts) {
    for(const t of group) {
      drawTileFace(x,y,w,Math.round(w*1.4),t,false,0)
      x+=w+1
    }
    x+=5
  }
}

let guideKey='', suggestions=[]
function drawOverlay(g) {
  regions=[]; handRects=[]
  ctx.fillStyle='rgba(3,14,23,.92)'
  ctx.fillRect(0,0,GW,GH)
  const close=()=>{overlay=null;reviewPage=0}
  button(GW-82,10,70,34,'关闭',close,{size:14})
  const deadline=g.phase==='build'?g.buildDeadline:g.autoDeadline
  if(deadline) drawText('计时继续 · '+Math.max(0,Math.ceil((deadline-Date.now())/1000))+' s',GW-98,27,13,C.accent,'right')
  if (overlay==='review' && g.previous) return drawResult(Object.assign({meSeat:g.meSeat},g.previous),layout(),true)
  if (overlay==='plans') return drawPlans(g)
  if(overlay==='menu') {
    drawText('房间 '+(room.roomNo||''),22,27,18,C.text)
    const w=Math.min(320,GW-60), x=(GW-w)/2
    const vote=room.dissolveVote
    const open=vote && vote.status==='open'
    const voted=open && vote.votes && vote.votes[state.openid]!=null
    button(x,GH/2-90,w,44,open?(voted?'已表决 · 等待其他人':'参与解散投票'):'发起解散投票',voted?null:()=>{
      close()
      if(open) handleRoomVote(room,true)
      else proposeDissolve()
    },{bg:C.accent,fg:C.bg})
    button(x,GH/2-32,w,44,'退出本局',()=>{
      close()
      const id=gameRoomId
      confirmModal('退出本局','退出后回到首页，你的座位将按倒计时自动操作。其他人可继续对局，输入房间号可重新加入。','退出','取消').then(ok=>{
        if(ok && gameRoomId===id) goHome('已退出，座位超时自动操作')
      })
    },{fg:C.danger})
    button(x,GH/2+26,w,44,'回到牌桌',close)
    const options=[['sound','音效'],['buzz','振动'],['sort','理牌'],['theme',themes[prefs.theme][0]]]
    const cw=Math.min(103,(GW-28)/5-5)
    options.forEach(([key,label],i)=>button(GW/2+(i-2.5)*(cw+5),GH/2+82,cw,30,
      label+(key==='theme'?'桌布':prefs[key]?' 开':' 关'),()=>toggle(key),{size:12,fg:C.accent}))
    button(GW/2+1.5*(cw+5),GH/2+82,cw,30,'上局结算',g.previous ? ()=>{overlay='review';reviewPage=0} : null,
      {size:12,fg:g.previous?C.text:C.sub})
    drawText(prefs.sort?'连续 10 分钟无人操作将自动解散':'手动理牌 · 左右拖动换位，向上拖动出牌',GW/2,GH/2+132,12,C.sub,'center')
    drawText(wx.previewOnly===true?'离线预览':gameFailCount?'正在重连':latency==null?'连接中':'请求 '+latency+' ms',
      22,49,11,gameFailCount || latency>650 ? C.danger : C.sub)
    return
  }
  if(overlay==='river'){
    drawText('已出牌 · 按出牌顺序',20,26,16,C.text)
    const cols=Math.max(14,...g.players.map(p=>p.discards.length))
    const w=Math.min(Math.floor((GW-112)/cols)-3,Math.floor((GH-72)/g.players.length/1.5))
    g.players.forEach((p,i)=>{
      const y=56+i*(GH-60)/g.players.length
      fitText(p.nickname,12,y+w*.7,76,14,C.text,'left')
      p.discards.forEach((t,j)=>drawTileFace(94+j*(w+3),y,w,w*1.4,t.t,t.red,0,{highlight:t.riichi}))
    })
    return
  }
  const me=meOf(g)
  const hand=g.phase==='build'&&!me.buildDone?me.pool.filter(t=>buildSelection.includes(t.id)):me.hand
  const key=JSON.stringify([hand,me.melds,me.riichi,g.round.bakaze,me.jikaze,g.mode,g.settings.fantaan,g.minHan])
  if(key!==guideKey){
    const code=t=>analyzer.idxSuit(t.t)+analyzer.idxNum(t.t)
    const input={hand:hand.map(code),melds:me.melds.map(m=>({
      kind:m.type==='chi'?'run':m.type==='pon'?'set':'kan',concealed:m.type==='ankan',tiles:m.tiles.map(code)
    })),bakaze:'z'+(g.round.bakaze+1),jikaze:'z'+(me.jikaze+1),riichi:me.riichi,
    seventeen:g.mode===2,fantaan:g.settings.fantaan,minHan:g.minHan}
    suggestions=analyzer.analyze(input).results.filter(y=>y.type!=='score' && y.status!=='impossible' &&
      y.id!=='doubleRiichi' && !(g.mode===2 && ['sangantsu','suukantsu'].includes(y.id)))
      .sort((a,b)=>a.missing-b.missing||b.han-a.han)
    guideKey=key
  }
  drawText('可做番型 · 估算',18,25,17,C.accent,'left','bold')
  drawText('仅按本人手牌和副露推测，实际和牌以结算为准',18,54,12,C.sub)
  if(!hand.length) return drawText('请先选牌',GW/2,GH/2,16,C.text,'center')
  if(!suggestions.length) return drawText('暂无接近的番型',GW/2,GH/2,16,C.sub,'center')
  const n=Math.min(5,Math.floor((GH-74)/59))
  suggestions.slice(0,n).forEach((y,i)=>{
    const top=72+i*59
    ctx.fillStyle=C.card
    roundRect(14,top,GW-28,54,8);ctx.fill()
    drawText(y.name+'  '+(y.han>=13?'役满':y.han+' 番'),26,top+16,14,C.accent,'left','bold')
    fitText(y.need||y.cond,26,top+37,GW*.47-36,12,C.text,'left')
    example(y.id,GW*.48,top+6,GW*.52-20,28)
  })
}

function drawYakuList() {
  withPanel(520, W => {
    header('番型查询', 'home', W)
    const top = 68
    const bottom = GH - 12
    const rowH = 84
    beginScroll(top, bottom)
    YAKU.forEach((yaku, i) => {
      const y = top + i * (rowH + 6)
      if (y-scrollY < top-rowH || y-scrollY > bottom) return
      ctx.fillStyle = i % 2 ? C.card : C.card2
      roundRect(16, y, W - 32, rowH, 8)
      ctx.fill()
      drawText(yaku.name, 30, y + 16, 14, C.text)
      fitText(yaku.cond || '', 30, y + 34, W - 140, 11, C.sub, 'left')
      example(yaku.id,30,y+46,W-60,23)
      drawText(hanText(yaku), W - 30, y + 16, 13, C.accent, 'right')
      const visibleY = Math.max(y, top + scrollY)
      pushRegion(16, visibleY, W - 32, Math.min(y+rowH,bottom+scrollY)-visibleY,
        () => { selectedYaku = yaku; setScreen('yakuDetail') })
    })
    endScroll(top + YAKU.length * (rowH + 6), top, bottom)
  })
}

function drawYakuDetail() {
  withPanel(520, W => {
    const yaku = selectedYaku || YAKU[0]
    header(yaku.name, 'yaku', W)
    let y = 88
    drawText(hanText(yaku), 24, y, 17, C.accent, 'left', 'bold')
    fitText(yaku.id==='ryuukyokuMangan'?'示例弃牌':scores[yaku.id]?'点数等级':'示例牌 · 另需满足下方条件', W-24,y,W/2,12,C.sub,'right')
    example(yaku.id,24,y+23,W-48,33)
    y += 97
    y = wrapText('成立条件：' + (yaku.cond || '—'), 24, y, W - 48, 20, 6) + 10
    wrapText('说明：' + (yaku.desc || '—'), 24, y, W - 48, 20, 10)
  })
}

function drawAssistant() {
  withPanel(520, W => {
    header('番缚助手', 'home')
    drawText('小游戏版正在适配中', W / 2, GH / 2 - 20, 17, C.accent, 'center')
    drawText('对局中的牌桌会直接显示当前向听与待牌', W / 2, GH / 2 + 14, 13, C.sub, 'center')
  })
}

// ---------- 牌桌 ----------

function meOf(g) {
  return g.players.find(p => p.seat === g.meSeat) || null
}

function relOf(g, seat) {
  const n = g.players.length
  return (seat - g.meSeat + n) % n
}

// 相对座位 -> 屏幕位置：'me' | 'right' | 'top' | 'left'
function posOf(g, seat) {
  const rel = relOf(g, seat)
  const n = g.players.length
  if (rel === 0) return 'me'
  if (n === 2) return 'top'
  if (n === 3) return rel === 1 ? 'right' : 'left'
  return rel === 1 ? 'right' : (rel === 2 ? 'top' : 'left')
}

const POS_NAME = { me: '你', right: '右家', top: '对家', left: '左家' }

function layout() {
  const th = Math.min(66, Math.floor(GH * 0.163), Math.floor(((GW - 42) / 14 - 2) / 0.7))
  const tw = Math.floor(th * 0.7)
  const rth = Math.max(24, Math.min(36, Math.floor(GH * 0.087)))
  const rtw = Math.floor(rth * 0.72)
  const bth = Math.max(30, Math.min(42, Math.floor(GH * 0.11)))
  const btw = Math.floor(bth * 0.7)
  return { th, tw, rth, rtw, bth, btw, cx: GW / 2, cy: GH / 2 + 4 }
}

// 绘制一组副露：以 (x, y) 为左上角，牌从左到右排列，返回宽度
// 被鸣的牌横置并放在来源一侧：上家→左端，对家→中间，下家→右端
function drawMeld(x, y, meld, seat, g, scale) {
  const L = layout()
  const w = Math.floor(L.tw * scale)
  const h = Math.floor(L.th * scale)
  const tiles = meld.tiles
  const n = g.players.length
  const side = meld.from == null ? -1 : ((relOf(g, meld.from) - relOf(g, seat)) % n + n) % n // 1=下家(右) 2=对家 n-1=上家(左)
  let calledIndex = -1
  if (meld.type !== 'ankan' && meld.type !== 'kakan') {
    if (side === 1) calledIndex = tiles.length - 1
    else if (side === 2) calledIndex = Math.floor((tiles.length - 1) / 2)
    else if (side === n - 1) calledIndex = 0
    else calledIndex = 0
  }
  let cx = x
  tiles.forEach((t, i) => {
    if (i === calledIndex) {
      // 横置牌：旋转后占据 h 宽、w 高，顶部对齐
      drawTileFace(cx + (h - w) / 2, y, w, h, t.t, t.red, 90)
      cx += h + 1
    } else {
      const short = (meld.type === 'ankan') && (i === 0 || i === tiles.length - 1)
      drawTileFace(cx, short ? y + Math.floor(h * 0.2) : y, w, short ? h - Math.floor(h * 0.2) : h, t.t, t.red, 0)
      cx += w + 1
    }
  })
  return cx - x
}

function drawMeldRotated(x, y, meld, seat, g, rot, scale) {
  const w = meldWidth(meld, scale)
  ctx.save()
  // 以屏幕坐标 (x, y) 为副露左上角；旋转 180° 时锚点换到右下角
  ctx.translate(rot === 180 ? x + w : x, rot === 180 ? y + Math.floor(layout().th * scale) : y)
  if (rot) ctx.rotate(rot * Math.PI / 180)
  drawMeld(0, 0, meld, seat, g, scale)
  ctx.restore()
  return w
}

function meldWidth(meld, scale) {
  const L = layout()
  const w = Math.floor(L.tw * scale)
  const h = Math.floor(L.th * scale)
  let width = 0
  meld.tiles.forEach(() => { width += w + 1 })
  if (meld.type !== 'ankan' && meld.type !== 'kakan') width += h - w
  return width
}

function drawRiver(g, seat, pos, L) {
  const p = g.players.find(x => x.seat === seat)
  if (!p) return
  const gap = 2
  const perRow = Math.max(6, Math.ceil(p.discards.length / 3))
  if (pos === 'me' || pos === 'top') {
    const space = pos === 'me' ? GH - L.th - 28 - L.cy - 38 : L.cy - 38 - L.bth - 15
    const rth = Math.min(L.rth, Math.floor(space / Math.max(1, Math.ceil(p.discards.length / perRow))) - gap)
    L = Object.assign({}, L, { rth, rtw: Math.floor(rth * 0.72) })
  }
  const isLast = !pendingDiscard && (g.recentSeat != null ? g.recentSeat === seat : g.lastDiscard && g.lastDiscard.seat === seat)
  p.discards.forEach((d, i) => {
    const row = Math.floor(i / perRow)
    const k = i % perRow
    let x, y, rot
    const off = 38
    if (pos === 'me') {
      x = L.cx - (perRow * (L.rtw + gap)) / 2 + k * (L.rtw + gap)
      y = L.cy + off + row * (L.rth + gap)
      rot = 0
    } else if (pos === 'top') {
      x = L.cx + (perRow * (L.rtw + gap)) / 2 - L.rtw - k * (L.rtw + gap)
      y = L.cy - off - L.rth - row * (L.rth + gap)
      rot = 180
    } else if (pos === 'left') {
      x = L.cx - 104 - L.rth - row * (L.rth + gap)
      y = L.cy - (perRow * (L.rtw + gap)) / 2 + k * (L.rtw + gap)
      rot = 90
    } else {
      x = L.cx + 104 + row * (L.rth + gap)
      y = L.cy + (perRow * (L.rtw + gap)) / 2 - L.rtw - k * (L.rtw + gap)
      rot = -90
    }
    const latest = isLast && i === p.discards.length - 1
    const same = d.t === focusType
    const hl = latest || same
    if (flight && pos==='me' && i===flight.index && flight.tile.t===d.t) {
      flight.to = {x,y,w:L.rtw,h:L.rth}
      return
    }
    if (d.riichi) {
      // 立直宣言牌：横放
      if (pos === 'me' || pos === 'top') drawTileFace(x, y + (L.rth - L.rtw) / 2, L.rth, L.rtw, d.t, d.red, rot + 90, { highlight: hl })
      else drawTileFace(x + (L.rth - L.rtw) / 2, y, L.rtw, L.rth, d.t, d.red, rot + 90, { highlight: hl })
    } else {
      drawTileFace(x, y, L.rtw, L.rth, d.t, d.red, rot, { highlight: hl })
    }
    if (same) {
      ctx.fillStyle = 'rgba(255,193,40,.37)'
      ctx.fillRect(x,y,L.rtw,L.rth-2)
    }
    if (latest) {
      const cx = x + L.rtw/2, top = y - 3 - 2*Math.sin(Date.now()/180)
      ctx.fillStyle=C.accent
      ctx.beginPath(); ctx.moveTo(cx-6,top-8); ctx.lineTo(cx+6,top-8); ctx.lineTo(cx,top); ctx.fill()
    }
  })
}

function drawNamePlate(x, y, w, p, g) {
  const isDealer = g.dealer === p.seat
  const isTurn = g.phase === 'play' && g.turn === p.seat
  const n = g.players.length
  ctx.fillStyle = isTurn ? 'rgba(224,192,106,0.3)' : 'rgba(0,0,0,0.4)'
  roundRect(x, y, w, 34, 8)
  ctx.fill()
  if (isTurn) {
    ctx.strokeStyle = C.accent
    ctx.lineWidth = 1.5
    ctx.stroke()
  }
  const jk = WINDS[((p.seat - g.dealer) % n + n) % n]
  // 好友局使用本地昵称头像，不需要请求微信头像权限。
  ctx.fillStyle=['#316987','#715480','#296b60','#884e46'][p.seat]
  ctx.beginPath();ctx.arc(x+15,y+17,11,0,Math.PI*2);ctx.fill()
  ctx.strokeStyle=isDealer || isTurn ? C.accent : '#7da5ad'
  ctx.lineWidth=isTurn ? 2 : 1
  ctx.stroke()
  const nick=p.nickname || '雀士'
  drawText(Array.from(nick)[0],x+15,y+17,12,C.text,'center','bold')
  fitText((isDealer ? '东庄' : jk)+' · '+nick,x+31,y+10,w-34,12,isDealer ? C.accent : C.text,'left')
  fitText(p.score + (w < 100 ? '' : ' 点') + (p.riichi ? ' · 立直' : '') + (p.hosting ? ' · 托管' : ''), x+31,y+25,w-34,11,p.hosting?C.accent:p.riichi?C.danger:C.sub,'left')
  // 立直棒：名字牌左侧的竖条
  if (p.riichi) {
    ctx.fillStyle = C.accent
    ctx.fillStyle='#fff6e3';ctx.fillRect(x-4,y+4,4,26)
    ctx.fillStyle='#ca3b30';ctx.fillRect(x-4,y+15,4,4)
  }
}

function drawOpponent(g, seat, pos, L) {
  const p = g.players.find(x => x.seat === seat)
  if (!p) return
  if (pos === 'top') {
    const count = p.handCount
    drawNamePlate(64, 43, 116, p, g)
    const bw = L.btw
    const total = count * (bw + 1) + p.melds.reduce((sum, m) => sum + meldWidth(m, 0.75) + 6, 0)
    const scale = Math.min(1, (GW - 304) / Math.max(1, total))
    ctx.save()
    ctx.translate(Math.max(188, L.cx - total * scale / 2), 8)
    ctx.scale(scale, scale)
    let x = 0
    for (let i = 0; i < count; i++) {
      drawTileBack(x, 0, bw, L.bth, 180)
      x += bw + 1
    }
    p.melds.forEach(m => {
      drawMeldRotated(x, 0, m, seat, g, 180, 0.75)
      x += meldWidth(m, 0.75) + 6
    })
    ctx.restore()
    return
  }
  const rot = pos === 'left' ? 90 : -90
  const count = p.handCount
  const scale = GW < 660 ? 0.52 : 0.7
  const mh = Math.floor(L.th * scale)
  const x = pos === 'left' ? 8 : GW - 8 - L.bth
  const nameWidth = Math.max(76, Math.min(120, L.cx - 154 - 3 * (L.rth + 2)))
  drawNamePlate(pos === 'left' ? 48 : GW - 48 - nameWidth, pos === 'left' && g.mode === 4 ? 82 : 54, nameWidth, p, g)
  // 牌背：在名字牌以下、操作按钮以上的区域里均匀排布
  const top = 52
  const bottom = GH - L.th - 6 - 62
  const bh = L.btw
  const spacing = count > 1 ? Math.min(bh + 1, Math.max(6, (bottom - top - bh) / (count - 1))) : 0
  for (let i = 0; i < count; i++) drawTileBack(x, top + i * spacing, L.bth, bh, rot)
  // 副露：紧贴牌背右侧，竖向居中堆叠
  const meldsH = p.melds.length * (mh + 6)
  let my = L.cy - meldsH / 2
  p.melds.forEach(m => {
    const w = meldWidth(m, scale)
    if (pos === 'left') drawMeldRotated(48, my, m, seat, g, 0, scale)
    else drawMeldRotated(GW - 48 - w, my, m, seat, g, 0, scale)
    my += mh + 6
  })
}

function drawMyArea(g, L, me) {
  const hand = prefs.sort ? me.hand || [] : Table.ordered(me.hand || [],handOrder,me.drawnId)
  if (!pendingDiscard) handOrder = hand.map(t=>t.id)
  const isRiichi = me.riichi
  const drawnId = me.drawnId
  const scale = 0.8
  const meldsWidth = me.melds.reduce((a, m) => a + meldWidth(m, scale) + 6, 0)
  const drawnSeparate = hand.some(t => t.id === drawnId)
  const handWidth = hand.length * (L.tw + 2) + (drawnSeparate ? 10 : 0)
  const total = handWidth + meldsWidth
  let x = L.cx - total / 2
  const y = GH - L.th - 6
  handRects = []
  hand.forEach((t, i) => {
    const sep = drawnSeparate && t.id === drawnId ? 10 : 0
    x += sep
    const raised = (selectedTileId === t.id) ? 14 : 0
    const locked = g.mode !== 2 && isRiichi && drawnId!=null && t.id !== drawnId
    const dragging = drag && drag.moved && drag.tileId === t.id
    if (!dragging) {
      const old = flight && flight.old.find(r=>r.id===t.id)
      const px = old ? x + (old.x-x)*Math.pow(1-flight.progress,2) : x
      const fresh = t.id===drawnId && Date.now()-turnStarted<1100
      drawTileFace(px, y - raised, L.tw, L.th, t.t, t.red, 0, { highlight: raised > 0 || fresh })
      if (locked) {
        ctx.fillStyle = 'rgba(0,0,0,0.35)'
        roundRect(x, y - raised, L.tw, L.th, 4)
        ctx.fill()
      }
    }
    if (g.mode !== 2) handRects.push({ id: t.id, x, y: y - 14, w: L.tw, h: L.th + 14 }) // 十七步手牌固定，不可打出
    x += L.tw + 2
  })
  // 副露
  x += 4
  me.melds.forEach(m => {
    const w = meldWidth(m, scale)
    drawMeldRotated(x, GH - 6 - Math.floor(L.th * scale), m, me.seat, g, 0, scale)
    x += w + 6
  })
}

let handRects = []

function drawCenter(g, L) {
  const n = g.players.length
  const r = g.round || {}
  const kyoku = (r.kyoku % n) + 1
  const boxW = 170
  const x=L.cx-85, y=L.cy-34
  ctx.fillStyle='#0a2430'
  roundRect(x,y,boxW,68,10);ctx.fill()
  ctx.strokeStyle='#8f9277';ctx.lineWidth=1;ctx.stroke()
  drawText(WINDS[r.bakaze || 0] + kyoku + '局',x+12,y+15,16,C.accent,'left','bold')
  drawText((r.honba||0)+' 本场',x+65,y+15,11,C.text)
  drawText(g.minHan ? g.minHan+' 番缚' : '无番缚',x+158,y+15,11,C.sub,'right')
  const left = g.mode===2 ? 17-meOf(g).discards.length : g.wallCount
  drawText((g.mode===2?'余步 ':'余牌 ')+left,x+12,y+36,12,C.text)
  drawText('立直 '+(r.riichiSticks||0),x+12,y+54,11,C.sub)
  const dora = g.doraIndicators || []
  const dw = Math.min(20,Math.floor(94/dora.length)-2)
  const dx = x+160 - dora.length*(dw+2)
  dora.forEach((t, i) => drawTileFace(dx + i * (dw + 2), L.cy - 3, dw, 27, t, false, 0))
  if (dora.length<=2) drawText('指示',dx-7,y+44,11,C.sub,'right')
}

function drawActionButtons(g, L, me) {
  const y = GH - L.th - 67
  const bw = GW < 660 ? 52 : 64
  const bh = 38
  const items = []
  const myTurn = g.phase === 'play' && g.turn === me.seat
  if (myTurn && g.mode !== 2) {
    if (me.tsumo) items.push({ text: '自摸', bg: C.accent, fg: C.bg, onClick: () => gameAction({ action: 'tsumo' }) })
    if (me.canRiichi) items.push({ text: riichiMode ? '立直 ✓' : '立直', bg: riichiMode ? C.accent : C.card2, fg: riichiMode ? C.bg : C.text, onClick: () => { riichiMode = !riichiMode } })
    ;(me.ankan || []).forEach(t => items.push({ text: '暗杠 ' + tileName(t), size: 12, onClick: () => gameAction({ action: 'ankan', tileType: t }) }))
    ;(me.kakan || []).forEach(k => items.push({ text: '补杠 ' + tileName(k.tiles[0]), size: 12, onClick: () => gameAction({ action: 'kakan', meldIndex: k.meldIndex }) }))
  }
  if (g.phase === 'call' && me.options) {
    const o = me.options
    const ld = g.callDiscard ? g.callDiscard.tile.t : null
    if (o.ron) items.push({ text: '荣和', bg: C.accent, fg: C.bg, onClick: () => gameAction({ action: 'call', type: 'ron' }) })
    if (o.kan) items.push({ text: '杠', bg: C.card2, onClick: () => gameAction({ action: 'call', type: 'kan', ids: pickIds(me.hand, [ld, ld, ld]) }) })
    if (o.pon) items.push({ text: '碰', bg: C.card2, onClick: () => gameAction({ action: 'call', type: 'pon', ids: pickIds(me.hand, [ld, ld]) }) })
    if (o.chi) {
      o.chi.forEach(pat => {
        const need = pat.filter(t => t !== ld)
        items.push({ tiles: pat, bg: C.card2, onClick: () => gameAction({ action: 'call', type: 'chi', ids: pickIds(me.hand, need) }) })
      })
    }
    items.push({ text: '跳过', bg: 'transparent', border: C.line, onClick: () => gameAction({ action: 'pass' }) })
  }
  if (!items.length) return
  const total = items.reduce((a, it) => a + (it.tiles ? it.tiles.length * 20 + 14 : bw) + 6, 0)
  // 操作分列在本人牌河两侧，避免遮住弃牌。
  const available = L.cx - 103
  const split = total <= available ? 0 : Math.floor(items.length / 2)
  const rightWidth = items.slice(split).reduce((a, it) => a + (it.tiles ? 74 : bw) + 6, 0)
  let x = split ? 12 : GW - rightWidth - 8
  items.forEach((it, index) => {
    if (split && index === split) x = GW - rightWidth - 8
    const w = it.tiles ? it.tiles.length * 20 + 14 : bw
    const tint = it.tiles ? '#13634e' : it.text==='碰' ? '#225b87' : it.text && it.text.includes('杠') ? '#644788' : null
    const opts = { bg: tint || it.bg || C.card, fg: it.fg || C.text, size: it.size || 15, border: it.border, weight: it.bg === C.accent ? 'bold' : null, radius: 8 }
    if (it.tiles) {
      ctx.fillStyle = opts.bg
      roundRect(x, y, w, bh, 8)
      ctx.fill()
      it.tiles.forEach((t, i) => drawTileFace(x + 7 + i * 20, y + 5, 18, 26, t, false, 0))
      pushRegion(x, y, w, bh, it.onClick)
    } else {
      button(x, y, w, bh, it.text, it.onClick, opts)
    }
    x += w + 6
  })
}

function pickIds(hand, types) {
  const ids = []
  const used = {}
  types.forEach(t => {
    const tile = hand.find(x => x.t === t && !used[x.id])
    if (tile) { used[tile.id] = true; ids.push(tile.id) }
  })
  return ids
}

let buildOrder = [], buildRects = [], buildDrag = null, buildKey = '', trayY = 0
let buildHint = {}
let plans = [], edits = [], initialOrder = []
function snapshotBuild() {
  return { order:buildOrder.slice(), selection:buildSelection.slice() }
}
function rememberBuild() {
  edits.push(snapshotBuild())
  if (edits.length>40) edits.shift()
}
function restoreBuild(plan) {
  if (!plan) return
  buildSelection=plan.selection.slice()
  buildOrder=plan.order.slice()
  buildDrag=null
}
function estimateLine(info) {
  if (!info.waits.length) return info.sh ? info.sh+' 向听' : '选满 13 张可预估荣和点数'
  if (!info.best) return '待牌均已见 · 建议换牌'
  const b=info.best
  const note=!b.enough?' · 预计不足番缚':info.rows.some(r=>r.left && !r.enough)?' · 部分待牌未达番缚':''
  return '未见 '+info.left+' 张 · 预计最高 '+b.han+' 番 '+b.points+' 点'+note
}
function drawPlans(g) {
  const me=meOf(g)
  if (me.buildDone || g.phase!=='build') { overlay=null; return }
  const h=Math.min(85,(GH-86)/3)
  drawText('组牌方案',18,27,17,C.accent,'left','bold')
  const map=new Map(me.pool.map(t=>[t.id,t]))
  for (let i=0;i<3;i++) {
    const p=plans[i], y=55+i*h
    ctx.fillStyle=C.card
    roundRect(14,y,GW-28,h-6,9);ctx.fill()
    drawText('ABC'[i],32,y+21,16,C.accent,'center','bold')
    if (p) {
      const w=Math.min(25,Math.floor((GW-235)/13)-1,Math.floor((h-36)/1.4))
      p.selection.forEach((id,j)=>{
        const t=map.get(id)
        drawTileFace(52+j*(w+1),y+6,w,1.4*w,t.t,t.red,0)
      })
      const line=p.info.rows.map(r=>tileName(r.t)+'×'+r.left).join(' ')+'  '+estimateLine(p.info)
      fitText(line,28,y+h-20,GW-207,12,p.info.best && !p.info.best.enough ? C.danger : C.sub,'left')
    } else drawText('空方案',55,y+h/2-3,13,C.sub)
    const save=()=>{
      if (!buildSelection.length) return wx.showToast({title:'请先选牌',icon:'none'})
      plans[i]=Object.assign(snapshotBuild(),{info:buildHint})
    }
    button(GW-173,y+h/2-20,68,34,p?'覆盖':'保存',save,{size:13,bg:C.card2})
    button(GW-98,y+h/2-20,68,34,'使用',p?()=>{rememberBuild();restoreBuild(p);overlay=null}:null,
      {bg:p?C.accent:C.card2,fg:p?C.bg:C.sub,size:13})
  }
  fitText('仅本轮保留 · 按普通荣和估算，未含里宝、和牌赤五和场棒',GW/2,GH-17,GW-24,12,C.sub,'center')
}
function relocated(id, toTray, target) {
  const state=snapshotBuild()
  const from=state.selection.includes(id) ? state.selection : state.order
  const to=toTray ? state.selection : state.order
  if (!from.includes(id) || target===id) return null
  const at=to.indexOf(target)
  if (from!==to && toTray && to.length>=13) {
    if (at<0) return null
    from[from.indexOf(id)]=target
    to[at]=id
  } else {
    from.splice(from.indexOf(id),1)
    to.splice(at<0 ? to.length : at,0,id)
  }
  return state
}
function moveBuild(id,toTray,target) {
  const next=relocated(id,toTray,target)
  if (!next) {
    if (target==null && toTray) wx.showToast({title:'已选满，请拖到牌上替换',icon:'none'})
    return
  }
  rememberBuild()
  restoreBuild(next)
}
function drawBuild(g, L, me) {
  buildRects = []
  if (me.buildDone) {
    drawText('组牌已确认 · 等待对方', L.cx,L.cy,18,C.accent,'center')
    return
  }
  const pool = me.pool || []
  const key = [g.roomId,g.buildDeadline,pool.map(t=>t.id).join('.')].join('/')
  const byId = new Map(pool.map(t=>[t.id,t]))
  const sort = (a,b) => byId.get(a).t - byId.get(b).t || a-b
  if (key !== buildKey) {
    buildKey = key
    initialOrder = pool.map(t=>t.id).sort(sort)
    buildOrder = initialOrder.slice()
    plans = []
    edits = []
    buildHint = {}
    buildSelection = []
    buildDrag = null
  }
  const left = Math.max(0, Math.ceil((g.buildDeadline - Date.now())/1000))
  const opponent = g.players.find(p=>p.seat!==me.seat)
  button(126,6,56,31,'方案',busy?null:()=>{overlay='plans'},{size:13,fg:C.accent})
  button(186,6,56,31,'撤销',edits.length&&!busy ? ()=>restoreBuild(edits.pop()) : null,{size:13,fg:edits.length?C.text:C.sub})
  drawText(opponent.buildDone ? '对方已组牌' : '对方组牌中', Math.max(307,L.cx),21,13,C.sub,'center')
  drawText('剩余 '+left+' 秒',GW-18,21,14,left<=20?C.danger:C.accent,'right','bold')
  const w = Math.floor(Math.min((GW-28)/17-3, (GH-148)/4.3, 42)), h=Math.round(w*1.4)
  const start = (GW-17*(w+3))/2
  trayY = 53 + 2*(h+6)
  const moving=buildDrag && buildDrag.moved
  let mark=null
  const projected=moving && relocated(buildDrag.id,buildDrag.y>=trayY,buildDrag.target)
  function cell(list,i,x,y) {
    const original=list[i]
    if (original!=null) buildRects.push({x,y,w,h,id:original})
    const display=projected ? (list===buildSelection ? projected.selection : projected.order) : list
    const id=display[i], tile=byId.get(id)
    if (moving && id===buildDrag.id) mark={x,y}
    if (tile && !(moving && buildDrag.id===id)) {
      drawTileFace(x,y,w,h,tile.t,tile.red,0)
    } else {
      ctx.fillStyle='rgba(0,0,0,.17)'
      roundRect(x,y,w,h,4); ctx.fill()
    }
  }
  for(let i=0;i<34;i++) cell(buildOrder,i,start+i%17*(w+3),45+Math.floor(i/17)*(h+6))
  const chosen = buildSelection.map(id=>byId.get(id))
  const sig=buildSelection.join(',')
  if (buildHint.key !== sig) {
    const info=Table.analyze(g,me,chosen)
    const grouped=Table.groups(chosen,info.waits[0])
    const cuts=new Set()
    const boundaries=new Map()
    grouped.forEach((list,i)=>list.forEach(t=>boundaries.set(t.id,i)))
    for(let i=1;i<chosen.length;i++){
      if(boundaries.get(chosen[i].id)!==boundaries.get(chosen[i-1].id)) cuts.add(i)
    }
    const labels=grouped.filter(a=>a.length>1).map(a=>a.length===2 ? a[0].t===a[1].t?'对子':'搭子':a[0].t===a[1].t?'刻子':'顺子')
    buildHint=Object.assign(info,{key:sig,grouped,cuts,labels})
  }
  const valid=buildHint.waits.length>0
  const msg=valid?'听 '+buildHint.rows.map(r=>tileName(r.t)+'×'+r.left+' ('+r.han+'番)').join('  '):
    buildHint.sh?buildHint.sh+' 向听 · 请换牌':'点击或拖入下方，拖回上方取消'
  drawText('已选 '+chosen.length+' / 13',start,trayY+9,14,C.accent,'left','bold')
  fitText(msg,start+110,trayY+9,GW-2*start-110,13,valid?C.accent:C.text,'left')
  const gap=Math.min(6,(GW-36-13*(w+3))/Math.max(1,buildHint.cuts.size))
  let tx=L.cx-(13*(w+3)+gap*buildHint.cuts.size)/2
  for(let i=0;i<13;i++) {
    if(buildHint.cuts.has(i)) tx+=gap
    cell(buildSelection,i,tx,trayY+25)
    tx+=w+3
  }
  const summary=valid?estimateLine(buildHint):buildHint.labels.join(' · ') || '整理牌可将顺子、刻子、对子分组'
  fitText(summary,L.cx,GH-62,GW-36,13,valid && (!buildHint.best || !buildHint.best.enough)?C.danger:C.text,'center')
  const bw=Math.min(142,(GW-50)/4)
  const btn=(i,name,fn,bg,fg)=>button(L.cx+(i-2)*(bw+6)+3,GH-45,bw,36,name,busy?null:fn,{bg,fg,size:14})
  btn(0,'整理牌',()=>{rememberBuild();buildOrder.sort(sort);buildSelection=[].concat(...buildHint.grouped).map(t=>t.id)})
  btn(1,'自动组牌',()=>{
    const hand=M.pickTenpai(pool)
    if(!hand) return wx.showToast({title:'未找到听牌，请手动选择',icon:'none'})
    rememberBuild()
    buildSelection=[].concat(...Table.groups(hand,M.waitsOf(M.typesOf(hand),0)[0])).map(t=>t.id)
    buildOrder=pool.map(t=>t.id).filter(id=>!buildSelection.includes(id)).sort(sort)
  })
  btn(2,'重置',()=>{rememberBuild();buildOrder=initialOrder.slice();buildSelection=[]})
  btn(3,busy?'提交中…':'确认组牌',valid&&!busy?()=>gameAction({action:'build',tiles:buildSelection.slice()}):null,valid?C.accent:C.card,valid?C.bg:C.sub)
  if(buildDrag && buildDrag.moved){
    const t=byId.get(buildDrag.id)
    if(mark) {
      ctx.fillStyle=C.accent
      ctx.fillRect(mark.x-2,mark.y,4,h)
    }
    if(t) drawTileFace(buildDrag.x-w*.62,buildDrag.y-h*1.3,w*1.24,h*1.24,t.t,t.red,0,{highlight:true})
  }
}
function buildHit(t) {
  return buildRects.find(r=>t.clientX>=r.x-1.5 && t.clientX<=r.x+r.w+1.5 && t.clientY>=r.y && t.clientY<=r.y+r.h)
}

function rematch() {
  if (busy || !gameRoomId) return
  const token=session
  busy=true
  callRoom({action:'rematch',roomId:gameRoomId}).then(r=>{
    if (token!==session) return
    busy=false
    enterRoom(r.roomId,r.roomNo)
  }).catch(()=>{ if (token===session) busy=false })
}

let groupCacheKey='', groupCache=[]
function winningHand(reveal,x,y,width,h) {
  const key=JSON.stringify(reveal)
  if (key!==groupCacheKey) {
    groupCacheKey=key
    groupCache=Table.groups(reveal.hand,reveal.win.t,reveal.melds.length).concat(reveal.melds,[[reveal.win]])
  }
  const total=groupCache.reduce((n,s)=>n+s.length,0)
  const gap=6
  const w=Math.floor(Math.min(h*.71,(width-gap*groupCache.length-9)/total-2))
  let tx=x+(width-total*(w+2)-gap*(groupCache.length-1)-9)/2
  groupCache.forEach((group,i)=>{
    const last=i===groupCache.length-1
    if(last) tx+=9
    for (const t of group) {
      drawTileFace(tx,y,w,w*1.4,t.t,t.red,0,{highlight:last})
      if(last) {
        ctx.fillStyle='rgba(251,180,40,.16)'
        ctx.fillRect(tx,y,w,w*1.4)
      }
      tx+=w+2
    }
    tx+=gap
  })
}

function drawResult(g,L,review=false) {
  const r = g.result || {}
  const ended=g.status==='end'
  const w=Math.min(700,GW-26), x=L.cx-w/2
  const y=44,h=GH-y-10
  const name=s=>g.players.find(p=>p.seat===s).nickname
  const win=r.type==='tsumo'||r.type==='ron'
  const duration=review?1:Math.max(0,Math.min(1,(Date.now()-revealAt)/560))
  const title=win?name(r.winnerSeat)+(r.type==='tsumo'?'  自摸':'  荣和 · '+name(r.fromSeat)+' 放铳'):'流局'
  ctx.fillStyle='#0c2230'
  roundRect(x,y,w,h,14);ctx.fill()
  ctx.strokeStyle='#a8905e';ctx.lineWidth=1;ctx.stroke()
  fitText((review?'上局 · ':ended?'终局 · ':'')+title,x+18,y+21,w*.55,18+4*(1-duration),C.accent,'left','bold')
  const points=win?[r.label && !r.label.includes('番') ? r.label : '',r.han+' 番',r.fu?r.fu+' 符':'',
    r.reveal?'和 '+tileName(r.reveal.win.t):''].filter(Boolean).join('  '):'听牌及得失点'
  fitText(points,x+w-18,y+21,w*.4,14,C.text,'right','bold')
  const th=Math.min(55,Math.floor(h*.155))
  if (win && r.reveal) winningHand(r.reveal,x+18,y+42,w-36,th)
  else if(win) drawText('本局未记录和牌图',L.cx,y+42+th/2,14,C.sub,'center')
  else drawText('流局',L.cx,y+42+th/2,22+4*(1-duration),C.accent,'center','bold')
  const by=y+th+60
  if (win) {
    const bonus = r.reveal && Table.bonuses(r.reveal,g.mode)
    const parts=(r.yaku||[]).filter(item=>!bonus || item.name!=='宝牌').map(item=>item.name+' '+item.han+'番')
    if(bonus && !r.yakuman) parts.push('宝 '+bonus.normal,'赤 '+bonus.red,'里 '+bonus.ura)
    const pages=Math.max(1,Math.ceil(parts.length/5))
    const page=reviewPage%pages
    fitText(parts.slice(page*5,page*5+5).join('   ·   '),x+20,by,w-(pages>1?125:40),13,C.text,'left')
    if(pages>1) button(x+w-93,by-14,78,28,'番型 '+(page+1)+'/'+pages,()=>reviewPage++,{size:12,bg:C.card2})
  } else {
    const names=g.players.filter(p=>r.tenpai && r.tenpai[p.seat]).map(p=>p.nickname)
    fitText(names.length?'听牌  '+names.join('、'):'无人听牌',L.cx,by,w-40,14,C.text,'center')
  }
  const rank=p=>r.final && r.final.find(f=>f.seat===p.seat)
  const order=g.players.slice().sort((a,b)=>r.final?rank(a).rank-rank(b).rank:b.score-a.score)
  const rh=Math.min(32,(GH-65-by-10)/order.length)
  order.forEach((p,i)=>{
    const py=by+13+rh*(i+.5)
    const f=rank(p), d=(r.deltas && r.deltas[p.seat] || 0)+(f?f.pool||0:0)
    ctx.fillStyle=p.seat===g.meSeat?'#224654':'#122f3e'
    roundRect(x+14,py-rh/2,w-28,rh-2,5);ctx.fill()
    drawText((i+1)+'位',x+27,py,12,C.accent,'left','bold')
    fitText((p.seat===g.meSeat?'你 · ':'')+p.nickname,x+70,py,w-354,13,C.text,'left')
    if(f) drawText('顺位分 '+(f.points>0?'+':'')+f.points,x+w-226,py,12,C.sub,'right')
    drawText((d>0?'+':'')+d,x+w-144,py,13,d>0?C.accent:d<0?C.danger:C.sub,'right','bold')
    drawText(Math.round(p.score-d*Math.pow(1-duration,3))+' 点',x+w-28,py,13,C.text,'right')
  })
  const bottom=GH-52
  if(review) {
    button(L.cx-86,bottom,172,33,'返回牌桌',()=>{overlay=null;reviewPage=0},{bg:C.card2,size:14})
  } else {
    const primary={bg:C.accent,fg:C.bg,size:14,weight:'bold'}
    if (ended) {
      button(x+16,bottom,115,33,'返回首页',()=>goHome(),{size:14})
      const pool=r.final && r.final[0].pool
      fitText('含马点、返点'+(pool?' · 供托 '+pool:''),L.cx,bottom+16,w-328,11,C.sub,'center')
      button(x+w-172,bottom,156,33,busy?'正在续局…':'原班再来一局',rematch,primary)
    } else {
      if(g.previous) button(x+16,bottom,108,33,'上局结算',()=>{overlay='review';reviewPage=0},{size:13})
      button(L.cx-90,bottom,180,33,busy?'请稍候…':'下一局',()=>gameAction({action:'next'}),primary)
    }
  }
}

function logText(g) {
  const logs = g.log || []
  if (!logs.length) return ''
  const e = logs[logs.length - 1]
  const name = s => { const p = g.players.find(q => q.seat === s); return p ? (p.seat === g.meSeat ? '你' : POS_NAME[posOf(g, s)]) : '?' }
  const src = s => POS_NAME[posOf(g, s)]
  switch (e.type) {
    case 'discard': return name(e.seat) + ' 打出 ' + tileName(e.tile) + (e.riichi ? '（立直）' : '')
    case 'call': return name(e.seat) + ' ' + ({ chi: '吃', pon: '碰', kan: '杠' }[e.kind] || e.kind) + '了 ' + src(e.from) + ' 的 ' + tileName(e.tile)
    case 'riichi': return name(e.seat) + ' 立直！'
    case 'tsumo': return name(e.seat) + ' 自摸 ' + e.han + ' 番'
    case 'ron': return e.seats.map(name).join('、') + ' 荣和 ' + tileName(e.tile)
    case 'kan': return name(e.seat) + (e.kind === 'ankan' ? ' 暗杠 ' : ' 补杠 ') + tileName(e.tileType)
    case 'deal': return '新的一局开始'
    case 'buildDone': return '双方组牌完成'
    default: return ''
  }
}

const themes = [
  ['松绿','#063331','#12635a','#1c7864'],
  ['深蓝','#081d34','#133d60','#215876'],
  ['墨黑','#10151d','#28303a','#39404c']
]
let cloth, clothTheme
function drawFelt() {
  const colors = themes[prefs.theme] || themes[0]
  if (!cloth || clothTheme !== prefs.theme) {
    clothTheme = prefs.theme
    cloth = ctx.createLinearGradient(0,0,GW,GH)
    cloth.addColorStop(0,colors[1]); cloth.addColorStop(.48,colors[2])
    cloth.addColorStop(.7,colors[3]); cloth.addColorStop(1,colors[1])
  }
  ctx.fillStyle=cloth
  ctx.fillRect(0,0,GW,GH)
  if (!feltTried) {
    feltTried=true
    try {
      const cv=wx.createOffscreenCanvas ? wx.createOffscreenCanvas({type:'2d',width:96,height:96}) : document.createElement('canvas')
      cv.width=cv.height=96
      const c=cv.getContext('2d')
      for(let i=0;i<2400;i++) {
        c.fillStyle=i%2?'rgba(255,255,235,.045)':'rgba(0,0,0,.06)'
        c.fillRect(Math.random()*96, Math.random()*96, 1.6,.7)
      }
      feltPattern=ctx.createPattern(cv,'repeat')
    } catch (_) {}
  }
  if (feltPattern) { ctx.fillStyle=feltPattern; ctx.fillRect(0,0,GW,GH) }
}
let feltTried=false, feltPattern=null
function drawMotion(g) {
  if (flight && flight.to) {
    const { from, to, tile, progress } = flight
    const n=1-Math.pow(1-progress,3)
    const mix=(a,b)=>a+(b-a)*n
    drawTileFace(mix(from.x,to.x),mix(from.y+10,to.y)-Math.sin(progress*Math.PI)*26,
      mix(from.w,to.w),mix(from.h-12,to.h),tile.t,tile.red,0,{highlight:true})
  }
  if (effect) {
    const t = (Date.now()-effect.at)/720
    if (t>=1) effect=null
    else {
      ctx.save()
      ctx.globalAlpha=Math.min(1,(1-t)*3)
      ctx.fillStyle='#102330'
      roundRect(GW/2-74,47,148,42,12);ctx.fill()
      drawText((effect.seat===g.meSeat?'你':POS_NAME[posOf(g,effect.seat)])+' · '+effect.title,
        GW/2,68,18+Math.max(0,1-5*t)*8,C.accent,'center','bold')
      ctx.restore()
    }
  }
}
function selectionHint(g,me) {
  if (pendingDiscard || g.mode===2 || selectedTileId==null || g.turn!==me.seat || g.phase!=='play') return ''
  const key=[g.roomId,g.version,g.discardCount,selectedTileId,me.hand.map(t=>t.id)].join('/')
  if (key!==waitKey) {
    waitKey=key
    waitInfo=Table.analyze(g,me,me.hand.filter(t=>t.id!==selectedTileId))
  }
  if (!waitInfo.waits.length) return '打出后 '+waitInfo.sh+' 向听'
  const details=waitInfo.rows.map(r=>tileName(r.t)+'×'+r.left)
  return '听 '+(details.length>4 ? details.length+'种' : details.join(' '))+' · 未见 '+waitInfo.left+' 张'
}
function drawGameplay() {
  if (flight) {
    flight.progress = (Date.now()-flight.at)/155
    flight.to=null
    if (flight.progress >= 1) flight=null
  }
  let g = gameState
  if (g && pendingDiscard && pendingDiscard.version === g.version) {
    const me = meOf(g)
    const key = g.mode === 2 ? 'queue' : 'hand'
    const tile = me[key].find(t => t.id === pendingDiscard.id)
    if (tile) {
      const next = Object.assign({}, me, { [key]: me[key].filter(t => t !== tile),
        discards: me.discards.concat(tile), drawnId: null })
      g = Object.assign({}, g, { turn: -1, players: g.players.map(p => p === me ? next : p) })
    }
  }
  panelX = 0
  regions = []
  handRects = []
  drawFelt()
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'
  ctx.lineWidth = 6
  roundRect(6, 6, GW - 12, GH - 12, 18)
  ctx.stroke()

  // 顶部信息条
  ctx.fillStyle = 'rgba(0,0,0,0.35)'
  ctx.fillRect(0, 0, GW, 0)
  const voting = room && room.dissolveVote && room.dissolveVote.status==='open'
  button(6,6,56,31,g && g.status==='end'?'首页':voting?'投票':'菜单',()=>{ if (g && g.status!=='end') overlay='menu'; else goHome() },{size:13,fg:voting?C.accent:C.text})
  if(g && g.phase!=='end') {
    button(66,6,56,31,'番型',()=>{overlay='guide'},{size:13,fg:C.accent})
    if(g.phase!=='build') button(126,6,56,31,'牌河',()=>{overlay='river'},{size:13})
  }
  if (!g) {
    drawText(gameError ? '牌局加载失败' : '正在加载对局…', GW / 2, GH / 2 - 14, 16, gameError ? C.danger : C.sub, 'center')
    if (gameError) {
      drawText(gameError, GW / 2, GH / 2 + 14, 12, C.sub, 'center')
      button(GW / 2 - 60, GH / 2 + 36, 120, 32, '重试', () => { gameError = ''; refreshGame() }, { bg: C.card2, size: 13 })
    }
    return
  }
  const L = layout()
  const me = meOf(g)
  if (!me) {
    drawText('你不在这场对局中', GW / 2, GH / 2, 16, C.sub, 'center')
    return
  }
  clockCue(g, me)
  // 回合切换时清掉上一轮的选牌/立直状态
  const ctxKey = [g.phase, g.turn, g.round && g.round.kyoku, g.discardCount, g.lastDiscard && g.lastDiscard.tile && g.lastDiscard.tile.id].join('|')
  if (ctxKey !== lastCtxKey) {
    lastCtxKey = ctxKey
    selectedTileId = null
    riichiMode = false
  }
  const selected = (g.mode===2 ? me.queue : me.hand).find(t=>t.id===(drag ? drag.tileId : selectedTileId))
  focusType = selected ? selected.t : null
  if (g.phase !== 'build' && g.phase !== 'end') drawCenter(g, L)
  // 各家
  if (g.phase !== 'build' && g.phase !== 'end') {
    g.players.forEach(p => {
      const pos = posOf(g, p.seat)
      if (pos !== 'me') drawOpponent(g, p.seat, pos, L)
      if (g.phase !== 'end') drawRiver(g, p.seat, pos, L)
    })
  }
  if (g.phase !== 'build' && g.phase !== 'end' && (g.phase !== 'call' || !me.options)) drawNamePlate(6, GH - L.th - 6 - 40, 110, me, g)
  if (g.phase === 'build') {
    drawBuild(g, L, me)
  } else if (g.phase === 'end') {
    handRects = []
    drawResult(g, L)
  } else {
    drawMyArea(g, L, me)
    drawActionButtons(g, L, me)
    // 状态提示
    const myTurn = g.phase === 'play' && g.turn === me.seat
    const advice = selectionHint(g,me)
    const tip = pendingDiscard ? '正在提交出牌…' : g.phase === 'call'
      ? (me.passed ? '已跳过，等待其他玩家…' : (me.options ? '可以选择：' + (me.options.ron ? '荣和 ' : '') + (me.options.pon ? '碰 ' : '') + (me.options.chi && me.options.chi.length ? '吃 ' : '') + (me.options.kan ? '杠' : '') : '等待其他玩家表态…'))
      : (myTurn ? (g.mode === 2 ? '轮到你：点选待打牌打出' : (me.riichi ? '立直中：只能打出摸到的牌' : '轮到你：点选两次或向上拖动手牌打出')) : '等待 ' + POS_NAME[posOf(g, g.turn)] + ' 打牌…')
    if (g.mode === 2) {
      // 十七步：中央信息框左侧显示状态，右侧显示待打牌（可任选一张打出）
      fitText(tip, L.cx - 100, L.cy, 190, 13, myTurn ? C.accent : C.sub, 'right')
      if (me.furiten) drawText('振听', L.cx - 100, L.cy + 22, 12, C.danger, 'right', 'bold')
      if (g.phase === 'play') {
        const q = me.queue || []
        const qw = Math.floor(Math.min(L.tw * 0.66, (GW / 2 - 114) / 9 - 2))
        const qh = Math.floor(qw / 0.7)
        const perRow = 9
        const qx = L.cx + 100
        const qy0 = L.cy - qh - 10
        drawText('待打 ' + q.length + ' 张', qx, qy0 - 12, 11, C.sub, 'left')
        q.forEach((t, i) => {
          const x = qx + (i % perRow) * (qw + 2)
          const y = qy0 + Math.floor(i / perRow) * (qh + 8)
          const raised = selectedTileId === t.id ? 12 : 0
          const dragging = drag && drag.moved && drag.tileId === t.id
          if (!dragging) drawTileFace(x, y - raised, qw, qh, t.t, t.red, 0, { highlight: raised > 0 })
          handRects.push({ id: t.id, x, y: y - 12, w: qw, h: qh + 12, queue: true })
        })
        if (!q.length && myTurn) drawText('没有可打的牌了', qx, qy0 + qh / 2, 12, C.danger, 'left')
      }
    } else {
      if (advice) {
        ctx.fillStyle='#102433'
        roundRect(L.cx-145,48,290,32,10);ctx.fill()
        fitText(advice,L.cx,64,278,14,C.accent,'center','bold')
      } else fitText(tip, L.cx, GH - L.th - 17, 300, 12, myTurn ? C.accent : C.sub, 'center')
      if (me.furiten) drawText('振听', GW - 160, GH - L.th - 17, 12, C.danger, 'right', 'bold')
    }
  }
  if (g.phase==='play' || g.phase==='call') {
    const network=wx.previewOnly===true?'模拟':gameFailCount?'重连':latency==null?'连接中':latency+' ms'
    drawText(network,GW-60,44,10,gameFailCount || latency>650?C.danger:'#c1e6da','center')
  }
  if (gameFailCount >= 2) {
    button(GW - 158, 38, 146, 32, '连接中断 · 点击重试', refreshGame, { bg: C.danger, fg: C.bg, size: 13 })
  } else if (g.autoDeadline && (g.phase === 'play' || g.phase === 'call')) {
    const seconds = Math.max(0, Math.ceil((g.autoDeadline - Date.now()) / 1000))
    const color = seconds <= 3 ? C.danger : C.accent
    ctx.fillStyle = C.bg
    roundRect(GW - 110, 7, 100, 29, 9)
    ctx.fill()
    drawText((g.phase === 'call' ? '响应 ' : '托管前 ') + seconds + ' s', GW - 60, 21, 13, color, 'center', 'bold')
  }
  // 事件提示
  const lt = logText(g)
  if (lt && lt !== lastLogText) {
    lastLogText = lt
    if (!/新的一局|组牌完成/.test(lt)) showToast(lt)
  }
  if (!effect && selectedTileId==null && g.phase !== 'end' && g.phase !== 'build' && toast.text && Date.now() < toast.until) {
    ctx.fillStyle = 'rgba(0,0,0,0.6)'
    roundRect(L.cx - 150, 60, 300, 28, 14)
    ctx.fill()
    drawText(toast.text, L.cx, 74, 13, C.text, 'center')
  }
  if (g.phase==='play' || g.phase==='call') drawMotion(g)
  if (overlay && (g.status !== 'end' || overlay==='review')) drawOverlay(g)
}

// ---------- 触摸 ----------

function hitHand(x, y) {
  for (let i = handRects.length - 1; i >= 0; i--) {
    const r = handRects[i]
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return r
  }
  return null
}

let press = null
function cancelGesture() { press = null; drag = null; buildDrag = null }
if (wx.onTouchCancel) wx.onTouchCancel(cancelGesture)
if (wx.onHide) wx.onHide(()=>{ visible=false; cancelGesture() })
wx.onTouchStart(e => {
  unlock()
  cancelGesture()
  const t = e.changedTouches && e.changedTouches[0]
  if (!t || inputState) return
  lastTouchY = t.clientY
  if (!overlay && screen === 'gameplay' && gameState && gameState.phase === 'build' && !busy && !meOf(gameState).buildDone) {
    const hit = buildHit(t)
    if (hit) { buildDrag = {id:hit.id, x:t.clientX, y:t.clientY, ox:t.clientX, oy:t.clientY}; return }
  }
  if (!overlay && !busy && screen === 'gameplay' && gameState && gameState.phase === 'play') {
    const r = hitHand(t.clientX, t.clientY)
    if (r) {
      const me = meOf(gameState)
      const myTurn = gameState.turn === me.seat
      const isNext = r.queue ? true : (gameState.mode === 2 ? false : true)
      const allowed = myTurn && isNext && !(me.riichi && !r.queue && r.id !== me.drawnId)
      drag = { version: gameState.version, tileId: r.id, startX: t.clientX, startY: t.clientY, x: t.clientX, y: t.clientY, dx: t.clientX - r.x, dy: t.clientY - r.y, moved: false, allowed }
      return
    }
  }
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i]
    if (t.clientX >= r.x && t.clientX <= r.x + r.w && t.clientY >= r.y && t.clientY <= r.y + r.h) {
      press = { r, x: t.clientX, y: t.clientY, screen, version: gameState && gameState.version }
      return
    }
  }
})

wx.onTouchMove(e => {
  dirty=true
  const t = e.changedTouches && e.changedTouches[0]
  if (!t) return
  if (buildDrag) {
    const over=buildHit(t)
    buildDrag.target=over ? over.id : null
    buildDrag.x=t.clientX
    buildDrag.y=t.clientY
    if (Math.hypot(buildDrag.ox-t.clientX,buildDrag.oy-t.clientY)>6) buildDrag.moved=true
    return
  }
  if (drag) {
    drag.x = t.clientX
    drag.y = t.clientY
    if (Math.abs(t.clientX - drag.startX) > 8 || Math.abs(t.clientY - drag.startY) > 8) drag.moved = true
    return
  }
  if (press && Math.hypot(t.clientX - press.x, t.clientY - press.y) > 8) press = null
  if (maxScroll <= 0) return
  const dy = t.clientY - lastTouchY
  lastTouchY = t.clientY
  scrollY = Math.max(0, Math.min(maxScroll, scrollY - dy))
})

wx.onTouchEnd(e => {
  dirty=true
  if(buildDrag) {
    const d=buildDrag, t=e.changedTouches && e.changedTouches[0]
    buildDrag=null
    if (!t || !gameState || gameState.phase!=='build' || meOf(gameState).buildDone) return
    const hit=buildHit(t)
    moveBuild(d.id,d.moved?t.clientY>=trayY:!buildSelection.includes(d.id),d.moved&&hit?hit.id:null)
    return
  }
  if (press) {
    const tap = press
    press = null
    const t = e.changedTouches && e.changedTouches[0]
    if (t && tap.screen === screen && (screen !== 'gameplay' || tap.version === (gameState && gameState.version)) &&
        Math.hypot(t.clientX - tap.x, t.clientY - tap.y) <= 8) tap.r.onClick()
    return
  }
  if (!drag) return
  const d = drag
  drag = null
  if (d.version !== (gameState && gameState.version)) return
  const me = gameState ? meOf(gameState) : null
  if (!me) return
  if (!prefs.sort && gameState.mode !== 2 && d.moved && Math.abs(d.y-d.startY)<36) {
    const target = hitHand(d.x,d.y)
    if (target && target.id !== d.tileId && target.id !== me.drawnId && d.tileId !== me.drawnId) {
      const at = handOrder.indexOf(target.id)
      handOrder.splice(handOrder.indexOf(d.tileId),1)
      handOrder.splice(at,0,d.tileId)
    }
    return
  }
  if (!d.allowed) {
    selectedTileId = !d.moved && d.tileId!==selectedTileId ? d.tileId : null
    return
  }
  const dy = d.y - d.startY
  if (d.moved && dy < -40) {
    selectedTileId = null
    gameAction({ action: 'discard', tileId: d.tileId, riichi: gameState.mode !== 2 && riichiMode && !!me.canRiichi })
    return
  }
  if (!d.moved) {
    if (selectedTileId === d.tileId) {
      selectedTileId = null
      gameAction({ action: 'discard', tileId: d.tileId, riichi: gameState.mode !== 2 && riichiMode && !!me.canRiichi })
    } else {
      selectedTileId = d.tileId
    }
  }
})

// ---------- 渲染 ----------

function drawInputModal() {
  if (!inputState) return
  ctx.fillStyle = 'rgba(0,0,0,0.55)'
  ctx.fillRect(0, 0, GW, GH)
  ctx.fillStyle = C.card
  roundRect(GW / 2 - 200, GH / 2 - 60, 400, 120, 14)
  ctx.fill()
  drawText(inputState.title || '', GW / 2, GH / 2 - 32, 17, C.text, 'center', 'bold')
  drawText(inputState.value || '', GW / 2, GH / 2 + 4, 18, C.accent, 'center')
  drawText('在键盘输入，点「完成」确认', GW / 2, GH / 2 + 38, 12, C.sub, 'center')
}

function render() {
  regions = []
  handRects = []
  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, GW, GH)

  if (screen === 'home') drawHome()
  else if (screen === 'create') drawCreate()
  else if (screen === 'room') drawRoom()
  else if (screen === 'gameplay') drawGameplay()
  else if (screen === 'yaku') drawYakuList()
  else if (screen === 'yakuDetail') drawYakuDetail()
  else if (screen === 'assistant') drawAssistant()

  // 拖动中的牌
  if (drag && drag.moved && gameState) {
    const me = meOf(gameState)
    let tile = (me.hand || []).find(t => t.id === drag.tileId)
    if (!tile) tile = (me.queue || []).find(t => t.id === drag.tileId)
    const L = layout()
    if (tile) drawTileFace(drag.x - drag.dx, drag.y - drag.dy - 14, L.tw, L.th, tile.t, tile.red, 0, { highlight: true })
  }

  drawInputModal()
  raf(frame)
}

// 触摸和短动画每帧绘制。静止时只更新时钟，减少移动端持续重绘。
let lastFrame=0, lastScreen='', lastVersion=-1, lastOverlay=null
let dirty=true
function frame() {
  const now=Date.now()
  const version=gameState && gameState.version
  const active=dirty || drag || buildDrag || flight || effect || press || now-revealAt<600 ||
    lastScreen!==screen || lastVersion!==version || lastOverlay!==overlay
  if (!visible || !active && now-lastFrame<100) return raf(frame)
  lastFrame=now
  lastScreen=screen
  lastVersion=version
  lastOverlay=overlay
  dirty=false
  render()
}

// 回前台立即拉取最新状态，缩短掉线后的恢复时间
try {
  if (wx.onShow) {
    wx.onShow(() => {
      visible = true
      if (screen === 'gameplay' && gamePollAlive) refreshGame()
      else if (screen === 'room' && room && roomPollAlive) {
        roomFailCount = 0
        if (pollTimer) clearTimeout(pollTimer)
        roomPollLoop(room.roomId)
      }
    })
  }
} catch (err) {}

initCloud().then(() => {
  statusText = wx.previewOnly ? '离线预览 · 模拟牌局' : state.localMode ? '本地演示模式（对局需开通云开发）' : '云开发已连接'
  // 分享房间号优先走手动加入；否则尝试回到上次未退出的房间/牌局
  if (!pendingRoomNo) {
    const last = readLastRoom()
    if (last && last.roomId) enterRoom(last.roomId, '', { autoGame: true })
  }
}).catch(err => {
  const msg = err && (err.errMsg || err.message) ? String(err.errMsg || err.message) : '云开发未就绪'
  statusText = msg.slice(0, 40)
})

render()
