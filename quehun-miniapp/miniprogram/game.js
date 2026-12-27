// 雀魂对局助手 · 微信小游戏版（横屏牌桌）
// canvas 手绘 UI：真实牌面、拖动打牌、四方座位、河牌、副露来源、中央场风/局数/宝牌
const { state, getProfile, saveNickname, callRoom, callGame, initCloud, ensureOpenid, watchGameView } = require('./utils/game-cloud')
const { OPTIONS, defaultsFor, MODE_LABEL, settingsLabels, minHanLabel, labelOf } = require('./utils/settings')
const { modes, guide } = require('./utils/mode-help')
const {formats,tips,toggle:toggleSkill}=require('./utils/loadout')
const { YAKU, hanText } = require('./utils/yaku')
const M = require('./utils/mahjong')
const Table = require('./utils/table')
const Coach = require('./utils/coach')
const History = require('./utils/history')
const Replay = require('./utils/replay')
const Controls = require('./utils/controls')
const Suggest = require('./utils/suggest')
const { prefs, cue, toggle, unlock, report, stopVoice, voices, chooseVoice, audition } = require('./utils/feedback')
const { drawFace } = require('./utils/faces')
const { groups, scores } = require('./utils/examples')
const analyzer = require('./utils/analyzer')

const displayDefaults={scale:1,hand:1,river:1,speed:1,confirm:false,back:0,face:0,muteChat:false}
const display={...displayDefaults,...readLocal('que_display_v10')}
const canvas = wx.createCanvas()
const ctx = canvas.getContext('2d')
let view, GW, GH, resizeTimer
function readWindow(size) {
  let info,menu
  try { if(wx.getWindowInfo) info=wx.getWindowInfo() } catch (_) {}
  if(!info || !info.windowWidth || !info.windowHeight) info=wx.getSystemInfoSync()
  if(size && size.windowWidth>0 && size.windowHeight>0){
    info=Object.assign({},info,{windowWidth:size.windowWidth,windowHeight:size.windowHeight})
  }
  try { if(wx.getMenuButtonBoundingClientRect) menu=wx.getMenuButtonBoundingClientRect() } catch (_) {}
  const next=Controls.viewport(info,menu,display.scale)
  next.dpr=info.pixelRatio>0?info.pixelRatio:1
  return next
}
function fitWindow(size,force=false) {
  const next=readWindow(size)
  if(!force && view && Object.keys(next).every(k=>next[k]===view[k]))return
  if(view){
    cancelGesture()
    flight=null
    regions=[]
    handRects=[]
    buildRects=[]
    cloth=feltPattern=null
    feltTried=false
    porcelain.clear()
    dirty=true
  }
  view=next
  GW=view.width
  GH=view.height
  canvas.width=Math.round(view.windowWidth*view.dpr)
  canvas.height=Math.round(view.windowHeight*view.dpr)
  // 窗口变化时重新建立物理像素到逻辑坐标的唯一变换，触点使用其逆变换。
  if(typeof ctx.setTransform==='function')ctx.setTransform(1,0,0,1,0,0)
  ctx.scale(canvas.width/view.windowWidth,canvas.height/view.windowHeight)
  ctx.translate(view.left,view.top)
  ctx.scale(view.scale,view.scale)
}
function reflow(event,force=false) {
  const size=event && (event.size||event)
  fitWindow(size,force)
  clearTimeout(resizeTimer)
  // 微信有时在尺寸事件后才刷新安全区与胶囊位置。
  resizeTimer=setTimeout(()=>fitWindow(size),180)
}
function fillWindow() {
  ctx.fillRect(-view.left/view.scale-1,-view.top/view.scale-1,
    view.windowWidth/view.scale+2,view.windowHeight/view.scale+2)
}
fitWindow()
function touchPoint(e) {
  const t=(e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0])
  if(t)return {clientX:(t.clientX-view.left)/view.scale,clientY:(t.clientY-view.top)/view.scale}
}
const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : cb => setTimeout(cb, 16)

const C = {
  bg: '#0c1c2a',
  felt: '#12635c',
  feltDark: '#09383b',
  header: '#102733',
  card: '#153540',
  card2: '#20505a',
  line: '#426168',
  text: '#fff9eb',
  sub: '#aac6cc',
  accent: '#ffda8b',
  mint: '#84ebca',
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

function readLocal(key) { try { return wx.getStorageSync(key) } catch (_) {} }
function remember(key,value) { try { wx.setStorageSync(key,value) } catch (_) {} }
function loadSettings(mode) {
  const settings=Object.assign(defaultsFor(typeof mode==='string'?4:mode),readLocal('que_settings_'+mode)||{})
  settings.washizu=mode==='washizu'
  settings.skill=mode==='skill'
  if(settings.skill){
    settings.rounds='south'
    settings.economy=settings.economy==='B'?'B':'A'
    if(!['free','arena'].includes(settings.format))settings.format='classic'
    if(!readLocal('que_settings_skill'))settings.thinkTime=30
  }
  return settings
}
function modeName(r) {
  if(r.skill || r.settings?.skill)return '技能麻将'
  return r.washizu || (r.settings && r.settings.washizu) ? '瓦西子麻将' : MODE_LABEL[r.mode]
}
function moveStamp(g) { return g && (g.moveVersion==null ? g.version : g.moveVersion) }
const savedMode=readLocal('que_mode')
let createMode=[2,3,4,'washizu','skill'].includes(savedMode)?savedMode:4
let createSettings=loadSettings(createMode)
let previousNudge=0, lastAuto='', reconnecting=false, pollEpoch=0
let flags={win:false,skip:false,cut:false,safe:false}
function autoPlay() {
  if(!visible || busy || !gamePollAlive || !gameState || reconnecting || wx.previewOnly===true) return
  const g=gameState, action=Controls.automatic(g,meOf(g),flags)
  if(!action || meOf(g).delegated || !g.autoDeadline || Controls.clock()>=g.autoDeadline) return
  const key=[session,moveStamp(g),action.action].join('/')
  if(lastAuto===key) return
  lastAuto=key
  gameAction({...action,assisted:true})
}
function signalAway() {
  if(room && state.openid && room.status!=='ended' && !state.localMode)
    callRoom({action:'get',roomId:room.roomId,active:false},true).catch(()=>{})
}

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
  const prior=room
  room = data
  dirty=true
  if(data.status==='waiting' && prior.players.some(p=>p.openid===state.openid) && !data.players.some(p=>p.openid===state.openid))
    return goHome('你已离开等待室')
  if(data.nudge && data.nudge.at>previousNudge && data.nudge.target===state.openid && Controls.clock()-data.nudge.at<10000) {
    previousNudge=data.nudge.at
    cue('call',true)
    wx.showToast({title:'房主提醒你准备',icon:'none'})
  }
  if(prior.dissolveVote && prior.dissolveVote.status==='open' && data.dissolveVote && ['expired','rejected'].includes(data.dissolveVote.status))
    wx.showToast({title:data.dissolveVote.status==='expired'?'投票超时，继续对局':'投票未通过',icon:'none'})
  if (data.status === 'ended') {
    if (data.endedReason !== 'finished') goHome(data.endedReason==='confirmation'?'结算等待超过 2 分钟，房间已解散':data.endedReason === 'idle' ? '10 分钟无人操作，房间已解散' : '房间已解散')
    else clearLastRoom()
    return
  }
  if(screen==='gameplay' && data.version>prior.version && data.status==='playing' && data.chat?.at===prior.chat?.at)refreshGame()
  handleRoomVote(data, false)
  if (screen === 'room' && data.status === 'playing' && data.players.some(p => p.openid === state.openid)) enterGame()
}
let netDown=false, resumeTimer=null, pendingRoom=null, entryId=0, roomEpoch=0
let retryGameWatch=0, retryRoomWatch=0, roomLive=false, linkEpoch=0
function watchRoom(id) {
  if (roomWatch || !state.openid || !wx.cloud || !wx.cloud.database || state.localMode ||
      Date.now()<retryRoomWatch || !room || !room.players.some(p=>p.openid===state.openid)) return
  const epoch=linkEpoch
  let failed=false, watcher=null
  const lost=()=>{
    if(failed || epoch!==linkEpoch)return
    failed=true
    try{if(watcher)watcher.close()}catch(_){}
    roomWatch=null
    roomLive=false
    retryRoomWatch=Date.now()+8000
  }
  try {
    watcher=wx.cloud.database().collection('gameViews').doc('r_'+id+'_'+state.openid).watch({
      onChange:snap=>{
        const doc=snap.docs && snap.docs[0]
        if(failed || epoch!==linkEpoch || !visible || netDown || !doc || doc.openid!==state.openid || doc.roomId!==id || !doc.view)return
        roomLive=true
        acceptRoom(doc.view)
      },onError:lost
    })
    if(failed)watcher.close()
    else roomWatch=watcher
  } catch (_) { lost() }
}

function screenLight(on) {
  if(typeof wx.setKeepScreenOn!=='function')return
  try {
    const task=wx.setKeepScreenOn({keepScreenOn:on,fail:()=>{}})
    if(task && task.catch)task.catch(()=>{})
  } catch (_) {}
}
function closeLinks(){
  linkEpoch++
  for(const watcher of [gameWatcher,roomWatch]){
    try{if(watcher)watcher.close()}catch(_){}
  }
  gameWatcher=roomWatch=null
  gamePushReady=roomLive=false
  retryGameWatch=retryRoomWatch=0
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
let turnStarted = 0, riverAt=0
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
  if (before && moveStamp(before) !== moveStamp(g) && !(before.phase==='build' && g.phase==='build' && !me.buildDone)) cancelGesture()
  // 重连只显示当前牌面，不补播离线期间的声音。
  const live=before && !reconnecting && visible
  if(live) report(before,g)
  if (g.phase==='end') {
    if (!before || before.phase!=='end') {
      reviewPage=0
      effect=flight=null
      revealAt=live && prefs.motion ? Date.now() : 0
      handOrder=[]
      if(live) cue(g.result && g.result.type==='ryuukyoku'?'end':g.result && g.result.type,true)
    }
    return
  }
  const now=Date.now()
  const prev=before && meOf(before)
  const draw=myTurn && (!prev || before.turn!==g.turn || before.phase!==g.phase || prev.drawnId!==me.drawnId)
  if(draw)turnStarted=now
  if(!live)return
  const discarded=g.discardCount>before.discardCount
  if(discarded && g.recentSeat!==me.seat){
    if(prefs.motion)riverAt=now
    cue('drop')
  }
  const last=(g.log||[]).slice().reverse().find(e=>['discard','call','kan','deal'].includes(e.type))
  const changedMeld=g.players.some((p,i)=>p.melds.length!==before.players[i].melds.length) ||
    g.doraIndicators.length>before.doraIndicators.length
  const sound=last && last.riichi && discarded ? 'riichi' : changedMeld ?
    (last && last.type==='call'?last.kind:last && last.type==='kan'?'kan':'') : ''
  if(sound){
    effect={at:now,title:({chi:'吃',pon:'碰',kan:'杠',riichi:'立直'})[sound],seat:last.seat}
    cue(sound,draw)
  }else if(draw || g.phase==='call' && me.options && !(prev && prev.options)) cue('draw',true)
}
function clockCue(g, me) {
  const deadline = g.phase==='build' ? g.buildDeadline : g.autoDeadline
  const active = g.phase==='play' && g.turn===me.seat || g.phase==='call' && me.options || g.phase==='build' && !me.buildDone
  const left = Math.ceil((deadline-Controls.clock())/1000)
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
function inviteRoom(query){
  const no=String(query && query.roomNo || '')
  if(!/^\d{6}$/.test(no) || (screen==='gameplay' || screen==='room') && room && String(room.roomNo)===no)return
  pendingRoomNo=no
  if(screen!=='home')wx.showToast({title:'收到邀请，回首页可加入',icon:'none'})
}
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

const uiFont='px "PingFang SC", "Microsoft YaHei", sans-serif'
function drawText(text, x, y, size, color, align, weight) {
  ctx.font = (weight ? weight + ' ' : '') + size + uiFont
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
  fitText(text, x + w / 2, y + h / 2, w-6, opts.size || 16, opts.fg || C.text, 'center', opts.weight)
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
  ctx.font = (weight ? weight + ' ' : '') + s + uiFont
  while (s > 9 && ctx.measureText(String(text)).width > maxW) {
    s -= 1
    ctx.font = (weight ? weight + ' ' : '') + s + uiFont
  }
  let clipped = String(text)
  if(ctx.measureText(clipped).width>maxW){
    const glyphs=Array.from(clipped)
    do {glyphs.pop();clipped=glyphs.join('')+'…'} while(glyphs.length && ctx.measureText(clipped).width>maxW)
  }
  drawText(clipped, x, y, s, color, align, weight)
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
  ctx.fillStyle = ['#bd9858','#6991a5','#bc5252'][display.face]
  roundRect(0, 3, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.fillStyle = C.tileEdge
  roundRect(0, 1, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  ctx.fillStyle = display.face===1?'#e4f5ff':display.face===2?'#fffdfb':ivory(h)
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
  ctx.fillStyle = [C.back,'#294c8b','#8a2d47'][display.back]
  roundRect(0, 0, w, h, Math.max(2, w * 0.12))
  ctx.fill()
  const inset=['#7fd3ad','#a8dcff','#ffb3bb'][display.back]
  ctx.strokeStyle = inset
  ctx.lineWidth = 1
  roundRect(w * 0.14, h * 0.12, w * 0.72, h * 0.72, 3)
  ctx.stroke()
  ctx.fillStyle = inset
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
  if ((screen==='gameplay')!==(name==='gameplay')) screenLight(name==='gameplay' && visible)
  screen = name
  if(name==='create'){advanced=false;readingMode=null}
  scrollY = 0
  maxScroll = 0
  busy = false
  panelX = 0
}

function stopPolling() {
  closeLinks()
  pendingRoom=null
  roomEpoch++
  entryId++
  roomPollAlive = false
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

function stopGamePolling() {
  stopVoice()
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
  if(data.phase==='end' && data.replay && (gameState?.recordNo!==data.recordNo || data.status!==gameState?.status)){
    try{History.archive(wx,state.openid,data)}catch(_){
      wx.showToast({title:'本机牌谱保存失败',icon:'none'})
    }
  }
  if(data.phase==='call' && gameState?.phase==='call' && !meOf(data).options && meOf(gameState).options)cancelGesture()
  if (gameState && (gameState.phase !== data.phase || gameState.turn !== data.turn)) {
    const reading=(overlay==='rules' || overlay==='skills' && !skillDraft) && data.phase!=='end' && !meOf(data).options && !(data.phase==='play' && data.turn===data.meSeat)
    if(!reading && (overlay!=='menu' || data.phase==='end'))overlay=null
    if (data.phase === 'build') buildSelection = []
  }
  if(overlay==='skills' && (data.phase==='end'||skillDraft && data.version!==gameState?.version))overlay=null
  if(data.version!==gameState?.version)skillDraft=null
  if (data.status==='end' && gameState && gameState.status!=='end') overlay=null
  if(overlay==='coach' && data.version!==gameState?.version)overlay=null
  if (pendingDiscard && moveStamp(data) !== pendingDiscard.version) pendingDiscard = null
  if(reconnecting && gameState)showToast('连接已恢复')
  dirty=true
  observeTable(gameState,data)
  gameState = data
  if (deadlineTimer) clearTimeout(deadlineTimer)
  const due = data.phase==='end' ? data.nextDeadline : data.phase === 'build' ? data.buildDeadline : data.syncDeadline||data.autoDeadline
  if (due && data.status === 'playing') {
    const id = gameRoomId
    deadlineTimer = setTimeout(() => {
      if (!visible || gameRoomId!==id || !gamePollAlive || busy) return
      // 请求可能在截止前发出。若它没有带来新版本，再检查一次到期动作。
      const active=fetching
      refreshGame().then(()=>{
        if(active && visible && gamePollAlive && !busy && gameRoomId===id &&
          !reconnecting && gameState===data) refreshGame()
      })
    }, Math.max(180, due - Controls.clock() + 35))
  }
  gameError = ''
  gameFailCount = 0
  reconnecting=false
  if (data.status==='end') {
    closeLinks()
    screenLight(false)
    if (data.result && data.result.final) rememberScore(data)
  }
  if (data.phase!=='build' || meOf(data).buildDone) clearDraft(data.roomId)
  autoPlay()
}

// 对局中快速兜底，失败时退避
function gamePollDelay() {
  if (gameFailCount) {
    return Math.min(5000, Math.round(1500 * Math.pow(1.6, Math.min(gameFailCount, 5))))
  }
  return gameState && gameState.status === 'end' ? 15000 : gamePushReady ? 2500 : 750
}

function showToast(text) {
  toast = { text, until: Date.now() + 2200 }
}

let fetching=null
function refreshGame() {
  if(fetching && fetching.session===session && fetching.id===gameRoomId)return fetching.promise
  const request={session,id:gameRoomId}
  fetching=request
  request.promise=fetchGame().finally(()=>{if(fetching===request)fetching=null})
  return request.promise
}
function fetchGame() {
  if (!visible || netDown || !gameRoomId) return Promise.resolve()
  const prior=gameState
  const token = session
  const start = Date.now()
  return callGame({ action: gameState ? 'get' : 'init', roomId: gameRoomId,...(gameState && !reconnecting?{knownVersion:gameState.version}:{}) }, true).then(data => {
    if (token === session) {
      trackLatency(start)
      if(data && data.unchanged){
        gameFailCount=0
        reconnecting=false
        return
      }
      applyPushedView(data)
    }
  }).catch(err => {
    if (token !== session) return
    if(prior!==gameState)return
    reconnecting=true
    gameFailCount++
    dirty=true
    if(gameFailCount===2)closeLinks()
    const msg = err && err.message ? String(err.message) : ''
    if (/房间不存在|房间已关闭|对局不存在|你不在该对局中/.test(msg)) return goHome('房间已关闭')
    // 已有牌面时不清空，仅累计失败，轮询退避，避免掉线瞬间白屏
    if (!gameState) gameError = msg || '牌局加载失败，请确认 game 云函数已部署'
  })
}

function gamePollLoop() {
  if (!gamePollAlive || !visible || netDown || gameState && gameState.status==='end') return
  watchRoom(gameRoomId)
  watchTable()
  const token=session, epoch=++pollEpoch
  if (gamePollTimer) clearTimeout(gamePollTimer)
  if (++gameSyncTick%(roomLive && gamePushReady?3:2)===0 || !gameState || room && room.dissolveVote && room.dissolveVote.status==='open') syncRoomVote()
  refreshGame().then(()=>{
    if (!gamePollAlive || !visible || token!==session || epoch!==pollEpoch) return
    gamePollTimer=setTimeout(gamePollLoop,gamePollDelay())
  })
}

function startGamePolling(resuming=false) {
  if(!resuming) session++
  gamePollAlive = true
  watchRoom(gameRoomId)
  gameSyncTick = 0
  if (gamePollTimer) clearTimeout(gamePollTimer)
  gamePollLoop()
}

function watchTable(){
  if(gameWatcher || !state.openid || typeof watchGameView!=='function' || Date.now()<retryGameWatch)return
  const token=session, epoch=linkEpoch
  const active=()=>epoch===linkEpoch && token===session && visible && !netDown
  gameWatcher=watchGameView(gameRoomId,state.openid,data=>{
    if (!active())return
    gamePushReady=true
    applyPushedView(data)
  },()=>{
    if(!active())return
    gamePushReady=false
    gameWatcher=null
    retryGameWatch=Date.now()+6000
    clearTimeout(gamePollTimer)
    gamePollTimer=setTimeout(gamePollLoop,240)
  })
  if(!gameWatcher)retryGameWatch=Date.now()+6000
}

function enterGame() {
  if (!room || screen === 'gameplay') return
  gameRoomId = room.roomId
  flags={win:false,skip:false,cut:false,safe:false}
  reconnecting=false
  gameState = null
  buildKey=''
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

let confirming=false, submitting='', errorUntil=0
async function gameAction(data,silent) {
  if(confirming)return null
  const g=gameState, me=g && meOf(g)
  if(me && me.delegated && !['delegate','next','message'].includes(data.action)){
    wx.showToast({title:'请先取消托管',icon:'none'})
    return null
  }
  if(display.confirm && g && !data.assisted && !data.confirmed){
    const label=data.riichi?'立直':me.options?.ron && (data.action==='pass'||data.action==='call' && data.type!=='ron')?'放弃荣和':
      ['ankan','kakan'].includes(data.action)||data.type==='kan'?'杠牌':data.action==='north'?'拔北':''
    if(label){
      confirming=true
      const id=session,stamp=moveStamp(g)
      const yes=await confirmModal('确认'+label,'倒计时继续。确定要'+label+'吗？','确定','取消')
      confirming=false
      if(!yes || id!==session || stamp!==moveStamp(gameState))return null
    }
  }
  if (busy || !gameState || gameState.status === 'end' || reconnecting || netDown) return Promise.resolve(null)
  const token = session
  const start = Date.now()
  if (data.action === 'discard') {
    const me = meOf(gameState)
    const tiles = gameState.mode === 2 ? me.queue : me.hand
    const tile = tiles.find(t=>t.id===data.tileId)
    if (!tile) return Promise.resolve(null)
    if (gameState.settings.washizu && orderJob?.session===session && orderJob.stamp===moveStamp(gameState))
      data.handOrder=orderJob.ids.slice()
    if (data.riichi && !M.isTenpai(tiles.filter(t=>t!==tile),me.melds,gameState.mode)) {
      wx.showToast({ title:'打出后未听牌，请换一张',icon:'none' })
      return Promise.resolve(null)
    }
    const from = handRects.find(r=>r.id===data.tileId)
    if (from && prefs.motion) flight = { at:start, from, tile, old:handRects.slice(), index:me.discards.length }
    pendingDiscard = { id: data.tileId, version: moveStamp(gameState), order:data.handOrder }
    cue('drop')
  }
  busy = true
  submitting=data.action
  errorUntil=0
  dirty=true
  return callGame(Object.assign({ roomId: gameRoomId, expectedVersion: gameState && gameState.version }, data), silent).then(result => {
    if (token !== session) return null
    trackLatency(start)
    pendingDiscard = null
    submitting=''
    busy = false
    applyPushedView(result)
    autoPlay()
    return result
  }).catch(() => {
    if (token !== session) return null
    dirty=true
    pendingDiscard = flight = null
    submitting=''
    errorUntil=Date.now()+2300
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
  callRoom({ action: 'voteDissolve', roomId: room.roomId, startedAt:room.dissolveVote.startedAt, agree: !!agree }).then(data => {
    acceptRoom(data)
  }).catch(() => {})
}

function proposeDissolve() {
  if (!room || !room.roomId) return
  const id = room.roomId
  confirmModal('申请解散', '投票限时 30 秒。有人反对即否决，到期时离线未投票者弃权，其余人需同意。通过后全员返回首页。', '发起投票', '再想想').then(ok => {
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
      '\n投票限时 30 秒。有人反对即否决，离线未投票者到期弃权。',
    '同意解散',
    '反对'
  ).then(ok => {
    if (!room || key!==voteKey(room) || ok === null) return // 系统关闭，不代表反对；可通过投票条再次操作
    voteAgree(ok)
  })
}

// 牌局页轮询时低频同步房间投票
function syncRoomVote() {
  if (!gameRoomId) return
  const token=session
  callRoom({ action: 'get', roomId: gameRoomId, active:visible }, true).then(data => {
    if (!data || token!==session) return
    acceptRoom(data)
  }).catch(() => {})
}

// ---------- 首页 / 建房 / 房间（居中面板） ----------

function withPanel(width, draw) {
  const VW = Math.min(GW - 16, Math.max(width, GW*.94))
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

function enterRoom(roomId,roomNo) {
  stopPolling()
  room=null
  roomError=votePromptKey=''
  setScreen('room')
  pendingRoom={roomId:roomId||undefined,roomNo:roomNo||undefined}
  roomFailCount=0
  retryEntry()
}
async function retryEntry(){
  if(!pendingRoom || !visible || screen!=='room')return
  if(netDown){probeOffline();roomError='等待网络恢复…';return}
  const attempt=++entryId
  clearTimeout(pollTimer)
  busy=true
  try {
    const [,data]=await Promise.all([ensureOpenid(),callRoom({action:'get',active:true,rejoin:true,...pendingRoom},true)])
    if(attempt!==entryId || screen!=='room')return
    pendingRoom=null
    busy=false
    roomError=''
    room=data
    if(data.status==='ended')return goHome('房间已关闭')
    const seated=data.players.some(p=>p.openid===state.openid)
    if(seated)saveLastRoom(data)
    if(String(data.roomNo)===pendingRoomNo)pendingRoomNo=''
    if(data.status==='playing')return seated?enterGame():goHome('当前微信账号没有本局座位')
    startPolling(data.roomId)
  } catch(err){
    if(attempt!==entryId)return
    busy=false
    if(/不存在|已结束|已关闭/.test(err.message))return goHome('房间已关闭')
    roomError='正在恢复房间连接…'
    pollTimer=setTimeout(retryEntry,Math.min(7000,700*2**Math.min(4,roomFailCount++)))
  }
}

function roomPollLoop(roomId) {
  if (!roomPollAlive || !visible || netDown) return
  const epoch=++roomEpoch
  watchRoom(roomId)
  callRoom({ action: 'get', active:true, roomId }, true).then(data => {
    if (epoch!==roomEpoch || !roomPollAlive || screen !== 'room' || !room || room.roomId !== roomId) return
    roomError = ''
    roomFailCount = 0
    acceptRoom(data)
  }).catch(() => {
    // 网络抖动：保留当前房间画面，退避重试
    if(epoch===roomEpoch){roomFailCount++;dirty=true}
  }).then(() => {
    if (epoch===roomEpoch && roomPollAlive && visible && room && room.roomId===roomId) {
      const delay = roomFailCount
        ? Math.min(8000, Math.round(3000 * Math.pow(1.5, Math.min(roomFailCount, 5))))
        : roomLive ? 4000 : room.players.length===1 ? 1600 : 650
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
  if (state.localMode && data.action==='start' && room && room.players.some(p=>p.isBot)) {
    wx.showModal({title:'本地演示模式',content:'这里可以试选人机难度。请先连接微信云开发并部署 room 和 game 云函数，再创建房间开局。',showCancel:false})
    return
  }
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

let scoreBook=readLocal('que_recent_scores')||[]
if (!Array.isArray(scoreBook)) scoreBook=[]
function rememberScore(g) {
  if(scoreBook.some(r=>r.id===g.roomId)) return
  const me=meOf(g), rank=g.result.final.find(f=>f.seat===me.seat)
  if(!rank) return
  const date=new Date()
  scoreBook.unshift({id:g.roomId,date:(date.getMonth()+1)+'月'+date.getDate()+'日',mode:g.mode,skill:!!g.settings.skill,washizu:!!g.settings.washizu,score:me.score,rank:rank.rank,points:rank.points})
  scoreBook=scoreBook.slice(0,8)
  remember('que_recent_scores',scoreBook)
}
let bookPage=0,bookTab=0,book=[],friends=[],playback=null
function openBook(){
  book=History.list(wx,state.openid)
  friends=History.stats(book)
  bookPage=0
  bookTab=book.length?0:2
  setScreen('scores')
}
function drawScores(){
  withPanel(670,W=>{
    header('战绩与牌谱','home',W)
    const w=(W-44)/3
    ;['逐局回放','好友统计','最近整场'].forEach((name,i)=>button(14+i*(w+8),62,w,32,name,()=>{
      bookPage=0;bookTab=i
    },{bg:bookTab===i?C.accent:C.card,fg:bookTab===i?C.bg:C.text,size:14}))
    const data=[book,friends,scoreBook][bookTab]
    const count=Math.max(4,Math.floor((GH-170)/36)),pages=Math.max(1,Math.ceil(data.length/count))
    const cols=bookTab===1?[.03,.27,.39,.53,.68,.84]:[.04,.27,.5,.7,.86]
    const heads=[['日期','玩法','小局','结果','回放'],['玩家','局数','和牌率','放铳率','一位率','平均顺位'],['日期','玩法','顺位','点数','顺位分']][bookTab]
    const cells=(items,y,fg)=>items.forEach((v,i)=>fitText(v,cols[i]*W,y,((cols[i+1]||.98)-cols[i])*W-5,13,i===items.length-1?C.accent:fg,'left'))
    cells(heads,112,C.sub)
    if(!data.length)drawText('完成一局后，这里会显示本机记录',W/2,GH/2+22,15,C.sub,'center')
    const pct=(a,b)=>b?(100*a/b).toFixed(1)+'%':'—'
    data.slice(bookPage*count,(bookPage+1)*count).forEach((r,i)=>{
      const y=126+i*36
      ctx.fillStyle=i%2?C.card:C.card2;roundRect(12,y,W-24,33,6);ctx.fill()
      if(bookTab===1)cells([r.name,r.hands,pct(r.won,r.hands),pct(r.lost,r.hands),pct(r.first,r.matches),r.matches?(r.rank/r.matches).toFixed(2):'—'],y+17,C.text)
      else if(bookTab===2)cells([r.date,modeName(r),r.rank+' 位',r.score,r.points],y+17,C.text)
      else{
        const date=new Date(r.at)
        cells([(date.getMonth()+1)+'/'+date.getDate()+'  '+date.getHours()+':'+String(date.getMinutes()).padStart(2,'0'),
          modeName(r),'第 '+r.seq+' 局',r.type==='ryuukyoku'?'流局':r.winner===r.me?'和牌':r.from===r.me?'放铳':'他家和','查看 ›'],y+17,C.text)
        pushRegion(12,y,W-24,33,()=>openReplay(r,History.load(wx,state.openid,r.id)))
      }
    })
    const tip=['本机最近 48 小局 · 点击整行逐步回看','按昵称合并真人 · 一位率和顺位按完场统计','本机最近 8 场 · 含人机对局'][bookTab]
    fitText(tip,16,GH-22,W-199,12,C.sub,'left')
    if(pages>1){
      button(W-168,GH-39,42,33,'‹',()=>{bookPage=(bookPage+pages-1)%pages})
      drawText((bookPage+1)+' / '+pages,W-91,GH-22,13,C.text,'center')
      button(W-58,GH-39,42,33,'›',()=>{bookPage=(bookPage+1)%pages})
    }
  })
}
function openReplay(item,record){
  if(!record?.events?.length)return wx.showToast({title:'本局没有牌谱',icon:'none'})
  playback={item,record,step:0,seat:item.me,queue:item.mode===2}
  if(screen==='gameplay')overlay='replay'
  else setScreen('replay')
}
function replayTiles(list,x,y,width,h){
  if(!list?.length)return
  const w=Math.min(h*.7,width/list.length-1)
  list.forEach((code,i)=>{
    const left=x+i*(w+1)
    if(code==null)drawTileBack(left,y,w,h,0)
    else drawTileFace(left,y,w,h,code%34,code%68>=34,0,{highlight:code>=68})
  })
}
function drawReplay(){
  const {item,record,step}=playback
  const last=record.events.length,f=Replay.frame(record,step,item.me),e=f.event
  const name=seat=>item.players.find(p=>p.seat===seat)?.nick||''
  const win=record.result.winnerSeat
  const actor=e?e.seat:win
  fitText('第 '+item.seq+' 局 · '+(name(actor)||'')+' '+f.label,76,23,129,14,C.accent,'left','bold')
  if(screen==='replay')button(9,7,60,34,'返回',()=>setScreen('scores'),{size:14})
  const code=e?e.tile:record.result.tile
  if(code!==undefined)replayTiles([code],210,5,28,33)
  const rh=Math.min(65,(GH-157)/item.players.length)
  item.players.forEach((p,i)=>{
    const y=47+rh*i
    ctx.fillStyle=p.seat===actor?C.card2:C.card;roundRect(12,y,GW-24,rh-3,7);ctx.fill()
    fitText((p.seat===item.me?'我 · ':'')+p.nick,20,y+rh*.33,82,13,C.text,'left')
    const final=!e && record.result.hands?.find(v=>v.seat===p.seat)
    if(final){handStrip(final,109,y+rh/2-2,GW-137,rh-11);return}
    const river=f.rivers[i]
    drawText('已打 '+river.length,20,y+rh*.72,11,C.sub)
    const mh=Math.min(32,rh-11)
    const meld=f.melds[i].flat()
    const available=GW-135
    const mw=Math.min(available*.4, (mh*.7+1)*meld.length)
    const h=Math.min(mh,(available-mw)/Math.max(1,river.length)*1.33)
    replayTiles(river,109,y+(rh-h)/2-2,available-mw,h)
    replayTiles(meld,GW-19-mw,y+(rh-mh)/2-2,mw,mh)
  })
  const y=GH-104
  const own=playback.seat===item.me
  const showQueue=item.mode===2 && playback.queue
  const tiles=showQueue ? f.queue : f.hands[playback.seat].slice()
  const switchable=item.mode===2 || item.washizu
  if(!showQueue && !item.washizu)tiles.sort((a,b)=>a%34-b%34)
  if(switchable){
    const title=item.mode===2?(showQueue?'待打区':'组牌'):(own?'我':name(playback.seat))
    button(14,y+3,92,36,title.slice(0,5)+' ›',()=>{
      if(item.mode===2)playback.queue=!playback.queue
      else playback.seat=(playback.seat+1)%item.players.length
    },{size:13,fg:C.accent})
  }
  const x=switchable?114:16
  const width=GW-x-(showQueue?16:147)
  replayTiles(tiles,x,y,width,Math.min(42,Math.floor((width/Math.max(tiles.length,1)-1)/.7)))
  if(!showQueue){
    drawText('指示',GW-142,y+20,12,C.sub)
    replayTiles(f.dora,GW-110,y+6,96,27)
  }
  const jump=to=>{playback.step=Math.min(last,Math.max(0,to))}
  const w=(GW-40)/6
  ;[['开局',0],['上一步',step-1],['下一步',step+1],['结算',last]].forEach(([txt,to],i)=>{
    button(14+(i<2?i:i+2)*w,GH-47,w-5,36,txt,()=>jump(to),{size:14,bg:i===2?C.accent:C.card2,fg:i===2?C.bg:C.text})
  })
  drawText((step+1)+' / '+(last+1),GW/2,GH-35,14,C.text,'center','bold')
  fitText(!e?record.result.label||'本局结束':item.washizu?'左下切换明牌视角':item.mode===2?'左下切换组牌 / 待打':'本人视角 · 暗摸不公开',GW/2,GH-18,w*2-6,11,C.sub,'center')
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
    drawText('十七步  /  三人  /  四人  /  瓦西子', cx, GH / 2 + 19, 13, C.sub, 'center')
    const profile = getProfile()
    button(28, GH / 2 + 50, left - 52, 36, '昵称 · ' + Array.from(profile.nickname || '点击设置').slice(0, 8).join(''), () => {
      askText('修改昵称', profile.nickname, '请输入昵称', value => {
        const name = String(value || '').trim()
        if(name)saveNickname(name.slice(0,20)).then(synced=>{
          dirty=true
          wx.showToast({title:synced?'昵称已保存':'昵称仅保存在本机',icon:'none'})
        })
      })
    }, { size: 15 })
    button(28, GH/2+92,left-52,32,'全局语音报牌 · '+(prefs.voice?'开':'关'),()=>toggle('voice'),
      {size:13,fg:prefs.voice?C.accent:C.sub,bg:C.card})
    button(x, top, w, h, '创建好友房', () => {
      if (!getProfile().nickname) {
        wx.showToast({ title: '请先填写昵称', icon: 'none' })
        return
      }
      createSettings = loadSettings(createMode)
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
    const last=top+(rows-1)*(h+9)
    button(x,last,w/3-4,h,'番型查询',()=>setScreen('yaku'),{size:14})
    button(x+w/3+2,last,w/3-4,h,'战绩牌谱',openBook,{size:14})
    button(x+w*2/3+4,last,w/3-4,h,'偏好设置',()=>setScreen('display'),{size:14})
    fitText(statusText, x + w / 2, GH - 24, w, 11, C.sub, 'center')
  })
}

let advanced=false
function createRows() {
  if(advanced && createMode!==2){
    const rows=[{field:'kuikae',label:'禁止食替',toggle:true},{field:'tenpaiRepeat',label:'流局听牌连庄',toggle:true},
        {field:'abortive',label:'九种九牌等流局',toggle:true}]
    if(createMode===3)rows.push({field:'nuki',label:'拔北加宝牌',toggle:true},{field:'chi3',label:'允许吃牌',toggle:true})
    return rows
  }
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
  if(createMode==='skill')rows.splice(0,3,
    {field:'economy',label:'半庄经济',opt:{values:['A','B']}},
    {field:'format',label:'技能玩法',opt:{values:['classic','free','arena']}},
    ['free','arena'].includes(createSettings.format)?
      {label:'各自携带',value:(createSettings.format==='arena'?'八':'十二')+'选五',fixed:true}:
      {field:'rescue',label:'解围（试验）',toggle:true})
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
  if(row.field==='format')return formats[createSettings.format]||formats.classic
  if(row.field==='economy')return createSettings.economy==='B'?'B 扣点':'A 技力'
  if (row.toggle) return createSettings[row.field] ? '开' : '关'
  if (row.fixed) return row.value
  if (row.opt === OPTIONS.minHan2) return minHanLabel(createSettings[row.field], 2)
  if (row.opt === OPTIONS.minHan) return minHanLabel(createSettings[row.field], createMode)
  if (row.opt) return labelOf(row.field === 'minHan' ? 'minHan' : row.field, createSettings[row.field])
  return String(createSettings[row.field])
}

let readingMode=null
function drawModeHelp(W){
  // 独立渲染和命中区域，说明层不绘制任何建房按钮。
  const mode=readingMode
  const settings=mode.value===createMode?createSettings:loadSettings(mode.value)
  ctx.fillStyle=C.header
  ctx.fillRect(0,0,W,55)
  button(12,8,86,39,'‹ 返回',()=>{readingMode=null;scrollY=maxScroll=0},{size:15,fg:C.accent})
  drawText(mode.label+' · 玩法说明',W/2,27,18,C.text,'center','bold')
  const top=58,bottom=GH-33
  beginScroll(top,bottom)
  let y=top+20
  for(const [title,body] of guide(mode.value,settings)){
    drawText(title,26,y,16,C.accent,'left','bold')
    y=wrapText(body,26,y+25,W-62,22)+19
  }
  endScroll(y-top,top,bottom)
  if(maxScroll){
    const height=bottom-top, thumb=Math.max(20,height*height/(height+maxScroll))
    ctx.fillStyle=C.line;ctx.fillRect(W-12,top,3,height)
    ctx.fillStyle=C.accent;ctx.fillRect(W-12,top+(height-thumb)*scrollY/maxScroll,3,thumb)
  }
  drawText(scrollY<maxScroll?'向上滑动继续阅读':'返回保留原有建房选项',W/2,GH-16,13,C.sub,'center')
}
function drawCreate() {
  withPanel(680, W => {
    if(readingMode)return drawModeHelp(W)
    header('创建房间', 'home', W)
    const help=advanced ? [
      '吃碰杠、荣和与出牌使用相同时限。超时能和就和，其余鸣牌跳过。',
      '禁止食替时，吃碰后不能立刻打出同牌。吃 3 组成 345 时，也不能马上打 6。',
      '流局听牌连庄只影响荒牌流局。途中流局包含九种九牌、四风连打、四家立直及多人四杠。',
      '三人局可允许吃上家的牌。拔北后从牌山尾补摸，北算一张宝牌，不能单独成役。'
    ] : [
      '东风战只打东场，半庄战还打南场。起始点数是每人开局点数，返点用于算最终顺位分。',
      '四人马点 5-10 表示按名次依次加 10、加 5、减 5、减 10 分。三人只奖第一、罚第三。',
      '食断允许吃碰后以断幺九和牌。红五多算一番。番缚要求最低番数，只有宝牌不能和牌。'
    ]
    const lines=createMode===2 ? ['组牌时间内从 34 张中选出 13 张听牌，余下 21 张中最多打 17 张。',
      '番缚是和牌最低番数，无番缚也要有役。组牌超时自动选听，出牌超时打待打区首张，荣和超时自动和牌。'] :
      help.slice(0,advanced && createMode!==3?3:help.length)
    if(createMode==='skill')lines.unshift('经典共用五技，可选解围。自由搭配十二选五，随机竞技各自八选五，半庄锁定。A 起分 25000，每局 6500 技力。B 起分 40000，直接扣点。')
    button(82,11,82,34,'规则说明',()=>{
      wx.showModal({title:advanced?'时间与规则':'建房说明',content:lines.join('\n\n'),showCancel:false})
    },{size:13,fg:C.accent})
    const bw=(W-32-6*(modes.length-1))/modes.length
    modes.forEach((m,i)=>{
      const x=16+i*(bw+6), on=createMode===m.value
      const fg=on?C.bg:C.text
      ctx.fillStyle=on?C.accent:C.card
      roundRect(x,54,bw,76,9);ctx.fill()
      ctx.strokeStyle=on?C.accent:C.line;ctx.lineWidth=1;ctx.stroke()
      fitText(m.label,x+bw/2,68,bw-8,15,fg,'center','bold')
      fitText(m.hint,x+bw/2,86,bw-6,12,on?'#543d18':C.sub,'center')
      pushRegion(x,54,bw,43,()=>{
        if(on)return
        advanced=false
        createMode=m.value
        createSettings=loadSettings(m.value)
      })
      button(x+1,98,bw-2,32,'玩法说明 ›',()=>{
        if(!busy){readingMode=m;scrollY=maxScroll=0}
      },{size:13,fg:on?C.accent:C.mint,bg:on?'#294135':'#102c38',radius:7})
    })
    const top=GH<365?138:146
    const rows = createRows()
    const gapY = GH < 365 ? 3 : 6
    const rowH = Math.min(64,Math.floor((GH-top-65-3*gapY)/4))
    const inset = Math.max(0,Math.min(4,Math.floor((rowH-32)/2)))
    const perCol = 4
    const cols = rows.length > perCol ? 2 : 1
    const colW = cols === 2 ? (W - 48 - 16) / 2 : W - 48
    rows.forEach((row, i) => {
      const col = Math.floor(i / perCol)
      const r = i % perCol
      const x = 24 + col * (colW + 16)
      const y = top + r * (rowH + gapY)
      ctx.fillStyle = row.field==='economy'?'#164942':C.card
      roundRect(x, y, colW, rowH, 8)
      ctx.fill()
      drawText(row.label, x + 14, y + rowH / 2, 14, C.text)
      const rx = x + colW
      if (row.fixed) {
        drawText(rowValue(row), rx - 14, y + rowH / 2, 13, C.sub, 'right')
      } else if (row.toggle) {
        button(rx - 78, y + inset, 64, rowH - 2*inset, rowValue(row), () => cycleRow(row, 1), { bg: rowValue(row) === '开' ? C.card2 : 'transparent', border: C.line, size: 13, radius: 6 })
      } else {
        button(rx - 154, y + inset, 38, rowH - 2*inset, '‹', () => cycleRow(row, -1), { bg: C.card2, size: 17, radius: 6 })
        fitText(rowValue(row), rx - 83, y + rowH / 2, 64, 14, C.accent, 'center')
        button(rx - 50, y + inset, 38, rowH - 2*inset, '›', () => cycleRow(row, 1), { bg: C.card2, size: 17, radius: 6 })
      }
    })
    if(createMode!==2)button(24,GH-56,146,44,advanced?'‹ 基础设置':'对局规则 ›',()=>{advanced=!advanced},{size:15,fg:C.accent})
    button(createMode===2?24:180, GH - 56, W - (createMode===2?48:204), 44, busy?'创建中…':'创建房间  ·  '+modes.find(m=>m.value===createMode).label, () => {
      if (busy) return
      busy = true
      callRoom({ action: 'create', mode: typeof createMode==='string'?4:createMode, settings: createSettings, profile: getProfile() }).then(data => {
        busy = false
        remember('que_mode',createMode)
        remember('que_settings_'+createMode,createSettings)
        enterRoom(data.roomId)
      }).catch(() => { busy = false })
    }, { bg: C.accent, fg:C.bg, size: 16, weight: 'bold' })
  })
}

// 本地预览没有邀请链接。顺序补空位，保留用户手动添加的座位和难度。
async function fillLocalTable(){
  if(busy || wx.localTable!==true || !room || room.ownerOpenid!==state.openid || room.status!=='waiting')return
  const id=room.roomId
  const here=()=>screen==='room' && room?.roomId===id && room.status==='waiting'
  busy=true
  roomPending='fill'
  try{
    for(let seat=0;here() && seat<room.mode;seat++){
      if(room.players.some(p=>p.seat===seat))continue
      const result=await callRoom({action:'addBot',roomId:id,seat,difficulty:'normal'})
      if(here())acceptRoom(result)
    }
    if(here() && room.players.length===room.mode){
      const started=await callRoom({action:'start',roomId:id})
      if(here())acceptRoom(started)
    }
  }catch(_){
    if(here())wx.showToast({title:'未能开局，请检查空位和准备状态',icon:'none'})
  }finally{
    if(roomPending==='fill'){roomPending='';busy=false}
  }
}

const botLevels = ['easy','normal','hard']
function botLabel(level) {
  return ({easy:'简单',normal:'普通',hard:'困难'})[level] || '普通'
}
function configureBot(seat, p) {
  if (busy || !room || room.status !== 'waiting' || room.ownerOpenid !== state.openid) return
  if (!wx.showActionSheet) return wx.showToast({title:'当前环境不支持选择难度',icon:'none'})
  const roomId = room.roomId
  const current = p && (p.difficulty || 'normal')
  const itemList = botLevels.map(k=>botLabel(k)+(k===current?'（当前）':''))
  if (p) itemList.push('移除人机')
  const stillHere = () => screen==='room' && room && room.roomId===roomId &&
    room.status==='waiting' && room.ownerOpenid===state.openid
  wx.showActionSheet({
    itemList,
    success: async ({tapIndex}) => {
      if (!stillHere()) return
      const difficulty = botLevels[tapIndex]
      if (difficulty && difficulty!==current) {
        act(p ? {action:'setBotLevel',roomId,target:p.openid,difficulty}
              : {action:'addBot',roomId,seat,difficulty})
      } else if (p && tapIndex===botLevels.length &&
          await confirmModal('移除人机','确定移除'+p.nickname+'，给好友腾出座位吗？','移除') && stillHere()) {
        act({action:'removePlayer',roomId,target:p.openid})
      }
    }
  })
}

function manageSeat(p) {
  if(!room || !wx.showActionSheet) return
  const id=room.roomId
  wx.showActionSheet({itemList:p.ready?['移出房间']:['提醒准备','移出房间'],success:r=>{
    if(!room || room.roomId!==id) return
    const payload={roomId:id,target:p.openid}
    if(!p.ready && r.tapIndex===0) return act({...payload,action:'nudge'})
    confirmModal('移出房间','确定将 '+p.nickname+' 移出等待室？','移出').then(yes=>{
      if(yes && room && room.roomId===id) act({...payload,action:'removePlayer'})
    })
  }})
}

function drawRoom() {
  withPanel(640, W => {
    header('房间', 'home', W)
    button(80,12,84,32,netDown||roomFailCount?'点击重连':'重连',reconnectNow,{size:13,fg:C.accent})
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
    const extra=Math.min(155,Math.max(0,GH-320))
    const cardY = 68 + extra*.08
    const cardH = 86 + extra*.22

    // 左：房间号
    ctx.fillStyle = C.card
    roundRect(left, cardY, 150, cardH, 10)
    ctx.fill()
    pushRegion(left,cardY,150,cardH,()=>{
      if(wx.setClipboardData) wx.setClipboardData({data:String(room.roomNo)})
      else wx.showToast({title:String(room.roomNo),icon:'none'})
    })
    drawText('房间号 · 点按复制', left + 75, cardY + 16, 11, C.sub, 'center')
    drawText(room.roomNo, left + 75, cardY + cardH/2, 28, C.accent, 'center', 'bold')
    drawText(modeName(room) || room.mode + ' 人模式', left + 75, cardY + cardH-15, 11, C.sub, 'center')

    // 右：规则摘要
    const rx = left + 162
    const rw = right - rx
    ctx.fillStyle = C.card
    roundRect(rx, cardY, rw, cardH, 10)
    ctx.fill()
    const cfg=room.settings||{}
    const rules=[cfg.skill?(formats[cfg.format]||formats.classic)+' · '+(cfg.economy==='B'?'扣点':'技力')+(cfg.rescue?' · 解围':''):'','出牌与响应 '+(cfg.thinkTime||20)+' 秒',cfg.nuki?'拔北':'',
      room.mode===3?(cfg.chi3===false?'禁吃':'可吃'):'',cfg.kuikae&&room.mode!==2?'禁食替':'',cfg.abortive===false?'无途中流局':'',cfg.tenpaiRepeat===false?'流局换庄':'']
    fitText(rules.filter(Boolean).join(' · '),rx+14,cardY+16,rw-28,12,C.sub,'left')
    const labels = settingsLabels(room.settings, room.mode)
    const tag={'起始点数':'起始','返点':'返点','顺位马点':'马点','食断':'食断','红宝牌':'红宝牌','组牌时间':'组牌','出牌限时':'出牌'}
    const parts=labels.map(l=>(tag[l.label]||'')+l.value)
    const cut=Math.ceil(parts.length/2)
    ;[parts.slice(0,cut),parts.slice(cut)].forEach((line,i)=>{
      fitText(line.join('  ·  '),rx+14,cardY+cardH*(i ? .76 : .49),rw-28,14,C.text,'left')
    })

    // 座位：一行排开
    const seatsTop = 168 + extra*.43
    const seatH = 60 + extra*.26
    const seatW = (W - 48 - (room.mode - 1) * 8) / room.mode
    for (let i = 0; i < room.mode; i++) {
      const p = players.find(x => x.seat === i)
      const x = left + i * (seatW + 8)
      ctx.fillStyle = p ? C.card2 : C.card
      roundRect(x, seatsTop, seatW, seatH, 10)
      ctx.fill()
      if (p) {
        const name = (p.openid === openid ? '你 · ' : '') + (p.nickname || '雀士')
        fitText(name, x + seatW / 2, seatsTop + seatH*.34, seatW - 10, 14, C.text, 'center', 'bold')
        let st = p.openid === room.ownerOpenid ? '房主' : (p.ready ? '已准备' : '未准备')
        if (p.openid === room.ownerOpenid && p.ready) st = '房主 · 已准备'
        if(p.isBot) st=botLabel(p.difficulty)+' · 已准备'
        else if(p.connection==='offline') st+=' · 离线'
        else if(p.connection==='online') st+=' · 在线'
        if(isOwner && p.openid!==openid && room.status==='waiting') {
          st = p.isBot ? botLabel(p.difficulty) + ' · 设置难度' : st + '  ›'
          pushRegion(x,seatsTop,seatW,seatH,()=>p.isBot
            ? configureBot(i,p)
            : manageSeat(p))
        }
        fitText(st, x + seatW / 2, seatsTop + seatH*.7, seatW-8, 11, p.ready || p.openid === room.ownerOpenid ? C.accent : C.sub, 'center')
      } else {
        const canAdd = isOwner && room.status === 'waiting'
        if (canAdd) {
          ctx.strokeStyle = '#72b9b8'
          ctx.lineWidth = 1
          ctx.stroke()
          drawText('＋ 添加人机', x + seatW / 2, seatsTop + seatH*.35, 14, C.accent, 'center', 'bold')
          drawText(wx.localTable===true?'选择难度 ›':'或等待好友加入', x + seatW / 2, seatsTop + seatH*.7, 12, C.sub, 'center')
          pushRegion(x, seatsTop, seatW, seatH, () => configureBot(i))
          continue
        }
        drawText('空位 ' + (i + 1), x + seatW / 2, seatsTop + seatH*.39, 13, C.sub, 'center')
        drawText('等待加入', x + seatW / 2, seatsTop + seatH*.72, 11, C.sub, 'center')
      }
    }

    const by = 237+extra*.82
    const bh = 44+extra*.11
    const invite = () => {
      wx.shareAppMessage({ title: '雀魂房间 ' + room.roomNo + '，快来加入', query: 'roomNo=' + room.roomNo })
    }
    if (room.status === 'playing') {
      const vote = room.dissolveVote
      const voting = vote && vote.status === 'open'
      const myVote = vote && vote.votes ? vote.votes[openid] : undefined
      drawText(voting
        ? '解散投票中：同意 ' + (vote.yes || 0) + ' · 反对 ' + (vote.no || 0) + ' · 待表决 ' + (vote.pending || 0)
        : '对局进行中 · ' + players.length + '/' + room.mode + ' 人', left, by + bh+13, 12, voting ? C.accent : C.sub, 'left')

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
        drawText('全员同意后本局结束；任一反对即否决', W / 2, by + bh+29, 11, C.sub, 'center')
      }
      return
    }
    if (!me) {
      button(left, by, W - 48 - 180, bh, '加入房间', () => act({ action: 'join', roomId: room.roomId, profile: getProfile() }), { bg: C.accent, fg: C.bg, weight: 'bold', size: 16 })
      button(right - 170, by, 170, bh, '返回首页', () => setScreen('home'), { bg: 'transparent', border: C.line, fg: C.sub, size: 14 })
      drawText('房间号 ' + room.roomNo + ' · 分享给好友即可一起加入', W / 2, by + bh+19, 12, C.sub, 'center')
      return
    }
    const items = [{ text: roomPending === 'ready' ? '同步中…' : isReady ? '取消准备' : '准备', bg: isReady ? C.card : C.card2, onClick: () => act({ action: 'ready', roomId: room.roomId, ready: !isReady }) }]
    const fill=wx.localTable===true && isOwner && players.length<room.mode
    if(isOwner && wx.localTable===true)items.length=0
    if (isOwner) items.push({ text: roomPending==='fill'||roomPending==='start'?'开局中…':fill?'补齐人机并开局':'开始对局', bg: C.accent, fg: C.bg, onClick: fill?fillLocalTable:() => act({ action: 'start', roomId: room.roomId }) })
    if(wx.localTable!==true)items.push({ text: '邀请好友', bg: 'transparent', border: C.accent, fg: C.accent, onClick: invite })
    items.push({ text: '离开房间', bg: 'transparent', border: C.line, fg: C.sub, onClick: () => act({ action: 'leave', roomId: room.roomId }, () => { clearLastRoom(); setScreen('home') }) })
    const iw = (W - 48 - (items.length - 1) * 8) / items.length
    items.forEach((it, i) => {
      button(left + i * (iw + 8), by, iw, bh, it.text, it.onClick, { bg: it.bg, fg: it.fg || C.text, border: it.border, size: it.text.length > 2 ? 14 : 16, weight: it.bg === C.accent ? 'bold' : null })
    })
    const allReady = players.length === room.mode && players.every(p => p.openid === room.ownerOpenid || p.ready)
    const tip = fill?'默认添加普通人机，点空位可单独选择难度':players.length < room.mode
      ? '还差 ' + (room.mode - players.length) + (isOwner ? ' 人，点空位添加人机或邀请好友' : ' 人，等待好友加入')
      : (allReady ? '全员已准备' + (isOwner ? '，点击「开始对局」' : '，等待房主开始') : '等待其他玩家准备…')
    drawText(tip, W / 2, by + bh+19, 12, allReady ? C.accent : C.sub, 'center')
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
function secondsLeft(due) {return Math.max(0,Math.ceil((due-Controls.clock())/1000))}
function drawMetrics() {
  drawText('操作耗时 · 毫秒',80,26,16,C.accent,'left','bold')
  const fields=['操作','总往返','云外','云内','读取','写入','推送','绘制']
  const names={ready:'准备',start:'开局',init:'发牌',discard:'出牌',build:'组牌',get:'同步'}
  const w=(GW-28)/8,h=Math.min(36,(GH-102)/7)
  fields.forEach((s,i)=>drawText(s,14+(i+.5)*w,58+h/2,13,C.sub,'center'))
  Object.keys(names).forEach((key,i)=>{
    const y=58+(i+1)*h, s=Controls.samples[key]||{}
    ctx.fillStyle=i%2?C.card:C.card2;roundRect(14,y,GW-28,h-2,5);ctx.fill()
    ;[names[key],s.total,s.outside,s.cloud,s.read,s.write,s.publish,s.frame].forEach((v,j)=>{
      drawText(v==null?'—':v,14+(j+.5)*w,y+h/2-1,13,j===1?C.accent:C.text,'center')
    })
  })
  const size=view.windowWidth+' × '+view.windowHeight
  fitText('窗口 '+size+'   ·   云外含网络、排队与冷启动，绘制含等待下一帧',16,GH-22,GW-142,12,C.sub,'left')
  button(GW-110,GH-39,96,33,'重新适配',()=>{reflow(null,true);overlay=null},{size:14,bg:C.accent,fg:C.bg})
}
function drawVoices(home){
  if(home)button(9,7,60,34,'返回',()=>{stopVoice();setScreen('display')},{size:14})
  drawText('报牌声音',80,24,17,C.accent,'left','bold')
  const entries=Object.entries(voices), rows=Math.ceil(entries.length/2)
  const h=(GH-100)/rows, w=(GW-36)/2
  entries.forEach(([id,title],i)=>{
    const x=12+(i%2)*(w+12),y=49+Math.floor(i/2)*h, on=prefs.speaker===id
    ctx.fillStyle=on?C.card2:C.card;roundRect(x,y,w,h-5,9);ctx.fill()
    fitText(title,x+10,y+h/2-3,w-139,15,on?C.accent:C.text,'left','bold')
    button(x+w-123,y+h/2-21,54,37,'试听',()=>audition(id),{size:14,fg:C.accent,border:C.accent})
    button(x+w-63,y+h/2-21,57,37,on?'已选':'选择',()=>chooseVoice(id),{size:14,bg:on?C.accent:C.card2,fg:on?C.bg:C.text})
  })
  button(16,GH-43,116,34,prefs.voice?'关闭报牌':'开启报牌',()=>toggle('voice'),{size:14,fg:C.accent})
  fitText('试听七万、碰、自摸。切换音色自动保存，保留报牌开关。',146,GH-26,GW-164,12,C.sub,'left')
}
function drawPreferences(home=false){
  drawText('偏好设置',80,25,18,C.accent,'left','bold')
  if(home)button(9,7,60,34,'返回',()=>setScreen('home'),{size:14})
  const items=[
    ['scale','界面缩放',[.88,1,1.1],['紧凑','标准','放大']],
    ['hand','手牌大小',[.86,1,1.1],['小','标准','大']],
    ['river','牌河大小',[.8,.9,1,1.1],['小','中','标准','大']],
    ['speed','动画速度',[.75,1,1.5,2],['慢','标准','快','极速']],
    ['face','牌面',[0,1,2],['象牙','冰蓝','白瓷']],
    ['back','牌背',[0,1,2],['松绿','靛蓝','酒红']],
    ['confirm','关键操作确认',[false,true],['关','开']],
    ['muteChat','屏蔽快捷交流',[false,true],['关','开']]
  ]
  const w=(GW-46)/2,h=(GH-111)/4
  items.forEach(([key,title,values,labels],i)=>{
    const x=18+i%2*(w+10),y=52+Math.floor(i/2)*h
    ctx.fillStyle=C.card;roundRect(x,y,w,h-6,9);ctx.fill()
    fitText(title,x+12,y+(h-6)/2,w-106,15,C.text,'left')
    const at=values.indexOf(display[key])
    button(x+w-94,y+4,90,h-14,labels[at]+'  ›',()=>{
      display[key]=values[(at+1)%values.length]
      remember('que_display_v10',display)
      if(key==='scale')reflow(null,true)
    },{size:14,bg:C.card2,fg:C.accent})
  })
  button(18,GH-45,145,34,'音色 · '+(prefs.voice?voices[prefs.speaker]:'关闭'),()=>{if(home)setScreen('voices');else overlay='voices'},{size:14,fg:C.accent})
  fitText('立直、杠、拔北、放弃荣和可确认，计时不停',174,GH-27,GW-312,12,C.sub,'left')
  button(GW-126,GH-45,110,34,'恢复默认',()=>{
    Object.assign(display,displayDefaults);remember('que_display_v10',display);reflow(null,true)
  },{size:13})
}
const messages=['大家好！','稍等一下','好牌！','谢谢','👍','😄','😅','🎉']
let sendingChat=false
function drawChat(g){
  drawText('快捷交流',80,24,17,C.accent,'left','bold')
  const w=(GW-42)/4,h=Math.min(86,(GH-120)/2)
  messages.forEach((txt,i)=>{
    button(18+(i%4)*w,62+Math.floor(i/4)*h,w-7,h-8,txt,async()=>{
      if(sendingChat)return
      sendingChat=true
      const roomId=g.roomId
      try{
        const r=await callRoom({action:'message',roomId,messageId:i})
        if(roomId===gameRoomId){
          acceptRoom(r)
          if(overlay==='chat')overlay=null
        }
      }catch(_){}finally{sendingChat=false}
    },{size:i>3?24:17,bg:i>3?C.card2:C.card})
  })
  fitText('每 3 秒可发一条 · 消息显示在玩家名牌上，偏好设置可屏蔽',GW/2,GH-30,GW-32,13,C.sub,'center')
}
function drawQuick(g) {
  drawText('快捷设置',80,26,17,C.accent,'left','bold')
  const items=[['win','自动和牌','允许和牌时立即自摸或荣和'],['skip','不鸣牌','自动跳过吃碰杠，保留荣和'],
    ['cut','立直摸切','保留自摸与暗杠选择'],['safe','现物提示','仅标记所有立直家都打过的牌']]
  const w=(GW-46)/2,h=Math.min(94,(GH-144)/2)
  items.forEach(([key,label,desc],i)=>{
    const x=18+i%2*(w+10), y=59+Math.floor(i/2)*(h+8)
    const available=g.mode!==2 || key==='win'
    ctx.fillStyle=flags[key]?C.card2:C.card
    roundRect(x,y,w,h,12);ctx.fill()
    drawText(label,x+16,y+h*.33,16,available?C.text:C.sub,'left','bold')
    fitText(available?desc:'十七步不适用',x+16,y+h*.7,w-32,13,C.sub,'left')
    if (available) {
      button(x+w-82,y+h*.33-15,66,30,flags[key]?'已开':'关闭',null,{bg:flags[key]?C.accent:C.bg,fg:flags[key]?C.bg:C.sub,size:13})
      pushRegion(x,y,w,h,()=>{flags[key]=!flags[key];autoPlay()})
    }
  })
  const me=meOf(g)
  button(18,GH-70,w,36,me.delegated?'取消托管':'主动托管',async()=>{
    const r=await gameAction({action:'delegate',enabled:!me.delegated})
    if(r)overlay=null
  },{size:15,bg:me.delegated?C.accent:C.card2,fg:me.delegated?C.bg:C.text})
  button(28+w,GH-70,w/2-3,36,'偏好设置',()=>{overlay='display'},{size:14})
  button(31+1.5*w,GH-70,w/2-3,36,'快捷交流',()=>{overlay='chat'},{size:14})
  fitText('托管将自动组牌、摸切、和牌或跳过鸣牌 · 结算仍需本人确认',GW/2,GH-16,GW-30,12,C.sub,'center')
}
function drawDetails(g) {
  const me=meOf(g)
  drawText('牌局详情',80,26,17,C.accent,'left','bold')
  drawText('指示 → 宝牌',18,78,13,C.sub)
  const w=Math.min(22,(GW-150)/14)
  g.doraIndicators.forEach((t,i)=>{
    const x=112+i*(2*w+38)
    drawTileFace(x,61,w,w*1.4,t,false,0)
    drawText('→',x+w+11,77,13,C.accent,'center')
    drawTileFace(x+w+22,61,w,w*1.4,M.doraOf(t,g.mode),false,0,{highlight:true})
  })
  const h=Math.min(62,(GH-143)/g.players.length)
  g.players.forEach((p,i)=>{
    const y=106+i*h
    const member=room.players.find(m=>m.seat===p.seat)
    const state=p.isBot?botLabel(p.difficulty)+'人机':p.hosting?'托管':!member?'':member.connection==='offline'?'离线':member.connection==='online'?'在线':'连接待确认'
    ctx.fillStyle=i%2?C.card:C.card2;roundRect(14,y,GW-28,h-4,6);ctx.fill()
    fitText(p.nickname,26,y+13,94,13,C.text,'left')
    drawText(state+(p.north?' · 北×'+p.north:''),26,y+30,11,C.sub)
    const mw=Math.min(28,Math.floor((h-13)/1.4),Math.floor((GW-196)/16))
    let x=130
    if(!p.melds.length) drawText(g.mode===2?'剩余 '+(17-p.discards.length)+' 步':'暂无副露',x,y+h/2-2,13,C.sub)
    for(const m of p.melds) {
      m.tiles.forEach(t=>{drawTileFace(x,y+4,mw,mw*1.4,t.t,t.red,0);x+=mw+2})
      x+=6
    }
  })
  drawText(me.furitenReason || me.noWin || (g.mode===2?'十七步仅可荣和，振听时不能荣和':'振听时不能荣和，仍可自摸'),GW/2,GH-18,13,me.furitenReason||me.noWin?C.danger:C.sub,'center')
}
let ruleTab=0,rulePage=0
function drawRules(g){
  drawText('基础规则',80,24,17,C.accent,'left','bold')
  const tabs=['和牌与役','番型图鉴','点数计算','本桌规则']
  const w=(GW-28)/4
  tabs.forEach((title,i)=>button(14+i*w,51,w-5,35,title,()=>{ruleTab=i;rulePage=0},
    {size:14,bg:i===ruleTab?C.accent:C.card2,fg:i===ruleTab?C.bg:C.text}))
  if(ruleTab===1){
    const list=YAKU.filter(y=>y.type!=='score')
    const n=Math.max(2,Math.floor((GH-140)/72)),pages=Math.ceil(list.length/n)
    list.slice(rulePage*n,rulePage*n+n).forEach((v,i)=>{
      const y=93+i*72
      ctx.fillStyle=C.card;roundRect(14,y,GW-28,68,7);ctx.fill()
      fitText(v.name+' · '+hanText(v),24,y+16,GW-50,14,C.accent,'left','bold')
      fitText(v.cond,24,y+44,GW*.48-28,13,C.text,'left')
      example(v.id,GW*.49,y+22,GW*.51-24,27)
    })
    button(16,GH-41,90,34,'上一页',()=>{rulePage=(rulePage+pages-1)%pages},{size:14})
    button(120,GH-41,90,34,'下一页',()=>{rulePage=(rulePage+1)%pages},{size:14,bg:C.card2})
    drawText((rulePage+1)+' / '+pages+' 页 · '+list.length+' 种',230,GH-24,13,C.sub)
    return
  }
  const cfg=g.settings
  const table=[
    ['和牌形状','通常是一对将加四组顺子或刻子。七对子、国士无双另算。'],
    ['什么是役','和牌必须满足的得分条件。立直、断幺九、役牌都是役。宝牌只加番，不能单独成役。'],
    ['门清和副露','没吃、碰、明杠就是门清。暗杠保留门清。一些役副露后会少一番或不成立。'],
    ['听牌与振听','只差一张即可和牌叫听牌。自己打过任一待牌会振听，不能荣和，仍可自摸。'],
    ['自摸与荣和','摸到需要的牌叫自摸，其他人分别付点。和别人打的牌叫荣和，由放铳者付点。']
  ]
  const score=[
    ['番和符','役与宝牌计番，面子、雀头、听牌方式等计符。通常符数向上取整到十，七对子固定 25 符。'],
    ['基本点','符 × 2 的（番数 + 2）次方。满贯 2000，跳满 3000，倍满 4000，三倍满 6000，役满 8000。'],
    ['荣和','闲家收基本点 × 4，庄家 × 6，向上取整到百。例：闲家 3 番 40 符，1280 × 4，收 5200 点。'],
    ['自摸','庄家和牌时各付基本点 × 2。闲家和牌时庄家付两倍，其余闲家各付一倍，分别向上取整到百。'],
    ['本场与供托','每本场荣和加 300 点，自摸每家多付 100 点。桌上每根立直棒 1000 点归和牌者。']
  ]
  const rules=[
    [modeName(g),roundLabel(g)+' · '+(cfg.rounds==='south'?'半庄战':'东风战')+' · 连庄不推进轮数 · '+(g.round.honba||0)+' 本场'],
    ['操作时限','出牌、吃碰杠、荣和均为 '+cfg.thinkTime+' 秒。超时能和就和，其余响应跳过。打开面板不暂停。'],
    ['和牌条件',(g.minHan?'至少 '+g.minHan+' 番':'无番缚，仍需有役')+' · '+(cfg.fantaan?'允许食断':'禁止食断')+' · '+(cfg.redFives?'有红宝牌':'无红宝牌')+' · 多人荣和按座次头跳'],
    ['本桌玩法',cfg.skill?(cfg.format?formats[cfg.format]+' · 开局暗市，摸前燕返。每巡一技，点「技能」查时机和费用。':
      '正常摸牌后、切牌前可用一技。点「技能」查价格和余量，选好后确认。倒计时继续，取消免费。'):g.mode===2?'十七步从 34 张组 13 张听牌，最多打 17 张，只能荣和。':cfg.washizu?'每种牌三明一暗，对手可看明牌和手牌排列，随机摸牌。':g.mode===3?'去二至八万，'+(cfg.chi3?'允许吃牌':'禁止吃牌')+'，'+(cfg.nuki?'拔北加一张宝牌，从牌尾补摸。':'不开拔北。'):'四人使用 136 张牌。仅可吃上家，荣和优先于碰杠，碰杠优先于吃。'],
    ['结算','每小局结束亮出所有手牌，真人都确认后继续。两分钟内未全员确认将解散。']
  ]
  const rows=ruleTab===0?table:ruleTab===2?score:rules
  const h=(GH-101)/rows.length
  rows.forEach(([title,desc],i)=>{
    const y=93+h*i
    ctx.fillStyle=i%2?C.card:C.card2;roundRect(14,y,GW-28,h-4,6);ctx.fill()
    fitText(title,24,y+h/2-2,82,14,C.accent,'left','bold')
    const split=desc.length>Math.floor((GW-146)/14)?Math.ceil(desc.length/2):0
    const lines=split?[desc.slice(0,split),desc.slice(split)]:[desc]
    lines.forEach((line,j)=>fitText(line,116,y+h/2-2+(split?j*17-8:0),GW-144,13,C.text,'left'))
  })
}

function handStrip(row,x,cy,width,height){
  const groups=[row.hand,...row.melds]
  const n=groups.reduce((sum,group)=>sum+group.length,0)
  if(!n)return
  const gap=height<30?3:8
  const w=Math.min(Math.floor(height/1.4),(width-gap*row.melds.length)/n-1)
  for(const group of groups){
    for(const t of group){
      drawTileFace(x,cy-w*.7,w,w*1.4,t.t,t.red,0)
      x+=w+1
    }
    x+=gap
  }
}
function drawHands(g){
  drawText('全员手牌',80,24,17,C.accent,'left','bold')
  const r=g.result,h=(GH-90)/g.players.length
  for(const [i,p] of g.players.entries()){
    const row=r.hands.find(q=>q.seat===p.seat)
    if(!row)continue
    const y=50+i*h,win=r.winnerSeat===p.seat
    ctx.fillStyle=win?'#33504c':i%2?C.card:C.card2;roundRect(12,y,GW-24,h-6,8);ctx.fill()
    fitText(p.nickname,21,y+h*.3,84,14,C.text,'left','bold')
    const status=win?r.type==='ron'?'荣和':'自摸':r.fromSeat===p.seat?'放铳':r.tenpai?r.tenpai[p.seat]?'听牌':'未听':''
    fitText(status+(row.north?' 北×'+row.north:''),21,y+h*.66,84,12,C.accent,'left')
    handStrip(row,110,y+h/2-4,GW-135,Math.min(70,h-16))
  }
  const summary=r.type==='ron'?'荣和牌 '+tileName(r.tile)+' · 和牌张留在放铳方牌河':r.type==='tsumo'?'自摸 '+tileName(r.tile)+' · 和牌张已计入赢家手牌':'流局 · 展示各家最后的手牌'
  fitText(summary+'  ·  副露在右侧',GW/2,GH-21,GW-32,13,C.sub,'center')
}
function drawOverlay(g) {
  regions=[]; handRects=[]
  ctx.fillStyle=overlay==='skills'?'rgba(5,22,30,.985)':'rgba(3,14,23,.92)'
  fillWindow()
  if(overlay==='skills')return drawSkills(g,meOf(g))
  const close=()=>{if(overlay==='voices')stopVoice();overlay=overlay==='lastHands'?'review':null;reviewPage=0}
  button(9,7,60,34,'关闭',close,{size:14})
  const deadline=g.phase==='build'?g.buildDeadline:g.autoDeadline
  if(g.phase==='end' && g.nextDeadline && !g.result?.final)drawText('结算 · '+secondsLeft(g.nextDeadline)+' 秒',GW/2,24,13,C.accent,'center')
  if(deadline && g.phase!=='end') drawClock(g,Math.max(225,Math.min(GW/2-12,view.barEnd-155)),5,144,37,true)
  if(overlay==='voices')return drawVoices(false)
  if(overlay==='rules')return drawRules(g)
  if(overlay==='hands' || overlay==='lastHands')return drawHands(overlay==='hands'?g:g.previous)
  if(overlay==='replay')return drawReplay()
  if(overlay==='bill')return drawBill(g)
  if(overlay==='chat')return drawChat(g)
  if(overlay==='coach')return drawCoach(g)
  if(overlay==='exposed') return drawExposed(g)
  if(overlay==='quick') return drawQuick(g)
  if(overlay==='display')return drawPreferences()
  if(overlay==='details') return drawDetails(g)
  if(overlay==='diagnose') return drawMetrics()
  if(overlay==='suggest') return drawSuggestions(g)
  if (overlay==='review' && g.previous) return drawResult(Object.assign({meSeat:g.meSeat},g.previous),layout(),true)
  if (overlay==='plans') return drawPlans(g)
  if(overlay==='menu') {
    button(76,7,61,34,'重连',reconnectNow,{size:14,fg:C.accent})
    button(144,7,61,34,'诊断',()=>{overlay='diagnose'},{size:13,fg:C.accent})
    const w=Math.min(320,GW-60), x=(GW-w)/2
    const vote=room.dissolveVote
    const open=vote && vote.status==='open'
    const voted=open && vote.votes && vote.votes[state.openid]!=null
    button(x,GH/2-90,w,44,open?(voted?'等待表决':'参与解散投票')+' · '+secondsLeft(vote.deadline)+' 秒':'发起解散投票',voted?null:()=>{
      close()
      if(open) handleRoomVote(room,true)
      else proposeDissolve()
    },{bg:C.accent,fg:C.bg})
    button(x,GH/2-32,w,44,'退出本局',()=>{
      close()
      const id=gameRoomId
      confirmModal('退出本局','最后一位真人退出会立即解散。还有真人时保留座位，可凭房号重进。切到后台不会退出。','退出','取消').then(async ok=>{
        if(!ok || gameRoomId!==id)return
        try{
          const result=await callRoom({action:'exitGame',roomId:id},true)
          if(gameRoomId===id)goHome(result.status==='ended'?'所有真人已退出，房间已解散':'已退出，座位已托管')
        }catch(_){
          if(gameRoomId===id)wx.showToast({title:'退出未确认，请重试',icon:'none'})
        }
      })
    },{fg:C.danger})
    button(x,GH/2+26,w/3-4,44,'基础规则',()=>{ruleTab=rulePage=0;overlay='rules'},{size:14,fg:C.accent})
    button(x+w/3,GH/2+26,w/3-4,44,'快捷设置',()=>{overlay='quick'},{size:14})
    button(x+2*w/3,GH/2+26,w/3,44,'副露与宝牌',()=>{overlay='details'},{size:14})
    const options=[['sound','音效'],['buzz','振动'],['sort','理牌'],['theme',themes[prefs.theme][0]],['motion','动效'],['voice','语音']]
    if(g.settings.washizu) options[2]=['exposed','明牌总览']
    const cw=Math.min(94,(GW-28)/7-5)
    options.forEach(([key,label],i)=>button(GW/2+(i-3.5)*(cw+5)+2,GH/2+82,cw,30,
      key==='exposed'?label:label+(key==='theme'?'桌布':prefs[key]?' 开':' 关'),()=>key==='exposed'?overlay='exposed':toggle(key),{size:12,fg:C.accent}))
    button(GW/2+2.5*(cw+5)+2,GH/2+82,cw,30,'上局结算',g.previous ? ()=>{overlay='review';reviewPage=0} : null,
      {size:12,fg:g.previous?C.text:C.sub})
    drawText(g.settings.washizu?'绿标为暗牌 · 横拖换位，向上出牌 · 理牌顺序对所有人可见':prefs.sort?'连续 10 分钟无人操作将自动解散':'手动理牌 · 左右拖动换位，向上拖动出牌',GW/2,GH/2+132,12,C.sub,'center')
    const net=wx.previewOnly===true?'离线预览':netDown?'网络断开':reconnecting?'重连中':latency==null?'连接中':(gamePushReady?'实时':'轮询')+' · '+latency+' ms'
    fitText('房间 '+(room.roomNo||'')+'    '+roundLabel(g)+'    '+net,GW/2,55,GW-42,12,netDown||gameFailCount?C.danger:C.sub,'center')
    return
  }
  if(overlay==='river'){
    drawText('各家牌河',80,26,16,C.text)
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
  drawText('可做番型 · 估算',80,25,17,C.accent,'left','bold')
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
  const th = Math.min(78, Math.floor(GH * .195 * display.hand), Math.floor(((GW - 29) / 14 - 2) / .7))
  const tw = Math.floor(th * 0.7)
  // 手牌与上家牌列之间留出固定的三行牌河，整局不随弃牌张数改变牌面尺寸。
  const bottom=GH-th-29, cy=Math.floor((44+bottom)/2)
  const capacity=Math.min(Math.floor((cy-44-38)/3),Math.floor((GW/2-216)/3))
  const riverGap=display.river>1?1:2
  const rth=Math.min(capacity-riverGap,Math.round(Math.min(29,capacity-2)*display.river))
  const rtw=Math.floor(rth*.74)
  const bth=Math.min(35,Math.floor(GH*.095))
  // 所有操作靠左。右上角只容纳非交互的牌背，预留微信胶囊与退出热区。
  const compact=view.barEnd<630
  const step=compact?49:56,quick=compact?58:72,sort=compact?50:66
  const quickX=6+3*step,sortX=quickX+quick+4
  const topLeft=sortX+sort+6,topRight=Math.max(topLeft+55,Math.min(view.barEnd-7,GW-104))
  const sideStart=Math.max(45,view.barBottom+5)
  // 两侧从边架到三排牌河外沿的固定净宽，防止后半局的提示卡遮住牌河。
  const sideWidth=Math.floor(GW/2-106-3*(rth+riverGap)-38)
  return {th,tw,rth,rtw,riverGap,bth,sideWidth,btw:Math.floor(bth*.7),cx:GW/2,cy,
    step,quick,sort,quickX,sortX,topLeft,topRight,sideStart,compact}
}

function bonusOf(g,tile){
  return (tile.red?1:0)+(g.doraIndicators||[]).reduce((n,ind)=>n+(M.doraOf(ind,g.mode)===tile.t?1:0),0)
}
function markBonus(g,tile,x,y,w,h){
  const count=bonusOf(g,tile)
  if(!count)return
  ctx.save()
  ctx.strokeStyle='#ffad12';ctx.lineWidth=w<22?1.6:2.5
  roundRect(x+.5,y+.5,w-1,h-2,Math.min(5,w/5));ctx.stroke()
  const wide=w>=28,bw=wide && count>1?23:Math.min(15,w-1)
  ctx.fillStyle='#ffce45'
  roundRect(x+w-bw,y-2,bw,wide?14:10,3);ctx.fill()
  drawText(wide && count>1?'宝'+count:'宝',x+w-bw/2,y+(wide?5:3),wide?11:9,'#452602','center','bold')
  ctx.restore()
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
      if(seat===g.meSeat)markBonus(g,t,cx,y+(h-w)/2,h,w)
      cx += h + 1
    } else {
      const short = (meld.type === 'ankan') && (i === 0 || i === tiles.length - 1)
      drawTileFace(cx, short ? y + Math.floor(h * 0.2) : y, w, short ? h - Math.floor(h * 0.2) : h, t.t, t.red, 0)
      if(seat===g.meSeat)markBonus(g,t,cx,short?y+Math.floor(h*.2):y,w,short?h-Math.floor(h*.2):h)
      cx += w + 1
    }
  })
  return cx - x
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
  const gap=L.riverGap, side=pos==='left'||pos==='right'
  const span=side?2*(GH-L.th-72-L.cy):192
  const maxCols=Math.max(6,Math.floor((span-L.rth+L.rtw)/(L.rtw+gap)))
  const perRow=Math.min(maxCols,Math.max(6,Math.ceil(p.discards.length/3)))
  const start=Math.max(0,p.discards.length-3*perRow)
  const isLast=!pendingDiscard && g.recentSeat===seat
  const list=p.discards.slice(start)
  const declaration=list.findIndex(t=>t.riichi)
  list.forEach((d,index)=>{
    const i=index+start
    const row=Math.floor(index/perRow),col=index%perRow
    const turn=declaration>=0 && row===Math.floor(declaration/perRow)
    const extra=turn?L.rth-L.rtw:0
    const along=(col-perRow/2)*(L.rtw+gap)-extra/2+(index>declaration?extra:0)+(d.riichi?L.rth:L.rtw)/2
    const depth=row*(L.rth+gap)+L.rth/2
    const rot=({me:0,top:180,left:90,right:-90})[pos]
    let x=L.cx+(pos==='left'?-103-depth:pos==='right'?103+depth:pos==='me'?along:-along)-L.rtw/2
    let y=L.cy+(pos==='top'?-38-depth:pos==='me'?38+depth:pos==='left'?along:-along)-L.rth/2
    const latest = isLast && i === p.discards.length - 1
    const same = d.t === focusType
    const hl = latest || same
    if (flight && pos==='me' && i===flight.index && flight.tile.t===d.t) {
      flight.to = {x,y,w:L.rtw,h:L.rth}
      return
    }
    if (prefs.motion && latest && pos!=='me' && (Date.now()-riverAt)*display.speed<180) {
      const u=Math.max(0,1-(Date.now()-riverAt)*display.speed/180)
      const travel=u*u*24
      x+=pos==='left'?-travel:pos==='right'?travel:0
      y-=(pos==='top'?travel:0)+Math.sin(u*Math.PI)*4
    }
    drawTileFace(x,y,L.rtw,L.rth,d.t,d.red,rot+(d.riichi?90:0),{highlight:hl})
    if(d.returned){
      ctx.fillStyle='rgba(5,26,35,.72)';ctx.fillRect(x,y,L.rtw,L.rth)
      drawText('返',x+L.rtw/2,y+L.rth/2,11,C.accent,'center','bold')
    }
    if (same) {
      ctx.fillStyle='rgba(255,193,40,.37)'
      ctx.fillRect(x,y,L.rtw,L.rth-2)
    }
    if (latest) {
      const cx = x + L.rtw/2, top = y - 2 - (prefs.motion?2*Math.sin(Date.now()/180):0)
      ctx.fillStyle=C.accent
      ctx.beginPath(); ctx.moveTo(cx-6,top-8); ctx.lineTo(cx+6,top-8); ctx.lineTo(cx,top); ctx.fill()
    }
  })
}

function drawNamePlate(x, y, w, p, g) {
  const isDealer = g.dealer === p.seat
  const responding=g.phase==='call' && p.seat===g.meSeat && !!p.options
  const action=effect && effect.seat===p.seat && !responding && effect.title
  const isTurn = action || responding || (g.phase==='play'||g.phase==='call' && !meOf(g).options && g.meSeat!==p.seat) && g.turn===p.seat
  const n = g.players.length
  if(p.seat===g.meSeat)pushRegion(x,y,w,34,()=>{overlay='chat'})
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
  const member=room && room.players.find(q=>q.seat===p.seat)
  const offline=member && member.connection==='offline'
  const chat=room?.chat
  const msg=!display.muteChat && chat?.seat===p.seat && Controls.clock()-chat.at<4500 && messages[chat.id]
  const nick=p.isBot ? (w>=110 && p.difficulty!=='normal'?botLabel(p.difficulty)+'·':'')+p.nickname.replace(/^人机·/,'') : p.nickname || '雀士'
  drawText(p.isBot?'机':Array.from(nick)[0],x+15,y+17,12,C.text,'center','bold')
  const status=p.magic?.wind!=null?'借'+POS_NAME[posOf(g,p.magic.wind)]:p.magic?.lock?'锁'+p.magic.lock:p.magic?.pact?'契'+Math.min(p.magic.pact,g.skills?.remaining||0):p.riichi?'立直':p.hosting?'托管':''
  const prefix=action || (responding?'响应中':offline?'离线':p.hosting?'托管':isDealer?'东庄':jk)
  const small=w<101
  const caption=small && status?prefix+'·'+status:prefix+' · '+nick
  fitText((msg && !responding && !action && !status)?msg:caption,x+31,y+10,w-34,12,isDealer ? C.accent : C.text,'left')
  fitText(p.score+(small?'':status?' · '+status:' 点'),x+31,y+25,w-34,12,p.magic?.lock||p.riichi?C.danger:status?C.accent:C.text,'left','bold')
  // 立直棒：名字牌左侧的竖条
  if (p.riichi) {
    ctx.fillStyle = C.accent
    ctx.fillStyle='#fff6e3';ctx.fillRect(x-4,y+4,4,26)
    ctx.fillStyle='#ca3b30';ctx.fillRect(x-4,y+15,4,4)
  }
}

// 同步的是松手后的完整排列。请求串行合并，拖动和出牌不等网络响应。
let orderJob=null
function displayedHand(g,me) {
  if (!orderJob || orderJob.session!==session || orderJob.stamp!==moveStamp(g) || pendingDiscard) return me.hand
  const byId=new Map(me.hand.map(t=>[t.id,t]))
  return orderJob.ids.map(id=>byId.get(id))
}
function submitOrder(g,ids) {
  if (busy || pendingDiscard) return
  selectedTileId=null
  dirty=true
  if(orderJob && orderJob.session===session && orderJob.stamp===moveStamp(g)) {
    orderJob.ids=ids
    return
  }
  const job=orderJob={session,stamp:moveStamp(g),ids}
  async function send() {
    try {
      while(orderJob===job && session===job.session && moveStamp(gameState)===job.stamp) {
        const ids=job.ids
        const result=await callGame({action:'reorder',roomId:g.roomId,ids,expectedVersion:gameState.version},true)
        if(session!==job.session) return
        applyPushedView(result)
        if(ids===job.ids) break
      }
    } catch (_) {
      if(orderJob===job && session===job.session && !pendingDiscard && moveStamp(gameState)===job.stamp) {
        showToast('理牌未同步，正在刷新')
        refreshGame()
      }
    } finally {
      if(orderJob===job) orderJob=null
      dirty=true
    }
  }
  send()
}
function sortHand(g) {
  const me=meOf(g)
  if (!g.settings.washizu) {
    handOrder=me.hand.map(t=>t.id)
    selectedTileId=null
    return
  }
  const tiles=displayedHand(g,me).slice().sort((a,b)=>a.t-b.t || a.id-b.id)
  submitOrder(g,tiles.map(t=>t.id))
}
function markHidden(x,y,w,h) {
  ctx.fillStyle='#07564c'
  roundRect(x+w-16,y+h-17,16,17,4);ctx.fill()
  drawText('暗',x+w-8,y+h-9,12,'#fff','center','bold')
}
function publicTile(tile,x,y,w,h) {
  if(tile) drawTileFace(x,y,w,h,tile.t,tile.red,0,{highlight:tile.t===focusType})
  else drawTileBack(x,y,w,h,0)
}
// 沿座位朝向建立局部坐标，副露始终在该玩家右手边，和牌河分开。
function drawRack(g,p,pos,L) {
  const top=pos==='top', left=pos==='left'
  const len=top?L.topRight-L.topLeft:GH-L.th-74-L.sideStart
  const count=g.settings.washizu?(p.visibleHand||[]).length:p.handCount
  const height=top?L.bth:Math.min(32,L.bth)
  const scale=height/L.th
  const step=Math.floor(L.tw*scale)+1
  const groups=p.melds.map(m=>meldWidth(m,scale)+5)
  const need=count*step+groups.reduce((n,w)=>n+w,0)
  const zoom=Math.min(1,len/Math.max(1,need))
  const across=height*zoom
  const x=top?L.topRight:left?6+across:GW-6-across
  const y=top?5+across:left?L.sideStart:L.sideStart+len
  ctx.save()
  ctx.translate(x,y)
  ctx.rotate((top?180:left?90:-90)*Math.PI/180)
  ctx.scale(zoom,zoom)
  const free=len/zoom-need
  const offset=p.melds.length?Math.max(0,free-10):free/2
  for(let i=0;i<count;i++){
    const u=offset+i*step
    if(g.settings.washizu)publicTile(p.visibleHand[i],u,0,step-1,height)
    else if(g.skills)publicTile(p.shown?.slot===i?p.shown:g.skills.marks.find(m=>m.target===p.seat && m.slot===i),u,0,step-1,height)
    else drawTileBack(u,0,step-1,height,0)
  }
  let right=len/zoom
  p.melds.forEach((m,i)=>{
    right-=groups[i]
    drawMeld(right+4,0,m,p.seat,g,scale)
    ctx.fillStyle='#ffc351'
    ctx.fillRect(right+4,height+3,groups[i]-6,2)
  })
  ctx.restore()
  const edge=Math.ceil(across)+14
  if(top) drawNamePlate(42,44,Math.min(122,L.cx-148),p,g)
  else {
    const w=Math.min(120,Math.floor(L.cx-111-3*(L.rth+2)-edge))
    drawNamePlate(left?edge:GW-edge-w,L.cy-17,w,p,g)
  }
  if(g.settings.washizu){
    const open=()=>{overlay='exposed'}
    if(!top)pushRegion(left?0:GW-edge,L.sideStart,edge,len,open)
  }
}

function drawExposed(g) {
  drawText('明牌总览',80,23,17,C.accent,'left','bold')
  const row=(GH-76)/4
  const step=Math.min(Math.floor((GW-122)/14),Math.floor((row-8)/1.4))
  ;[1,2,3,0].forEach((offset,i)=>{
    const p=g.players[(g.meSeat+offset)%4]
    const tiles=offset?p.visibleHand:displayedHand(g,p).map(t=>t.hidden?null:t)
    const y=49+i*row
    ctx.fillStyle=i%2?C.card:C.header
    roundRect(10,y,GW-20,row-3,7);ctx.fill()
    fitText(offset?POS_NAME[posOf(g,p.seat)]+' · '+p.nickname:'他人看我',20,y+row*.34,82,14,C.text,'left','bold')
    drawText(tiles.filter(Boolean).length+' 明  '+tiles.filter(t=>!t).length+' 暗',20,y+row*.68,12,C.sub)
    tiles.forEach((tile,k)=>publicTile(tile,110+k*step,y+3,step-2,step*1.4))
  })
  const bins=[0,0,0,0]
  for(const q of g.players)if(q.seat!==g.meSeat)for(const t of q.visibleHand||[])if(t)bins[Math.floor(t.t/9)]++
  fitText('对手明牌   '+bins.map((n,i)=>['万','筒','条','字'][i]+' '+n).join('  ·  ')+'      牌背为暗牌，理牌顺序公开',GW/2,GH-13,GW-30,12,C.sub,'center')
}

function drawMyArea(g, L, me) {
  const hand = g.settings.washizu ? displayedHand(g,me) : prefs.sort ? me.hand || [] : Table.ordered(me.hand || [],handOrder,me.drawnId)
  if (!pendingDiscard) handOrder = hand.map(t=>t.id)
  const ready=readyDiscards(g,me)
  const isRiichi = me.riichi || (me.magic?.lock && !g.skills?.escaping)
  const drawnId = me.drawnId
  let scale=.75
  const groupWidth=()=>me.melds.reduce((a,m)=>a+meldWidth(m,scale)+5,0)
  const drawnSeparate = hand.length && hand[hand.length-1].id === drawnId
  const handWidth = hand.length * (L.tw + 2) + (drawnSeparate ? 10 : 0)
  while (scale>.4 && groupWidth()+handWidth+26>GW)scale-=.04
  const meldsWidth=groupWidth()
  let x=Math.max(8,Math.min(L.cx-handWidth/2,GW-16-meldsWidth-handWidth))
  const y = GH - L.th - 7
  ctx.fillStyle='rgba(4,25,30,.52)'
  roundRect(x-6,y-5,handWidth+10,L.th+16,8);ctx.fill()
  handRects = []
  hand.forEach((t, i) => {
    const sep = drawnSeparate && t.id === drawnId ? 10 : 0
    x += sep
    const lift=prefs.motion && t.id===drawnId ? 8*Math.sin(Math.PI*Math.min(1,(Date.now()-turnStarted)*display.speed/230)) : 0
    const raised = (selectedTileId === t.id) ? 14 : lift
    const locked = (g.mode !== 2 && isRiichi && drawnId!=null && t.id !== drawnId) || me.forbidden?.includes(t.t)
    const dragging = drag && drag.moved && drag.tileId === t.id
    if (!dragging) {
      const old = flight && flight.old.find(r=>r.id===t.id)
      const px = old ? x + (old.x-x)*Math.pow(1-flight.progress,2) : x
      const fresh = t.id===drawnId
      if(fresh || selectedTileId===t.id){
        ctx.fillStyle=selectedTileId===t.id?C.accent:C.mint
        roundRect(px-1,y-raised-3,L.tw+2,L.th+7,6);ctx.fill()
      }
      drawTileFace(px, y - raised, L.tw, L.th, t.t, t.red, 0, { highlight: raised > 0 || fresh })
      if (flags.safe && g.mode!==2) {
        const threats=g.players.filter(p=>p.seat!==me.seat && p.riichi)
        if (threats.length && threats.every(p=>p.discards.some(d=>d.t===t.t))) {
          ctx.fillStyle='#006e60';roundRect(px+1,y-raised,16,16,4);ctx.fill()
          drawText('现',px+9,y-raised+8,11,'#fff','center','bold')
        }
      }
      if(t.shown){
        ctx.fillStyle='#a44c22';roundRect(px+L.tw-17,y-raised,16,16,4);ctx.fill()
        drawText('明',px+L.tw-9,y-raised+8,11,'#fff','center','bold')
      }
      if (g.settings.washizu && t.hidden) markHidden(px,y-raised,L.tw,L.th)
      if (locked) {
        ctx.fillStyle = 'rgba(0,0,0,0.35)'
        roundRect(x, y - raised, L.tw, L.th, 4)
        ctx.fill()
      }
      markBonus(g,t,px,y-raised,L.tw,L.th)
      if(ready && ready.has(t.t) && !locked){
        ctx.fillStyle='#00645d'
        roundRect(px,y-raised+L.th-17,17,17,4);ctx.fill()
        ctx.lineWidth=1.4;ctx.strokeStyle='#77ffd6';ctx.stroke()
        drawText('听',px+8.5,y-raised+L.th-8,12,'#fff','center','bold')
      }
    }
    if (g.mode !== 2) handRects.push({ id: t.id, x, y: y - 14, w: L.tw, h: L.th + 14 }) // 十七步手牌固定，不可打出
    x += L.tw + 2
  })
  let right=GW-8
  me.melds.forEach(m=>{
    right-=meldWidth(m,scale)
    drawMeld(right,GH-6-Math.floor(L.th*scale),m,me.seat,g,scale)
    right-=5
  })
}

let handRects = []

// 同一倒计时组件用于牌桌、组牌和覆盖面板。数字和进度条同时提示余量。
function drawClock(g,x,y,w,h,compact=false) {
  const me=meOf(g)
  const build=g.phase==='build', call=g.phase==='call'
  const due=build?g.buildDeadline:g.autoDeadline
  if (!due) return
  const active=build?!me.buildDone:call?!!me.options:g.turn===g.meSeat
  const botTurn = !active && g.players[g.turn] && g.players[g.turn].isBot
  const ms=Math.max(0,due-Controls.clock())
  const sec=Math.ceil(ms/1000)
  const limit=build?(g.settings.buildTime||180):botTurn?0.5:(g.settings.thinkTime||20)
  const urgent=!botTurn && sec<=3 && !pendingDiscard
  const title=build?active?'组牌':'等对方':active?call?'你来响应':'你出牌':pendingDiscard?'提交中':g.turn===g.meSeat?'等待摸牌':(POS_NAME[posOf(g,g.turn)]||'对方')+'出牌'
  const color=urgent?'#ffebe1':active?'#ffe4a1':'#c7e3ea'
  ctx.fillStyle=urgent?'#a22e24':active?'#573f20':'#12394a'
  roundRect(x,y,w,h,9);ctx.fill()
  ctx.lineWidth=urgent?2.5:1.3;ctx.strokeStyle=urgent?'#ffaf83':active?'#f8c167':'#6993a6';ctx.stroke()
  const time=botTurn?'···':sec>=60?Math.floor(sec/60)+':'+('0'+sec%60).slice(-2):sec+''
  if(compact) {
    drawText(title,x+10,y+h/2-2,13,color,'left','bold')
    drawText(time+(botTurn||time.includes(':')?'':' s'),x+w-10,y+h/2-2,urgent?24:20,color,'right','bold')
  } else {
    drawText(title,x+w/2,y+13,13,color,'center','bold')
    drawText(time,x+w/2,y+39,urgent?38:time.includes(':')?26:33,color,'center','bold')
  }
  ctx.fillStyle='rgba(0,0,0,.35)'
  ctx.fillRect(x+6,y+h-7,w-12,4)
  ctx.fillStyle=urgent?'#fff4c9':active?'#ffd074':'#9ad6e0'
  ctx.fillRect(x+6,y+h-7,(w-12)*Math.min(1,ms/(1000*limit)),4)
}
function responseInfo(g,me){
  const source=g.callDiscard || g.lastDiscard
  const o=me.options
  const actions=o?[o.ron?'荣和':'',o.kan?'杠':'',o.pon?'碰':'',o.chi && o.chi.length?'吃':'','过'].filter(Boolean).join('/'):''
  const title=source?POS_NAME[posOf(g,source.seat)]+(g.chankan?'杠':'打')+tileName(source.tile.t):'鸣牌'
  const label=actions
  const tip=o?title+'  ·  你可选 '+actions:g.turn===me.seat?'等待摸牌…':'等待 '+POS_NAME[posOf(g,g.turn)]+' 出牌…'
  return {source,title,label,tip}
}

function roundLabel(g){
  const n=g.mode===3?3:4, k=g.round.kyoku||0
  return WINDS[g.round.bakaze||0]+(k%n+1)+'局 · 第'+(k+1)+'/'+(n*(g.settings.rounds==='south'?2:1))+'轮'
}
function drawCenter(g,L) {
  const r=g.round, x=L.cx-96, y=L.cy-34
  ctx.fillStyle='#0a2430'
  roundRect(x,y,192,68,10);ctx.fill()
  ctx.strokeStyle='#879b99';ctx.lineWidth=1;ctx.stroke()
  drawClock(g,x,y,76,68)
  if(g.phase==='call' && meOf(g).options){
    const info=responseInfo(g,meOf(g))
    ctx.fillStyle=meOf(g).options?'#a33720':'#245476'
    roundRect(x+78,y,114,39,7);ctx.fill()
    if(info.source)drawTileFace(x+81,y+3,22,31,info.source.tile.t,info.source.tile.red,0,{highlight:true})
    fitText(info.title,x+146,y+11,81,13,'#fff','center','bold')
    fitText(roundLabel(g),x+146,y+28,81,11,'#fff7ae','center','bold')
  }else{
    fitText(roundLabel(g),x+82,y+13,109,13,C.accent,'left','bold')

    const left=g.mode===2 ? 17-meOf(g).discards.length : g.wallCount
    drawText((g.mode===2?'余步 ':g.settings.washizu?'牌池 ':'余牌 ')+left,x+84,y+31,12,left<=3?C.danger:C.text,'left','bold')
    drawText((r.honba||0)+'本 '+(r.riichiSticks||0)+'棒',x+185,y+31,11,C.sub,'right')
  }
  const dora=g.doraIndicators||[]
  const own=meOf(g)
  const count=(own.north||0)+own.hand.concat(...own.melds.map(m=>m.tiles)).reduce((sum,t)=>sum+bonusOf(g,t),0)
  const dw=Math.min(16,Math.floor(60/dora.length)-1)
  ctx.fillStyle=count?'#ffcc51':'#2b4650'
  roundRect(x+81,y+41,42,21,5);ctx.fill()
  drawText('宝 ×'+count,x+102,y+52,11,count?'#482800':C.text,'center','bold')
  dora.forEach((t,i)=>drawTileFace(x+126+i*(dw+1),y+40,dw,22,M.doraOf(t,g.mode),false,0))
  pushRegion(x+78,y+33,114,38,()=>{overlay='details'})
}

// 最近打出的实体可能已经被鸣走。可响应时总以服务端给出的响应牌为准。
function drawLatest(g,L){
  if(g.mode===2 || pendingDiscard)return
  const response=g.phase==='call' && !!meOf(g).options
  const seat=g.callDiscard?.seat ?? g.recentSeat
  const river=g.players.find(p=>p.seat===seat)?.discards
  const t=g.callDiscard?.tile || river?.[river.length-1]
  if(!t)return
  const w=Math.min(132,L.sideWidth),x=GW-38-w,y=46
  ctx.fillStyle=response?'#753821':'#0a3136'
  roundRect(x,y,w,61,10);ctx.fill()
  ctx.lineWidth=1.3;ctx.strokeStyle=response?C.accent:'#63968c';ctx.stroke()
  drawTileFace(x+6,y+7,32,45,t.t,t.red,0)
  const from=seat===g.meSeat?'我':POS_NAME[posOf(g,seat)]
  const what=g.chankan?'加杠':t.called?'被鸣':'打出'
  fitText(w<104?from:from+' '+what,x+44,y+17,w-47,13,response?C.text:C.sub,'left')
  fitText((t.red?'赤':'')+tileName(t.t),x+44,y+41,w-47,19,C.accent,'left','bold')
}
function drawActionButtons(g, L, me) {
  const y = GH - L.th - 67
  const bw = GW < 660 ? 52 : 64
  const bh = 42
  const items = []
  const myTurn = g.phase === 'play' && g.turn === me.seat
  if (myTurn && g.mode !== 2) {
    const usable=g.skills?.items.filter(x=>!x.reason).length
    if(usable)items.push({text:'技能',usable,onClick:openSkills})
    if(g.skills?.items.some(x=>x.id==='rescue' && !x.reason))
      items.push({text:'解围',onClick:()=>{openSkills();skillDraft={id:'rescue',version:g.version}}})
    if(me.canNorth)items.push({text:'拔北',onClick:()=>gameAction({action:'north'})})
    if (me.tsumo) items.push({ text: '自摸', bg: C.accent, fg: C.bg, onClick: () => gameAction({ action: 'tsumo' }) })
    if (me.canAbortNine) items.push({ text:'九种九牌',size:12,bg:C.card2,onClick:async()=>{
      const table=gameState
      if(await confirmModal('九种九牌','本局流局，连庄并增加一本场，供托保留。','流局','继续打') &&
        gameState && table.roomId===gameRoomId && table.version===gameState.version) gameAction({action:'kyuushu'})
    }})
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
  if (!items.length) return false
  // 操作区避开中央牌河。吃牌显示组合，荣和、自摸共用金色。
  const width=it=>it.tiles?92:it.usable?108:it.text.length>=4?78:bw+3
  const size=list=>list.reduce((a,it)=>a+width(it)+5,0)
  const available=L.cx-108
  let split=0
  if(size(items)>available) {
    for(let i=1;i<items.length;i++)
      if(Math.max(size(items.slice(0,i)),size(items.slice(i)))<Math.max(size(items.slice(0,split)),size(items.slice(split))))split=i
  }
  for(const [left,list] of [[true,items.slice(0,split)],[false,items.slice(split)]]){
    if(!list.length)continue
    const shrink=Math.min(1,available/size(list))
    let x=left?8:GW-6-size(list)*shrink
    for (const it of list) {
      const w=width(it)*shrink-1
      const color=it.usable?'#144642':it.tiles?'#74e7bb':it.text==='碰'?'#80ccf4':it.text.includes('杠')?'#d6b8ff':
        ['自摸','荣和'].includes(it.text)?'#ffcd45':it.text.startsWith('立直')?'#ff8c73':it.text==='跳过'?'#39455e':'#fff1ce'
      const outline=it.usable?C.mint:it.text==='跳过'?'#becee6':'#fff7db'
      ctx.fillStyle='#071823'
      roundRect(x-1,y+3,w+2,bh+1,9);ctx.fill()
      ctx.fillStyle=color
      roundRect(x,y,w,bh,8);ctx.fill()
      ctx.lineWidth=1.6;ctx.strokeStyle=outline;ctx.stroke()
      if(it.usable && w>=78){
        drawText('技能',x+12,y+bh/2,17,C.text,'left','bold')
        ctx.fillStyle=C.mint;roundRect(x+w-33,y+9,24,24,12);ctx.fill()
        drawText(it.usable,x+w-21,y+21,15,C.bg,'center','bold')
      }else if(it.tiles){
        const tw=Math.min(19,(w-21)/3)
        drawText('吃',x+11,y+bh/2,Math.min(16,w/4),'#063728','center','bold')
        it.tiles.forEach((t,i)=>drawTileFace(x+19+i*tw,y+7,tw-1,26,t,false,0))
      }else{
        fitText(it.text,x+w/2,y+bh/2,w-4,it.size||18,it.usable||it.text==='跳过'?'#ffffff':'#142133','center','bold')
      }
      pushRegion(x,y,w,bh,it.onClick)
      x+=w+5
    }
  }
  return split>0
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
let locks=[],locking=false,draftSig='',draftRoom='',recommendations=[],searching=false,searchToken=0
const draftSlot='que_build_v2'
function persistDraft() {
  if (!gameState || gameState.phase!=='build' || meOf(gameState).buildDone || !buildKey) return
  const sig=[buildKey,buildOrder,buildSelection,locks,plans.map(p=>p && p.selection.join('.'))].join('/')
  if(sig===draftSig) return
  draftSig=sig
  draftRoom=gameState.roomId
  remember(draftSlot,{key:buildKey,roomId:draftRoom,...snapshotBuild(),
    plans:plans.map(p=>p && {selection:p.selection,order:p.order,locks:p.locks})})
}
function clearDraft(roomId) {
  if(draftRoom!==roomId) return
  draftRoom=draftSig=''
  searchToken++
  try { wx.removeStorageSync(draftSlot) } catch (_) {}
}
function resumeBuild(g,me) {
  const saved=readLocal(draftSlot)
  if(!Controls.validDraft(saved,me.pool,buildKey)) return
  restoreBuild(saved)
  const byId=new Map(me.pool.map(t=>[t.id,t]))
  ;(saved.plans||[]).slice(0,3).forEach((p,i)=>{
    if(Controls.validDraft({...p,key:buildKey},me.pool,buildKey))
      plans[i]={...p,info:Table.analyze(g,me,p.selection.map(id=>byId.get(id)))}
  })
}
function applySuggestion(row,me) {
  if(!row || !locks.every(id=>row.hand.some(t=>t.id===id))) return
  rememberBuild()
  buildSelection=[].concat(...Table.groups(row.hand,row.info.waits[0])).map(t=>t.id)
  buildOrder=initialOrder.filter(id=>!buildSelection.includes(id))
  locking=false
  overlay=null
  persistDraft()
}
function recommend(g,me,auto) {
  const token=++searchToken,key=buildKey
  const task=Suggest.search(g,me,locks)
  searching=true
  recommendations=[]
  if(!auto) overlay='suggest'
  function step(){
    if (token!==searchToken || key!==buildKey || screen!=='gameplay' || !gameState || gameState.phase!=='build' ||
      meOf(gameState).buildDone || !visible || (!auto && overlay!=='suggest')) {
      if(token===searchToken) searching=false
      return
    }
    const done=task.advance(auto?12:6,auto?100:320)
    if (!done) { setTimeout(step,0); return }
    searching=false
    dirty=true
    recommendations=task.results()
    if (auto && recommendations.length) applySuggestion(recommendations[0],me)
    if (!recommendations.length) wx.showToast({title:'未找到合适组合，请尝试减少锁定',icon:'none'})
  }
  step()
}
function drawSuggestions(g) {
  const me=meOf(g)
  drawText('推荐 · 锁定 '+locks.length+' 张',80,25,15,C.accent,'left','bold')
  if(searching || !recommendations.length) {
    drawText(searching?'正在比较候选牌组…':'未找到听牌，请减少锁定或手动选牌',GW/2,GH/2,16,C.sub,'center')
    return
  }
  const h=Math.min(90,(GH-86)/3)
  recommendations.forEach((row,i)=>{
    const y=54+i*h
    ctx.fillStyle=i%2?C.card:C.card2
    roundRect(14,y,GW-28,h-6,9);ctx.fill()
    drawText(['均衡','高番','宽听'][i],28,y+24,15,C.accent,'left','bold')
    const w=Math.min(28,Math.floor((GW-206)/13)-2,Math.floor((h-35)/1.4))
    row.hand.forEach((t,j)=>drawTileFace(82+j*(w+2),y+5,w,w*1.4,t.t,t.red,0,{highlight:locks.includes(t.id)}))
    const waits=row.info.rows.map(r=>tileName(r.t)+'×'+r.left).join(' ')
    const detail=row.level===2?'达标未见 '+row.wide+' 张':row.level===1?'预计未达番缚':'待牌已见完'
    const best=row.info.best
    fitText(detail+(best?' · 最高 '+best.han+' 番 '+best.points+' 点':'')+' · '+waits,28,y+h-19,GW-160,12,row.level===2?C.text:C.danger,'left')
    button(GW-105,y+h/2-22,74,37,'采用',()=>applySuggestion(row,me),{bg:C.accent,fg:C.bg,size:14})
  })
  drawText('按普通荣和估算 · 优先达标，三种偏好可能选中相同组合',GW/2,GH-17,12,C.sub,'center')
}
function snapshotBuild() {
  return { order:buildOrder.slice(), selection:buildSelection.slice(), locks:locks.slice() }
}
function rememberBuild() {
  edits.push(snapshotBuild())
  if (edits.length>40) edits.shift()
}
function restoreBuild(plan) {
  if (!plan) return
  buildSelection=plan.selection.slice()
  locks=(plan.locks||[]).filter(id=>buildSelection.includes(id))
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
  drawText('组牌方案',80,27,17,C.accent,'left','bold')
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
  if (locks.includes(id) || locks.includes(target)) return null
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
  if(locks.includes(id) || locks.includes(target)) return wx.showToast({title:'请先解除锁定',icon:'none'})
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
    drawClock(g,L.cx-76,L.cy-57,152,46,true)
    drawText(roundLabel(g),L.cx,L.cy+52,14,C.sub,'center')
    drawText('组牌已确认 · 等待对方', L.cx,L.cy+20,18,C.accent,'center')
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
    locks=[];locking=false;searchToken++;searching=false;draftSig=''
    resumeBuild(g,me)
  }
  persistDraft()
  button(126,6,56,31,'方案',busy?null:()=>{overlay='plans'},{size:13,fg:C.accent})
  button(186,6,56,31,'撤销',edits.length&&!busy ? ()=>restoreBuild(edits.pop()) : null,{size:13,fg:edits.length?C.text:C.sub})
  const clockX=Math.max(249,Math.min(L.cx-72,view.barEnd-230))
  drawClock(g,clockX,4,144,36,true)
  const space=view.barEnd-clockX-158
  if(space>=42)fitText(roundLabel(g),view.barEnd-7,21,space,13,C.sub,'right')
  const w = Math.floor(Math.min((GW-28)/17-3, (GH-169)/4.25, 42)), h=Math.round(w*1.4)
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
      const fixed=locks.includes(id)
      drawTileFace(x,y,w,h,tile.t,tile.red,0,{highlight:fixed})
      markBonus(g,tile,x,y,w,h)
      if(fixed) {
        ctx.fillStyle='#704b16';roundRect(x,y,17,16,4);ctx.fill()
        drawText('锁',x+8,y+8,11,C.text,'center')
      }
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
  const low=valid && (!buildHint.best || !buildHint.best.enough)
  const risk=buildHint.rows.some(r=>r.left<=1)
  const sy=GH-69
  fitText(locking?'点选下方手牌锁定或解锁，完成后点左侧按钮':summary+(risk?' · 少牌':''),
    L.cx,sy,GW-224,13,low?C.danger:risk?C.accent:C.text,'center')
  button(14,sy-16,88,32,locking?'完成锁定':'锁定 '+locks.length+' 张',()=>{locking=!locking},{bg:locking?C.accent:C.card2,fg:locking?C.bg:C.text,size:13})
  button(GW-102,sy-16,88,32,'智能推荐',()=>recommend(g,me,false),{bg:C.card2,fg:C.accent,size:13})
  const bw=Math.min(142,(GW-50)/4)
  const btn=(i,name,fn,bg,fg)=>button(L.cx+(i-2)*(bw+6)+3,GH-45,bw,36,name,busy?null:fn,{bg,fg,size:14})
  btn(0,'整理牌',()=>{rememberBuild();buildOrder.sort(sort);buildSelection=[].concat(...buildHint.grouped).map(t=>t.id)})
  btn(1,searching?'计算中…':'自动组牌',()=>recommend(g,me,true))
  btn(2,'重置',()=>{rememberBuild();locks=[];locking=false;buildOrder=initialOrder.slice();buildSelection=[]})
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

function drawBill(g){
  drawText('算分明细',80,24,17,C.accent,'left','bold')
  const r=g.result, list=[]
  const nick=seat=>g.players.find(p=>p.seat===seat)?.nickname
  if(r.type==='ryuukyoku'){
    list.push(r.reason || '荒牌流局',r.abortive?'途中流局 · 不收听牌费':'听牌方和未听牌方各平分 3000 点，全听或全未听不收取')
  }else{
    list.push((r.yaku||[]).map(y=>y.name+' '+y.han+'番').join(' · '))
    const b=r.reveal && Table.bonuses(r.reveal,g.mode)
    if(b&&!r.yakuman)list.push('宝 '+b.normal+' · 赤 '+b.red+' · 里 '+b.ura+' · 拔北 '+(r.north||0))
    list.push(r.parts?.length?r.parts.map(p=>p.name+' '+p.fu).join(' + ')+' = '+r.fu+' 符':'按满贯以上档位计算，符数不影响得点')
    const p=r.payments, honba=r.honba||0
    if(p)list.push('基本点 '+r.base+' · '+(p.ron?'荣和 '+p.ron+' + 本场 '+honba*300:
      (p.tsumoAll?'每家 '+p.tsumoAll:'庄家 '+p.tsumoDealer+' / 闲家 '+p.tsumoNon)+'，每家另付 '+honba*100)+' · 供托 '+(r.sticks||0))
  }
  if(r.skills)list.push('本局消耗（'+(r.skills[0].points?'扣点已计入净变动':'独立技力，不扣点')+'） '+r.skills.map((s,i)=>nick(i)+' '+s.spent).join('  '))
  if(r.final)list.push('顺位分 =（终局点数 − 返点 + 头名奖励）÷ 1000 + 马点')
  for(const p of g.players){
    const f=r.final?.find(q=>q.seat===p.seat),d=r.deltas?.[p.seat]||0
    const s=r.skills?.[p.seat]
    const paid=s?.points?s.spent:0
    const start=s?.opening ?? (p.score-d+paid)
    const deposit=start-paid-(p.score-d)
    const line=f?'('+p.score+' − '+f.target+' + '+f.bonus+') ÷ 1000 + ('+f.uma+') = '+f.points+(f.pool?' · 已含供托 '+f.pool:''):
      start+(paid?' − 技能 '+paid:'')+(deposit?' − 立直 '+deposit:'')+(d<0?' − ':' + ')+Math.abs(d)+' = '+p.score+' 点'
    list.push(nick(p.seat)+'   '+line)
  }
  const h=Math.min(50,(GH-58)/list.length)
  list.forEach((line,i)=>{
    const y=48+i*h
    ctx.fillStyle=i%2?C.card:C.card2;roundRect(14,y,GW-28,h-2,5);ctx.fill()
    fitText(line,26,y+h/2,GW-52,14,i===0?C.accent:C.text,'left')
  })
}
function drawResult(g,L,review=false) {
  const r = g.result || {}
  const ended=g.status==='end'
  const w=Math.min(850,GW-26), x=L.cx-w/2
  const y=44,h=GH-y-10
  const name=s=>g.players.find(p=>p.seat===s).nickname
  const win=r.type==='tsumo'||r.type==='ron'
  const duration=review||!prefs.motion?1:Math.max(0,Math.min(1,(Date.now()-revealAt)*display.speed/560))
  const title=win?name(r.winnerSeat)+(r.type==='tsumo'?'  自摸':'  荣和 · '+name(r.fromSeat)+' 放铳'):'流局'
  ctx.fillStyle='#0b222d'
  roundRect(x,y,w,h,14);ctx.fill()
  ctx.strokeStyle='#8f8861';ctx.lineWidth=1;ctx.stroke()
  ctx.fillStyle='rgba(34,82,82,.42)'
  roundRect(x+3,y+3,w-6,35,11);ctx.fill()
  fitText((review?'上局 · ':ended?'终局 · ':'')+title,x+18,y+21,w*.55,18+4*(1-duration),C.accent,'left','bold')
  const points=win?[r.label && !r.label.includes('番') ? r.label : '',r.han+' 番',r.fu?r.fu+' 符':'',
    r.reveal?'和 '+tileName(r.reveal.win.t):''].filter(Boolean).join('  '):r.abortive?'途中流局 · 庄家连庄':'听牌及得失点'
  fitText(points,x+w-18,y+21,w*.4,14,C.text,'right','bold')
  const th=Math.min(55,Math.floor(h*.155))
  if (win && r.reveal) winningHand(r.reveal,x+18,y+42,w-36,th)
  else if(win) drawText('本局未记录和牌图',L.cx,y+42+th/2,14,C.sub,'center')
  else drawText(r.reason||'流局',L.cx,y+42+th/2,22+4*(1-duration),C.accent,'center','bold')
  const by=y+th+60
  if (win) {
    const bonus = r.reveal && Table.bonuses(r.reveal,g.mode)
    const parts=(r.yaku||[]).filter(item=>!bonus || item.name!=='宝牌').map(item=>item.name+' '+item.han+'番')
    if(bonus && !r.yakuman) parts.push('宝 '+bonus.normal,'赤 '+bonus.red,'里 '+bonus.ura+(r.north?' · 拔北 '+r.north:''))
    const pages=Math.max(1,Math.ceil(parts.length/5))
    const page=reviewPage%pages
    fitText(parts.slice(page*5,page*5+5).join('   ·   '),x+20,by,w-(pages>1?125:40),13,C.text,'left')
    if(pages>1) button(x+w-93,by-14,78,28,'番型 '+(page+1)+'/'+pages,()=>reviewPage++,{size:12,bg:C.card2})
  } else {
    const names=g.players.filter(p=>r.tenpai && r.tenpai[p.seat]).map(p=>p.nickname)
    fitText(r.abortive?'不收听牌费 · 供托保留 · 下局加一本场':names.length?'听牌  '+names.join('、'):'无人听牌',L.cx,by,w-40,14,C.text,'center')
  }
  const rank=p=>r.final && r.final.find(f=>f.seat===p.seat)
  const order=g.players.slice().sort((a,b)=>r.final?rank(a).rank-rank(b).rank:b.score-a.score)
  const rh=Math.min(32,(GH-65-by-10)/order.length)
  order.forEach((p,i)=>{
    const py=by+13+rh*(i+.5)
    const f=rank(p), skill=r.skills?.[p.seat]
    const d=skill?.opening!=null?p.score-skill.opening:(r.deltas?.[p.seat]||0)+(f?.pool||0)
    ctx.fillStyle=p.seat===g.meSeat?'#1d514c':p.seat===r.winnerSeat?'#443e2d':'#122f3e'
    roundRect(x+14,py-rh/2,w-28,rh-2,5);ctx.fill()
    drawText((i+1)+'位',x+27,py,12,C.accent,'left','bold')
    const summary=r.hands?.find(row=>row.seat===p.seat)
    fitText(p.seat===g.meSeat?'我':p.nickname.replace(/^人机·/,''),x+61,py,summary?66:w-345,14,C.text,'left','bold')
    if(summary){
      if(skill){
        const times=Object.values(skill.uses).reduce((a,n)=>a+n,0)
        fitText((skill.points?'已扣 ':'技力 ')+skill.spent+' · '+times+' 次'+(skill.victim?' · 受锁 '+skill.restricted+' 巡':''),x+133,py,Math.min(180,w-380),13,C.accent,'left')
        if(w>=720)handStrip(summary,x+315,py,w-590,rh-6)
      }else handStrip(summary,x+132,py,w-405,rh-6)
      pushRegion(x+14,py-rh/2,w-28,rh-2,()=>{overlay=review?'lastHands':'hands'})
    }
    if(!ended && !review) {
      const ready=(g.nextReady||[]).includes(p.seat)
      drawText(ready?'已确认':'待确认',x+w-215,py,12,ready?'#7fe6b1':C.accent,'right')
    }
    if(f) fitText('顺位分 '+(f.points>0?'+':'')+f.points,x+w-187,py,72,12,C.sub,'right')
    fitText((skill?'净 ':'')+(d>0?'+':'')+d,x+w-119,py,70,14,d>0?C.mint:d<0?C.danger:C.sub,'right','bold')
    drawText(Math.round(p.score-d*Math.pow(1-duration,3))+' 点',x+w-25,py,14,C.text,'right','bold')
  })
  const bottom=GH-55
  if(review) {
    if(r.hands)button(L.cx-170,bottom,150,33,'全员手牌',()=>{overlay='lastHands'},{size:14,fg:C.accent})
    button(L.cx+6,bottom,150,33,'返回牌桌',()=>{overlay=null;reviewPage=0},{bg:C.card2,size:14})
  } else {
    const primary={bg:C.accent,fg:C.bg,size:14,weight:'bold'}
    if (ended) {
      button(x+16,bottom,115,33,'返回首页',()=>goHome(),{size:14})
      const pool=r.final && r.final[0].pool
      fitText('含马点、返点'+(pool?' · 供托 '+pool:''),L.cx,bottom+16,w-328,11,C.sub,'center')
      button(x+w-172,bottom,156,40,busy?'正在续局…':'原班再来一局',rematch,primary)
    } else {
      const ready=g.nextReady||[]
      const mine=ready.includes(g.meSeat)
      const remaining=g.nextDeadline?Math.max(0,Math.ceil((g.nextDeadline-Controls.clock())/1000)):120
      const open=room && room.dissolveVote && room.dissolveVote.status==='open'
      const voted=open && room.dissolveVote.votes && room.dissolveVote.votes[state.openid]!=null
      button(x+16,bottom,98,34,voted?'等待表决':open?'解散投票':'解散房间',voted?null:open?()=>handleRoomVote(room,true):proposeDissolve,
        {bg:'transparent',border:C.line,fg:'#ffc2b5',size:13})
      if(g.previous) button(333,6,55,32,'上局',()=>{overlay='review';reviewPage=0},{size:12})
      fitText('已确认 '+ready.length+'/'+g.players.length+' · '+remaining+' 秒后解散',L.cx-12,bottom+17,w-288,13,
        remaining<=20?C.danger:C.accent,'center','bold')
      button(x+w-147,bottom,131,40,busy?'提交中…':mine?'已确认 · 等待中':'下一局',
        busy || mine || !remaining?null:()=>gameAction({action:'next'}),mine?{bg:C.card2,fg:C.sub,size:13}:primary)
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
    case 'skill': {
      const mark=e.seat===g.meSeat && e.skill==='scout' && g.skills?.marks.slice(-1)[0]
      return name(e.seat)+' · '+e.name+(mark?' '+name(mark.target)+' '+tileName(mark.t):'')+(e.target!=null?' → '+name(e.target):'')+' −'+e.cost
    }
    case 'north': return name(e.seat)+' 拔北'
    case 'discard': {
      const skill=logs[logs.length-2]
      const special=skill?.type==='skill' && skill.seat===e.seat && ['seal','cicada'].includes(skill.skill)
      return name(e.seat)+(special?' · '+skill.name:'')+' 打出 '+tileName(e.tile)+(e.riichi?'（立直）':'')
    }
    case 'call': return name(e.seat) + ' ' + ({ chi: '吃', pon: '碰', kan: '杠' }[e.kind] || e.kind) + '了 ' + src(e.from) + ' 的 ' + tileName(e.tile)
    case 'riichi': return name(e.seat) + ' 立直！'
    case 'tsumo': return name(e.seat) + ' 自摸 ' + e.han + ' 番'
    case 'ron': return e.seats.map(name).join('、') + ' 荣和 ' + tileName(e.tile)
    case 'kan': return name(e.seat) + (e.kind === 'ankan' ? ' 暗杠 ' : ' 补杠 ') + tileName(e.tileType)
    case 'deal': {
      const m=meOf(g)?.magic?.incoming
      if(m)return '暗市换入 '+(m.red?'赤':'')+tileName(m.t)+' · 仅自己可见'
      if(g.skills?.marketResult?.startsWith('不足三家'))return '暗市不足三家 · 未交换，未扣费'
      return '新的一局开始'
    }
    case 'buildDone': return '双方组牌完成'
    default: return ''
  }
}

const themes = [
  ['松绿','#04282d','#0e534e','#176e5d'],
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
  fillWindow()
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
  if (feltPattern) { ctx.fillStyle=feltPattern; fillWindow() }
}
let feltTried=false, feltPattern=null
function drawMotion() {
  if (flight && flight.to) {
    const { from, to, tile, progress } = flight
    const n=1-Math.pow(1-progress,3)
    const mix=(a,b)=>a+(b-a)*n
    drawTileFace(mix(from.x,to.x),mix(from.y+10,to.y)-Math.sin(progress*Math.PI)*26,
      mix(from.w,to.w),mix(from.h-12,to.h),tile.t,tile.red,0,{highlight:true})
  }
}
// 同一种牌只算一次，手牌和副露未变时复用结果。
let readyKey='', readyTypes=new Set()
function readyDiscards(g,me){
  if(g.mode===2 || g.phase!=='play' || g.turn!==me.seat || me.hand.length!==14-3*me.melds.length)return null
  const key=JSON.stringify([g.mode,me.hand.map(t=>t.t),me.melds.map(m=>m.tiles.map(t=>t.t))])
  if(key!==readyKey){
    readyKey=key
    readyTypes=new Set()
    const seen=new Set()
    for(const tile of me.hand){
      if(seen.has(tile.t))continue
      seen.add(tile.t)
      const hand=me.hand.filter(t=>t!==tile)
      if(M.legalWaits(hand,me.melds,g.mode).length)readyTypes.add(tile.t)
    }
  }
  return readyTypes
}

function selectionHint(g,me) {
  if (pendingDiscard || g.mode===2 || selectedTileId==null || g.turn!==me.seat || g.phase!=='play') return ''
  const key=[g.roomId,g.version,g.discardCount,selectedTileId,riichiMode,me.hand.map(t=>t.id)].join('/')
  if (key!==waitKey) {
    waitKey=key
    const discard=me.hand.find(t=>t.id===selectedTileId)
    if(!discard){waitKey='';return ''}
    waitInfo=Coach.analyze(g,me,discard,riichiMode && me.canRiichi)
    coachPage=0
  }
  if (!waitInfo.waits.length) return waitInfo.sh+' 向听 · '+waitInfo.rows.length+' 种 '+waitInfo.left+' 张'
  return '听 '+waitInfo.rows.length+' 种 · 未见 '+waitInfo.left+' 张'
}

let coachPage=0
function drawWaits(L,advice,usesLeft){
  const rows=waitInfo.rows.slice(0,7)
  const cols=Math.max(1,rows.length),h=80
  const w=Math.min(L.cx-143,Math.max(141,cols*29+10))
  const x=usesLeft?L.cx-w/2:Math.max(38,Math.min(L.cx-110-3*(L.rth+2)-w,88)),y=usesLeft?45:GH-L.th-21-h
  // 选牌时保留整片河区。两侧都有响应按钮时只留摘要，普通小屏保留七种进张及未见数。
  if(usesLeft){
    const bw=Math.min(150,L.sideWidth)
    button(GW-38-bw,L.cy+20,bw,34,advice+' ›',()=>{overlay='coach'},{size:13,border:C.mint,fg:C.accent})
    return
  }
  if(w>L.sideWidth){
    const bw=Math.min(204,L.cx-119),by=GH-L.th-71
    ctx.fillStyle='#0a2632';roundRect(8,by,bw,49,8);ctx.fill()
    ctx.strokeStyle=C.mint;ctx.lineWidth=1;ctx.stroke()
    fitText(advice+' ›',8+bw/2,by+9,bw-6,12,C.accent,'center','bold')
    rows.forEach((r,i)=>{
      const px=8+(i+.5)*bw/cols
      drawTileFace(px-7,by+17,14,18,r.t,false,0)
      drawText('×'+r.left,px,by+43,10,r.left?C.mint:C.danger,'center','bold')
    })
    pushRegion(8,by,bw,49,()=>{overlay='coach'})
    return
  }
  ctx.fillStyle='#0a2632';roundRect(x,y,w,h,8);ctx.fill()
  ctx.strokeStyle='#64f7c9';ctx.lineWidth=1.5;ctx.stroke()
  fitText(advice,x+w/2,y+12,w-6,12,C.accent,'center','bold')
  rows.forEach((r,i)=>{
    const cw=(w-6)/cols,cx=x+3+cw*(i+.5),tw=Math.min(17,cw-2)
    drawTileFace(cx-tw/2,y+21,tw,22,r.t,false,0)
    drawText('×'+r.left,cx,y+52,11,r.left?'#95ffda':'#ff9a8a','center','bold')
  })
  const tags=[...new Set(waitInfo.rows.map(r=>r.state).filter(Boolean))]
  fitText((tags.join('/')||'有效进张')+' · 点看明细 ›',x+w/2,y+68,w-7,11,C.text,'center')
  pushRegion(x,y,w,h,()=>{overlay='coach'})
}
function drawCoach(g){
  if(!waitInfo)return
  const win=waitInfo.waits.length>0,rows=waitInfo.rows
  drawText(win?'听牌估算':'有效进张',80,24,17,C.accent,'left','bold')
  const danger=waitInfo.danger
  const summary=(win?'听牌':waitInfo.sh+' 向听')+' · '+rows.length+' 种 / 未见 '+waitInfo.left+' 张'
  const scout=danger.near?' · '+POS_NAME[posOf(g,danger.near.target)]+'持有'+tileName(danger.near.t)+' · '+danger.hint:
    g.skills?.marks.length?' · 已扣除侦察牌':''
  fitText(summary+'    舍牌风险估计 · '+danger.mark+scout+(g.settings.washizu?' · 对手亮出同牌 '+danger.exposed+' 张':''),18,63,GW-36,14,C.text,'left')
  const n=win?Math.max(3,Math.floor((GH-133)/41)):14
  const pages=Math.max(1,Math.ceil(rows.length/n))
  rows.slice(coachPage*n,coachPage*n+n).forEach((r,i)=>{
    const w=win?GW-36:(GW-36)/7,x=18+(win?0:i%7)*w,y=82+(win?i*41:Math.floor(i/7)*65)
    ctx.fillStyle=i%2?C.card:C.card2;roundRect(x,y,w-2,win?38:59,6);ctx.fill()
    drawTileFace(x+9,y+4,20,28,r.t,false,0)
    drawText('余 '+r.left,x+(win?40:9),y+(win?19:46),13,C.text)
    if(!win)return
    drawText(r.state,x+90,y+19,13,r.state==='有役'?'#83ffcf':C.accent)
    if(r.left){
      drawText('荣和  '+r.ron,x+w*.31,y+19,13,C.text)
      drawText('自摸  '+r.draw,x+w*.65,y+19,13,C.text)
    }
  })
  fitText(win?'按普通和牌估算，不含里宝、偶发役、本场和供托。自摸显示总收入。':'进张按向听数减少计算，未见张数含对手暗牌与王牌。',18,GH-23,GW-150,12,C.sub,'left')
  if(pages>1)button(GW-122,GH-41,106,34,'翻页 '+(coachPage+1)+'/'+pages,()=>{coachPage=(coachPage+1)%pages},{size:13})
}

let skillDraft=null, skillTap=null
function openSkills(){
  riichiMode=false
  selectedTileId=null
  skillDraft=null
  overlay='skills'
}
function tideHint(skills){
  const g=skills?.tideGuide
  if(!g)return ''
  const face=t=>(t.red?'赤':'')+tileName(t.t)
  if(g.kind==='forced')return '只能摸切，建议省下点棒'
  if(g.kind==='before')return g.other?
    '常规打'+face(g.usual)+'，也可打'+face(g.other)+'换听口':'暂时不易换听口，建议先留点棒'
  const now=face(g.cut)
  const cut=g.kind==='keep'?'仍可打'+now:g.kind==='shape'?'打'+now+'留进张':
    (g.riichi?'可立直打':'可打')+now+(g.furiten?' · 振听限自摸':'')
  return '预计'+face(skills.tide)+' · '+cut+' · 可能改序'
}
function drawSkills(g,me){
  const menu=g.skills
  if(!menu)return
  const w=Math.min(744,GW-28), mid=GW/2, x=mid-w/2, d=skillDraft
  const cash=g.settings.economy==='B',currency=cash?'点':'技力'
  const names=seat=>POS_NAME[posOf(g,seat)]
  const item=d && menu.items.find(it=>it.id===d.id)
  const tag=(cash?'直接扣点':'技力')+' '+menu.funds
  const status=me.delegated?'托管中':busy?'提交中':''
  const close=()=>{overlay=null;skillDraft=null}
  button(x,7,68,36,'关闭',close,{size:14,border:C.line})
  drawText(d?item.name:'选择技能',x+81,25,18,C.text,'left','bold')
  const clockX=Math.min(view.barEnd-153,x+w-205)
  fitText(tag,clockX-16,25,clockX-x-170,16,C.accent,'right','bold')
  drawClock(g,clockX,6,144,38,true)
  const rules={
    scout:'顺查至多两张 · 每家最多追踪四张',
    reforge:'暗弃补牌，本巡只可出牌',
    rollback:'以手牌换回一张自己的河牌',
    pact:'改摸岭上自摸加一番 · 余 '+menu.remaining+' 张',
    lock:'强制摸切 '+menu.duration+' 巡 · 每半庄一次',
    ...Object.fromEntries(Object.entries(tips).slice(6).map(([id,v])=>[id,v[0]])),
    rescue:'现在摸切解锁，或留牌下巡摸切'
  }
  const detail={
    ...Object.fromEntries(Object.entries(tips).slice(6).map(([id,v])=>[id,v[1]])),
    scout:'从所选位置顺查，末尾回到开头。每家最多追踪四张，仅你可见，离手即失效。',
    reforge:'第 1 / 2 / 3 次摸牌起最多换 1 / 2 / 3 张。暗弃不计振听，本巡只能出牌。',
    rollback:'上排选河牌，下排选手牌。替换牌计振听，旧振听保留至再摸。本巡只能出牌。',
    pact:'立直后从下一摸生效，最多改摸四次。与真实杠共用岭上牌，开杠优先。',
    lock:'第 2 次摸牌起选未立直者。每人每局只受锁一次，仍可合法暗杠、有役和牌。',
    rescue:'余锁至少两巡时可用。确认后再选舍牌，解除前不能立直或鸣牌。超时默认摸切。'
  }
  if(!d){
    const h=Math.min(90,(GH-104)/3), cw=(w-10)/2
    fitText((cash?'直接从点棒扣除':'本局预算 '+menu.budget)+(g.settings.format?'   ·   每巡一技，暗市单计':'   ·   每巡一技')+'   ·   取消免费，计时继续',x,61,w,13,C.sub,'left')
    const selectSkill=it=>{skillDraft={id:it.id,ids:[],version:g.version}}
    menu.items.forEach((it,i)=>{
      const px=x+(i%2)*(cw+10), py=77+Math.floor(i/2)*h
      const reason=status || it.reason, active=!reason
      ctx.fillStyle=active?'#134741':C.card
      roundRect(px,py,cw,h-7,10);ctx.fill()
      ctx.lineWidth=1;ctx.strokeStyle=active?'#479e85':'#244550';ctx.stroke()
      const badge=reason || (it.id==='reforge'?'可换 '+it.max+' 张':'可用 ›')
      ctx.fillStyle=active?'#205e53':'#102b36'
      roundRect(px+cw-98,py+8,88,23,6);ctx.fill()
      fitText(badge,px+cw-54,py+20,82,13,active?C.mint:C.sub,'center','bold')
      drawText(it.name,px+13,py+20,16,active?C.text:'#d1dfdf','left','bold')
      const price=Array.isArray(it.cost)?it.cost[0]+' 起':it.cost
      fitText(price,px+21+it.name.length*16,py+20,cw-122-it.name.length*16,15,active?C.accent:C.sub,'left','bold')
      fitText(rules[it.id],px+13,py+h-24,cw-26,13,active?'#d6f1e9':C.sub,'left')
      pushRegion(px,py,cw,h-7,()=>selectSkill(it))
    })
    const notes=menu.marks.map(m=>names(m.target)+' '+(m.red?'赤':'')+tileName(m.t))
    const states=g.players.map(p=>(p===me?'我':names(p.seat))+' '+(p.magic.lock?'锁'+p.magic.lock+'巡':
      p.magic.pact?'契约余'+Math.min(p.magic.pact,menu.remaining):p.riichi?'立直':p.magic.wind!=null?'借'+names(p.magic.wind):p.magic.usedLock?'锁已用':g.settings.format?'正常':'锁未用'))
    if(menu.items.length===5){
      const px=x+cw+10,py=77+2*h
      const tide=menu.tide,got=me.magic.incoming
      const face=t=>(t.red?'赤':'')+tileName(t.t)
      const clues=[tide?'预计 '+face(tide):'',got?'换入 '+face(got):'',...notes].filter(Boolean)
      drawText(g.settings.format?'本家情报':'私有侦察  '+notes.length,px+12,py+19,13,C.mint,'left','bold')
      fitText(clues.join('  ·  ') || menu.marketResult || '已知牌会从进张余量中扣除',px+12,py+h-25,cw-24,12,C.sub,'left')
    }
    fitText(notes.length&&menu.items.length===6?'已查  '+notes.join('   '):states.join('      '),mid,GH-16,w,13,C.sub,'center')
    return
  }
  fitText(detail[d.id],x,62,w,14,C.text,'left')
  const top=82, bottom=GH-63, gap=(bottom-top)/2
  const blocked=status || item.reason
  function tiles(rows,y,selected,choose,hidden){
    const tw=Math.min(51,w/rows.length,(gap-10)*.72)
    rows.forEach((r,i)=>{
      const px=mid+(i-rows.length/2)*tw, py=y+(gap-tw*1.34)/2
      const on=selected(r),lift=on?5:0
      if(on){
        ctx.fillStyle=C.accent
        roundRect(px,py-8,tw,tw*1.34+10,5);ctx.fill()
      }
      if(hidden && !r.face){
        drawTileBack(px+2,py-lift,tw-4,tw*1.34,0)
        ctx.fillStyle='#10483d';roundRect(px+tw*.2,py+tw*.67-lift-11,tw*.6,22,6);ctx.fill()
        drawText(String(r.index+1),px+tw/2,py+tw*.67-lift,14,C.text,'center','bold')
      }else{
        const t=r.face||r
        drawTileFace(px+2,py-lift,tw-4,tw*1.34,t.t,t.red,0,{})
      }
      if(!blocked && !r.disabled)pushRegion(px,py-7,tw,tw*1.34+10,()=>choose(r))
    })
  }
  let ready=true,summary=rules[d.id],scanned=[]
  if(d.id==='scout'||d.id==='lock'){
    const bw=(w-16)/3, scout=d.id==='scout'
    menu.targets.forEach((t,i)=>{
      const why=scout?(!t.slots.length?'已查完':t.scan===0?'追踪已满':''):t.reason
      const p=g.players[t.seat], on=d.target===t.seat
      const hint=scout?(p.riichi?(p.seat===g.dealer?'庄家立直':'立直')+' · 现物 '+Coach.safeKinds(me,[p])+' 种':
        p.melds.length>=2?'副露 '+p.melds.length+' 组':t.slots.length+' 张未知'):p.nickname
      button(x+i*(bw+8),top+gap/2-22,bw,44,names(t.seat)+' · '+(why||hint),!why && !blocked?()=>{
        d.target=t.seat;delete d.slot
      }:null,{bg:on?'#185749':C.card,border:on?C.mint:C.line,fg:why?C.sub:on?C.mint:C.text,size:15})
    })
    ready=d.target!=null
    summary=ready?names(d.target)+' · 强制摸切 '+menu.duration+' 巡':'请选择对手'
    if(scout && ready){
      const {slots,scan=1}=menu.targets.find(t=>t.seat===d.target)
      const i=slots.indexOf(d.slot)
      if(i>=0)scanned=Array.from({length:scan},(_,k)=>slots[(i+k)%slots.length])
      summary=names(d.target)+(i<0?' · 选起点':scan===1?' · 只查 1 张，原价':' · 查第 '+scanned.map(v=>v+1).join('、')+' 张')
      tiles(Array.from({length:g.players[d.target].handCount},(_,index)=>{
        const shown=g.players[d.target].shown
        const face=shown?.slot===index?shown:menu.marks.find(m=>m.target===d.target && m.slot===index)
        return {index,face,disabled:!!face}
      }),top+gap,r=>scanned.includes(r.index),r=>{d.slot=r.index},true)
      ready=scanned.length>0
    }else fitText(blocked||summary,mid,top+gap*1.5,w,16,C.accent,'center')
  }else if(d.id==='wind'){
    for(const delta of [1,2]){
      const seat=(me.seat+delta)%4,chosen=d.target===seat
      button(mid+(delta-1.5)*w*.41-w*.19,top+gap-25,w*.38,50,names(seat)+' · '+g.players[seat].nickname,
        blocked?null:()=>{d.target=seat},{fg:chosen?C.mint:C.text,border:chosen?C.mint:C.line,bg:chosen?'#185749':C.card})
    }
    ready=d.target!=null
    summary=ready?'借吃 '+names(d.target)+' 一次':'选下家或对家'
  }else if(d.id==='seal'||d.id==='cicada'){
    const two=d.id==='cicada',n=two?2:1
    const tilesById=d.ids.map(id=>me.hand.find(t=>t.id===id))
    const label=t=>t?(t.red?'赤':'')+tileName(t.t):'待选'
    summary=two?'主 '+label(tilesById[0])+'  /  备 '+label(tilesById[1]):'封鸣 '+label(tilesById[0])
    fitText(summary+'   ·   '+(two?'先主后备，再点取消':'确认后立即打出'),mid,top+gap*.47,w,18,C.accent,'center','bold')
    const legal=me.hand.filter(t=>!me.forbidden?.includes(t.t) && (!(me.riichi||me.magic.lock) || t.id===me.drawnId))
    tiles(legal,top+gap,r=>d.ids.includes(r.id),r=>{
      if(d.ids.includes(r.id))d.ids=d.ids.filter(x=>x!==r.id)
      else if(n===1)d.ids=[r.id]
      else if(d.ids.length<2)d.ids.push(r.id)
    })
    ready=d.ids.length===n
  }else if(d.id==='tide' || d.id==='market' || d.id==='swallow'){
    const hint=d.id==='tide' && tideHint(menu)
    if(hint && !blocked){
      fitText(hint,mid,top+gap*.72,w,19,C.accent,'center','bold')
      fitText(menu.tideGuide.buy?'有不同进张路线，可考虑付费再决定':'改打机会有限，取消不扣点',
        mid,top+gap*1.32,w,15,C.sub,'center')
    }else fitText(blocked || '只在本人界面显示预计下一摸',mid,top+gap,w,18,C.accent,'center')
  }else if(d.id==='reforge'){
    const prices=item.cost.map((v,i)=>(i+1)+' 张  '+v)
    prices.forEach((s,i)=>drawText(s,mid+(i-1)*w*.27,top+gap*.5,16,i>=item.max?C.sub:d.ids.length===i+1?C.accent:C.text,'center','bold'))
    tiles(me.hand,top+gap,r=>d.ids.includes(r.id),r=>{
      if(d.ids.includes(r.id))d.ids=d.ids.filter(id=>id!==r.id)
      else if(item.max===1)d.ids=[r.id]
      else if(d.ids.length<item.max)d.ids.push(r.id)
    })
    ready=!!d.ids.length
    summary='已选 '+d.ids.length+' / '+item.max+' 张'+(!cash?' · 与回溯二选一':'')
  }else if(d.id==='rollback'){
    const page=d.page||0, river=menu.river.slice(page*12,page*12+12)
    if(!river.length)drawText('没有可换回的普通河牌',mid,top+gap/2,15,C.sub,'center')
    tiles(river.map(i=>({...me.discards[i],index:i})),top,r=>d.river===r.index,r=>{d.river=r.index})
    if(menu.river.length>12)button(x+94,GH-51,76,41,'翻河牌',()=>{d.page=(page+1)%Math.ceil(menu.river.length/12);delete d.river},{size:13})
    tiles(me.hand,top+gap,r=>d.tileId===r.id,r=>{d.tileId=r.id})
    ready=d.tileId!=null && d.river!=null
    summary=ready?tileName(me.hand.find(t=>t.id===d.tileId).t)+' 换回 '+tileName(me.discards[d.river].t):'选一张河牌和手牌'
  }else if(d.id==='rescue'){
    const draw=me.hand.find(t=>t.id===me.drawnId)
    const tile=draw?(draw.red?'赤':'')+tileName(draw.t):'摸牌'
    summary='强锁 '+me.magic.lock+' 巡 · 确认后选牌'
    const cw=(w-12)/2
    for(const [i,title,note] of [[0,'打出新摸的'+tile,'这次摸切后立即解锁'],[1,'打出其他手牌','保留'+tile+'，下巡必须摸切']]){
      const px=x+i*(cw+12)
      ctx.fillStyle=C.card;roundRect(px,top+gap/2-8,cw,gap+16,10);ctx.fill()
      fitText(title,px+cw/2,top+gap-14,cw-14,18,C.accent,'center','bold')
      fitText(note,px+cw/2,top+gap+16,cw-14,15,C.text,'center')
    }
  }else{
    drawText(rules[d.id],mid,top+gap-12,19,C.accent,'center','bold')
    drawText('共用岭上还剩 '+menu.remaining+' 张',mid,top+gap+22,15,C.sub,'center')
  }
  const cost=Array.isArray(item.cost)?item.cost[d.ids.length-1]||item.cost[0]:item.cost
  const disabled=blocked || !ready
  button(x,GH-51,86,41,'取消',()=>{skillDraft=null},{size:15,border:C.line})
  const sx=x+(d.id==='rollback' && menu.river.length>12?180:100)
  const sw=x+w-183-sx
  fitText(blocked||summary,sx+sw/2,GH-40,sw,14,blocked?C.danger:C.text,'center','bold')
  const count=item.left==null?'可跨巡使用':(d.id==='lock'||d.id==='cicada')?'每半庄一次':'每局一次'
  fitText(count+' · '+(disabled?'消耗 '+cost:'用后余 '+(menu.funds-cost))+currency,sx+sw/2,GH-20,sw,13,C.sub,'center')
  button(x+w-170,GH-51,170,41,disabled?(blocked?'暂不可用':'等待选择'):'确认 · '+cost+currency,disabled?null:async()=>{
    if(d.version!==gameState?.version || busy)return
    close()
    const result=await gameAction({action:'skill',id:d.id,ids:d.ids,target:d.target,slot:d.slot,
      tileId:d.tileId,river:d.river,expectedVersion:d.version})
    if(!result?.skills)return
    const faces=result.skills.marks.filter(m=>m.target===d.target && scanned.includes(m.slot))
    const done=result.log.some(e=>e.type==='skill' && e.seat===me.seat && e.skill===d.id && e.seq>(g.log[g.log.length-1]?.seq||0))
    const feedback=faces.length?names(d.target)+' '+faces.map(m=>(m.red?'赤':'')+tileName(m.t)).join('、'):
      d.id==='tide' && result.skills.tide?'预计 '+(result.skills.tide.red?'赤':'')+tileName(result.skills.tide.t):
      d.id==='rescue'?'摸切解锁，留牌则下巡摸切':d.id==='cicada'?'已按规则出牌':summary
    // 避免下一帧的简短公共日志把刚确认的私人结果覆盖掉。
    if(done)lastLogText=logText(result)
    showToast(done?item.name+' · '+feedback+' · 余 '+result.skills.funds+currency:'本巡已结束')
  },{size:15,bg:disabled?C.card:C.accent,fg:disabled?C.sub:C.bg,weight:'bold'})
}
let kitChoice=null
function drawOpening(g,me){
  const pick=g.phase==='draft', market=g.phase==='market'
  const key=[g.roomId,g.phase,g.round.kyoku,g.round.honba,g.discardCount].join('/')
  if(kitChoice?.key!==key)kitChoice={key,ids:[],focus:null}
  const d=kitChoice,c=g.choice
  const width=Math.min(850,GW-24),mid=GW/2,x=mid-width/2
  const cash=g.settings.economy==='B',unit=cash?'点':'技力'
  const go=(data)=>{if(!busy && !reconnecting && !netDown)gameAction(data)}
  const enabled=!busy && !reconnecting && !netDown && !me.delegated
  const available=enabled && (!c || c.waiting)
  const title=pick?formats[g.settings.format]:market?'暗市 · 开局交换':'燕返 · 摸牌前'
  const accent={bg:C.accent,fg:C.bg,weight:'bold',size:15}
  ctx.fillStyle='rgba(4,21,29,.88)'
  fillWindow()
  button(6,6,55,32,'菜单',()=>{overlay='menu'},{size:13})
  const right=Math.min(view.barEnd-4,GW-(wx.localTable && (GW<830 || GH<510)?84:14))
  drawText(title,72,22,17,C.text,'left','bold')
  if(netDown || reconnecting || gameFailCount)button(right-93,6,90,32,'重连',reconnectNow,{fg:C.danger})
  else{
    const count=secondsLeft(g.autoDeadline)
    fitText(busy?'提交中':count+' 秒',right,22,72,15,count<=5?C.danger:C.accent,'right','bold')
  }
  if(me.delegated)button(right-185,6,98,32,'取消托管',()=>go({action:'delegate',enabled:false}),{size:13})
  else fitText(pick?(cash?'B 扣点 · 40000':'A 每局 6500 技力')+'  /  '+c.items.length+' 选 5':
    market?'成交才扣 '+c.cost+unit:'放弃这次正常摸牌',right-83,22,Math.max(118,right-264),14,C.mint,'right','bold')
  if(pick){
    const ids=c.waiting?d.ids:c.selected
    const rows=Math.ceil(c.items.length/4),gap=6
    const h=Math.min(112,(GH-146)/rows),w=(width-3*gap)/4
    const top=46+Math.max(0,(GH-146-h*rows)*.35)
    const focus=c.items.find(it=>it.id===d.focus)
    for(const [i,it] of c.items.entries()){
      const px=x+i%4*(w+gap),py=top+Math.floor(i/4)*h
      const selected=ids.includes(it.id),on=focus===it
      ctx.fillStyle=selected?'#155346':C.card
      roundRect(px,py,w,h-gap,9);ctx.fill()
      ctx.lineWidth=on?2:1
      ctx.strokeStyle=on?C.accent:selected?C.mint:'#30505b';ctx.stroke()
      const price=Array.isArray(it.cost)?it.cost[0]+'起':it.cost
      const thick=w>156
      const line1=py+(h-gap)*.32,line2=py+(h-gap)*.73
      fitText(it.name,px+10,line1,w-65,thick?18:15,C.text,'left','bold')
      fitText(price,px+w-9,line1,50,thick?16:13,C.accent,'right','bold')
      fitText(tips[it.id][0],px+10,line2,w-32,thick?14:12,selected?'#c2f5df':C.sub,'left')
      drawText(selected?'✓':'+',px+w-14,line2,16,selected?C.mint:C.sub,'center','bold')
      pushRegion(px,py,w,h-gap,()=>{
        d.focus=it.id
        if(available)d.ids=toggleSkill(d.ids,it.id)
      })
    }
    const full=ids.length===5
    const replace=full && focus && !ids.includes(focus.id) && c.waiting
    const msg=focus?(Array.isArray(focus.cost)?focus.cost.join(' / ')+' · ':'')+tips[focus.id][1]:
      '解围需有人发动强锁，计入五项。点卡选择，再点移除。未确认超时使用推荐搭配。'
    fitText(msg,mid,GH-83,width,15,C.text,'center')
    button(x,GH-58,99,44,'推荐搭配',available?()=>{d.ids=c.recommended.slice();d.focus=null}:null,{fg:C.mint,size:14,border:C.line})
    fitText('已选 '+ids.length+' / 5',x+116,GH-46,width-300,16,C.accent,'left','bold')
    fitText(!c.waiting?'已锁定 · 等待其他玩家':replace?'已满，先点已选项移除':full?'本半庄锁定 · 再点已选可换':'超时采用推荐搭配',x+116,GH-24,width-292,13,C.sub,'left')
    const ok=available && full
    button(x+width-164,GH-58,164,44,!c.waiting?'已确认':full?'确认五技':'还需 '+(5-ids.length)+' 项',ok?()=>go({action:'draft',ids:ids.slice()}):null,ok?accent:{fg:C.sub})
    return
  }
  const canSelect=!market || c.waiting
  const legal=market?[]:g.skills.recent
  const records=me.discards.map((t,i)=>({...t,i})).slice(-3)
  const cost=market?c.cost:g.skills.items.find(it=>it.id==='swallow').cost
  const info=market?c.waiting?'选一张交出，至少三家参与才随机互换。确认后不可改，超时跳过。':
    c.eligible?'已确认，等待其他玩家。交换来源保密。':'等待暗市结束，庄家尚未摸牌。':
    '仅可取最近三次仍在河里的牌。明示到离手，保留振听，本巡不可和、杠或立直。'
  fitText(info,mid,64,width,15,C.text,'center')
  const tiles=(list,cy,maxW,select,active)=>{
    const w=Math.min(maxW,width/list.length),h=1.32*w
    list.forEach((t,i)=>{
      const px=mid+(i-list.length/2)*w,py=cy-h/2
      const on=active(t)
      if(on){ctx.fillStyle=C.accent;roundRect(px,py-7,w,h+6,6);ctx.fill()}
      drawTileFace(px+2,py-(on?5:0),w-4,h,t.t,t.red,0,{})
      if(select && !select(t)){
        ctx.fillStyle='rgba(3,18,28,.75)';ctx.fillRect(px,py,w,h)
        drawText('已离河',px+w/2,cy,12,C.text,'center')
      }else if(select && available)pushRegion(px,py-7,w,h+8,()=>{
        const v=market?t.id:t.i
        d.value=on?null:v
      })
    })
  }
  const label=t=>(t.red?'赤':'')+tileName(t.t)
  if(!market)tiles(records,GH*.375,Math.min(66,GH*.165),t=>legal.includes(t.i),t=>t.i===d.value)
  tiles(me.hand,GH*(market ? .51 : .645),Math.min(60,GH*.159),market && canSelect?()=>true:null,t=>market && t.id===d.value)
  const ready=available && d.value!=null
  if(!canSelect){
    drawText('等待交换结果',mid,GH-46,16,C.mint,'center','bold')
    return
  }
  const selected=market?me.hand.find(t=>t.id===d.value):me.discards[d.value]
  button(x,GH-58,126,44,market?'跳过 · 免费':'正常摸牌',available?()=>go(market?{action:'market',tileId:null}:{action:'draw'}):null,{size:15,border:C.mint})
  fitText(selected?(market?'交出 ':'取回 ')+label(selected):market?'自愿参与 · 至少三家':'不选则正常摸牌',mid-17,GH-36,width-310,15,C.text,'center','bold')
  button(x+width-162,GH-58,162,44,(market?'确认交换':'燕返')+' · '+cost+unit,ready?()=>go(market?
    {action:'market',tileId:d.value}:{action:'skill',id:'swallow',river:d.value}):null,ready?accent:{fg:C.sub})
}
function drawGameplay() {
  if (flight) {
    flight.progress = (Date.now()-flight.at)*display.speed/155
    flight.to=null
    if (flight.progress >= 1) flight=null
  }
  let g = gameState
  if (g && pendingDiscard && pendingDiscard.version === moveStamp(g)) {
    const me = meOf(g)
    const key = g.mode === 2 ? 'queue' : 'hand'
    const tile = me[key].find(t => t.id === pendingDiscard.id)
    if (tile) {
      const tiles=me[key].filter(t=>t!==tile)
      const order=pendingDiscard.order
      if(order)tiles.sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id))
      const next = Object.assign({}, me, { [key]: tiles,
        discards: me.discards.concat(tile), drawnId: null })
      g = Object.assign({}, g, { turn: -1, players: g.players.map(p => p === me ? next : p) })
    }
  }
  panelX = 0
  regions = []
  handRects = []
  drawFelt()
  // 凹口外也绘制桌布，仅按钮与牌面遵守安全区。
  const voting = room && room.dissolveVote && room.dissolveVote.status==='open'
  if(g && (g.choice || g.phase==='before' && g.meSeat===g.turn)){
    if(overlay==='skills')overlay=null
    drawOpening(g,meOf(g))
    if(overlay)drawOverlay(g)
    return
  }
  const L=layout()
  const step=g && g.phase==='build'?60:L.step
  button(6,6,step-4,31,g && g.status==='end'?'首页':voting?'投票 '+secondsLeft(room.dissolveVote.deadline):'菜单',()=>{ if (g && g.status!=='end') overlay='menu'; else goHome() },{size:13,fg:voting?C.accent:C.text})
  if(g && g.phase==='end'){
    button(67,6,54,32,'牌河',()=>{overlay='river'},{size:13})
    if(g.result?.hands)button(126,6,82,32,'全员手牌',()=>{overlay='hands'},{size:13,fg:C.bg,bg:C.accent})
    button(213,6,57,32,'算分',()=>{overlay='bill'},{size:13,fg:C.accent})
    if(g.replay)button(275,6,53,32,'牌谱',()=>openReplay(History.snapshot(g),{events:g.replay,result:g.result}),{size:13})
  }
  if(g && g.phase!=='end') {
    button(6+step,6,step-4,31,'番型',()=>{overlay='guide'},{size:13,fg:C.accent})
    if(g.phase!=='build') button(6+2*step,6,step-4,31,g.players.some(p=>p.discards.length>18)?'全牌河':'牌河',()=>{overlay='river'},{size:13})
  }
  if (!g) {
    drawText(gameError ? '牌局加载失败' : '正在加载对局…', GW / 2, GH / 2 - 14, 16, gameError ? C.danger : C.sub, 'center')
    if (gameError || netDown || reconnecting) {
      drawText(gameError || '网络连接中断', GW / 2, GH / 2 + 14, 12, C.sub, 'center')
      button(GW / 2 - 60, GH / 2 + 36, 120, 32, '重连', reconnectNow, { bg: C.card2, size: 13 })
    }
    return
  }
  const me = meOf(g)
  if (!me) {
    drawText('你不在这场对局中', GW / 2, GH / 2, 16, C.sub, 'center')
    return
  }
  clockCue(g, me)
  if(effect && Date.now()-effect.at>=720)effect=null
  const lt=logText(g)
  if(lt && lt!==lastLogText){
    lastLogText=lt
    if(!/新的一局|组牌完成/.test(lt))showToast(lt)
  }
  // 回合切换时清掉上一轮的选牌/立直状态
  const ctxKey = [g.phase, g.turn, g.round && g.round.kyoku, g.discardCount, g.callDiscard && g.callDiscard.tile.t].join('|')
  if (ctxKey !== lastCtxKey) {
    lastCtxKey = ctxKey
    selectedTileId = null
    riichiMode = false
  }
  const selected = (g.mode===2 ? me.queue : me.hand).find(t=>t.id===(drag ? drag.tileId : selectedTileId))
  focusType = selected ? selected.t : null
  if (g.phase !== 'build' && g.phase !== 'end') {
    drawCenter(g,L)
    drawLatest(g,L)
  }
  // 各家
  if (g.phase !== 'build' && g.phase !== 'end') {
    g.players.forEach(p => {
      const pos = posOf(g, p.seat)
      if (pos !== 'me') {
        drawRack(g,p,pos,L)
      }
      if (g.phase !== 'end') drawRiver(g, p.seat, pos, L)
    })
  }
  const escaping=g.skills?.escaping
  let advice,usesLeft
  if (g.phase === 'build') {
    drawBuild(g, L, me)
  } else if (g.phase === 'end') {
    handRects = []
    drawResult(g, L)
  } else {
    drawMyArea(g, L, me)
    const offline=netDown || reconnecting
    usesLeft=!offline && !me.delegated && drawActionButtons(g,L,me)
    advice = !offline && selectionHint(g,me)
    const lockTip=escaping?'摸切立即解锁 · 打其他牌则下巡摸切':me.magic?.lock===1?'最后一巡 · 摸切后解锁':
      g.skills?.items.some(x=>x.id==='rescue' && !x.reason)?'强锁中 · 可点解围保留新牌':'强锁中 · 只能摸切，仍可合法暗杠或和牌'
    if(!usesLeft && !advice)drawNamePlate(8,GH-L.th-60,Math.min(125,L.cx-115),me,g)
    // 状态提示
    const myTurn = g.phase === 'play' && g.turn === me.seat
    // 临时消息复用状态行，不能盖住牌河、听牌详情或鸣牌响应。
    const notice=(g.phase==='play'||g.phase==='call'&&!me.options) && !pendingDiscard && !me.noWin && selectedTileId==null && !drag && Date.now()<toast.until && toast.text
    const tip = offline?(netDown?'网络断开 · 正在尝试恢复，可点左上方重连':'正在同步牌局 · 可点左上方重连'):me.delegated?'托管中 · 点击左上方取消托管':notice ? notice+'  ·  '+(myTurn?'轮到你出牌':'等待'+POS_NAME[posOf(g,g.turn)]+'出牌')
      : g.phase==='call' ? responseInfo(g,me).tip : me.noWin && !me.tsumo ? me.noWin : pendingDiscard ? '正在提交出牌…'
      : (myTurn ? (g.mode === 2 ? '轮到你：点选待打牌打出' : (me.magic?.lock?lockTip:me.riichi ? (me.magic?.contractDraw?'契约改摸 · 自摸加一番':'立直中 · 只能摸切') : g.settings.washizu?'横拖理牌 · 上滑出牌 · 绿标为暗牌':'轮到你：点选两次或向上拖动手牌打出')) : '等待 ' + POS_NAME[posOf(g, g.turn)] + ' 打牌…')
    if (g.mode === 2) {
      // 十七步：中央信息框左侧显示状态，右侧显示待打牌（可任选一张打出）
      fitText(tip, L.cx - 100, L.cy, Math.min(190,L.cx-111), 13, myTurn ? C.accent : C.sub, 'right')
      if (me.furiten) drawText('振听', L.cx - 100, L.cy + 22, 12, C.danger, 'right', 'bold')
      if (g.phase === 'play' || (g.phase==='call' && !me.options)) {
        const q = me.queue || []
        const perRow=7
        const qw=Math.floor(Math.min(36,(GW/2-116)/perRow-3,(GH-L.th-112)*.7/3))
        const qh=Math.floor(qw/.7)
        const qx=L.cx+107
        const qy0=Math.floor((GH-L.th-3*(qh+9)+54)/2)
        drawText('待打 ' + q.length + ' 张', qx, qy0 - 12, 11, C.sub, 'left')
        q.forEach((t, i) => {
          const x = qx + (i % perRow) * (qw + 3)
          const y = qy0 + Math.floor(i / perRow) * (qh + 9)
          const raised = selectedTileId === t.id ? 5 : 0
          const dragging = drag && drag.moved && drag.tileId === t.id
          if (!dragging) drawTileFace(x, y - raised, qw, qh, t.t, t.red, 0, { highlight: raised > 0 })
          handRects.push({ id: t.id, x:x-1, y:y-5, w:qw+2, h:qh+8, queue:true })
        })
        if (!q.length && myTurn) drawText('没有可打的牌了', qx, qy0 + qh / 2, 12, C.danger, 'left')
      }
    } else {
      if (advice) {
        drawWaits(L,advice,usesLeft)
        const near=waitInfo.danger.near
        const adviceNote=selected?Coach.scoutNote(g,me,selected.t,waitInfo,riichiMode):''
        const clue=near?POS_NAME[posOf(g,near.target)]+' · '+waitInfo.danger.hint:''
        const note=escaping?(selectedTileId===me.drawnId?'打摸牌 · 立即解锁':'留摸牌 · 下巡摸切'):
          [clue,adviceNote].filter(Boolean).join('  ') || (g.skills?.tide && tideHint(g.skills))
        if(note)fitText(note,L.cx,GH-L.th-(g.skills?.tideGuide?38:25),Math.min(210,L.cx-90),14,C.accent,'center','bold')
      } else if(!selected && !drag){
        const active=myTurn||me.options
        const text=active && myTurn && !notice && !offline && g.skills && !me.delegated && !me.noWin && !me.riichi && !me.magic?.lock ?
          (g.skills.tide && tideHint(g.skills) || (riichiMode?'立直 · 选择听牌后的舍牌':'轮到你出牌  ·  再点同一张或上滑打出')):tip
        fitText(text,L.cx,GH-L.th-19,GW-188,13,active?C.accent:C.text,'center',active?'bold':'')
      }
      if (me.furiten) button(GW-89,GH-L.th-27,78,19,'振听原因',()=>{overlay='details'},{fg:C.danger,size:12})
    }
  }
  if (g.phase==='play' || g.phase==='call') {
    if (g.mode!==2) {
      button(L.sortX,6,L.sort,32,L.compact?'理牌':'一键理牌',()=>sortHand(g),{size:13,fg:C.bg,bg:C.accent})
      if(g.skills){
        const lock=me.magic.lock, marks=g.skills.marks, last=marks[marks.length-1]
        const info=escaping?'解围选牌':lock?'强锁 · '+lock+' 巡':(g.settings.economy==='B'?'点棒 ':'技力 ')+g.skills.funds
        const w=Math.min(122,L.sideWidth)
        button(38,82,w,34,info+' ›',openSkills,{size:14,weight:'bold',fg:lock?C.danger:C.accent,bg:C.card,border:lock?C.danger:C.line})
        if(g.skills.tide && !advice && !usesLeft && !g.skills.tideGuide){
          const t=g.skills.tide
          fitText('预计 '+(t.red?'赤':'')+tileName(t.t)+' · 可能变化',38,GH-L.th-77,L.sideWidth,13,C.mint,'left','bold')
        }else if(last && !advice && !usesLeft){
          const latest=marks.filter(m=>m.target===last.target).slice(-2)
          const note=POS_NAME[posOf(g,last.target)]+' '+latest.map(m=>(m.red?'赤':'')+tileName(m.t)).join(' ')
          fitText(note+(marks.length>latest.length?' …':''),38,GH-L.th-77,L.sideWidth,13,C.mint,'left','bold')
        }
      }
      if(g.settings.washizu) button(42,81,69,30,'明牌总览',()=>{overlay='exposed'},{size:14,fg:C.accent})
    }
    if(me.delegated && !busy && !reconnecting && !netDown && !gameFailCount){
      button(L.quickX,6,L.quick,32,'取消托管',()=>gameAction({action:'delegate',enabled:false}),{size:12,bg:C.accent,fg:C.bg})
    }else if(busy && submitting){
      button(L.quickX,6,L.quick,32,'提交中',null,{size:12,fg:C.accent})
    }else if(reconnecting || gameFailCount || netDown || Date.now()<errorUntil){
      button(L.quickX,6,L.quick,32,'重连',reconnectNow,{size:12,bg:C.danger,fg:C.bg})
    }else{
      const network=wx.previewOnly===true?'模拟':latency==null?'连接中':latency+' ms'
      button(L.quickX,6,L.quick,32,L.compact?'快捷':'快捷  '+network,()=>{overlay='quick'},{size:12,fg:latency>650?C.danger:'#cfefe7'})
    }
  }else if((gameFailCount || netDown || reconnecting) && g.status!=='end'){
    button(6,6,step-4,32,'重连',reconnectNow,{bg:C.danger,fg:C.bg,size:13})
  }
  if (g.phase==='play' || g.phase==='call') drawMotion()
  if (g.phase==='play' && g.mode===2) {
    const rival=g.players.find(p=>p.seat!==me.seat)
    drawText('我余 '+(17-me.discards.length)+' 步 · 对方余 '+(17-rival.discards.length)+' 步',
      L.cx-108,L.cy-28,12,me.discards.length>=14?C.danger:C.text,'right')
  }
  if (overlay && (g.status !== 'end' || ['review','river','bill','replay','hands','lastHands'].includes(overlay))) drawOverlay(g)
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
let probeTimer=null
function reconnectNow(){
  if(!visible || !['gameplay','room'].includes(screen))return
  if(screen==='gameplay' && gameState?.status==='end')return
  pauseSync()
  netDown=false
  overlay=null
  busy=false
  submitting=''
  confirming=false
  orderJob=null
  fetching=null
  if(screen==='gameplay' && gameRoomId){
    reconnecting=true
    gameFailCount=0
    syncRoomVote()
    startGamePolling(true)
  }else if(pendingRoom)retryEntry()
  else if(room){
    roomError=''
    roomPollAlive=true
    roomPollLoop(room.roomId)
  }
  dirty=true
}
function probeOffline(){
  clearTimeout(probeTimer)
  if(!visible || !netDown || !['gameplay','room'].includes(screen))return
  // 微信有时漏报网络恢复，主动读一次服务端并重建监听。
  probeTimer=setTimeout(()=>{if(netDown && visible)reconnectNow()},2500)
}
function pauseSync(){
  clearTimeout(probeTimer)
  stopVoice()
  clearTimeout(resumeTimer)
  pollEpoch++
  roomEpoch++
  entryId++
  session++
  cancelGesture()
  persistDraft()
  clearTimeout(gamePollTimer)
  clearTimeout(deadlineTimer)
  clearTimeout(pollTimer)
  closeLinks()
  if(gamePollAlive){
    if(overlay==='skills'){overlay=null;skillDraft=null}
    reconnecting=true
    pendingDiscard=effect=flight=null
    busy=false
  }
  if(pendingRoom){busy=false;roomError='等待网络恢复…'}
  dirty=true
}
function resumeSync(){
  if(!visible || netDown)return
  clearTimeout(resumeTimer)
  resumeTimer=setTimeout(()=>{
    if(!visible || netDown)return
    if(screen==='gameplay' && gamePollAlive && (!gameState || gameState.status!=='end')){
      reconnecting=true
      closeLinks()
      startGamePolling(true)
    }else if(screen==='room' && pendingRoom)retryEntry()
    else if(screen==='room' && roomPollAlive && room){
      clearTimeout(pollTimer)
      roomPollLoop(room.roomId)
    }
  },100)
}
if (wx.onHide) wx.onHide(()=>{
  visible=false
  if(screen==='gameplay')screenLight(false)
  signalAway()
  pauseSync()
})
if(wx.onNetworkStatusChange)wx.onNetworkStatusChange(info=>{
  netDown=info.isConnected===false
  if(netDown){pauseSync();probeOffline()}
  else resumeSync()
})
wx.onTouchStart(e => {
  unlock()
  if(searching && !overlay){searchToken++;searching=false}
  cancelGesture()
  const t = touchPoint(e)
  if (!t || inputState) return
  // 弹层切换后原位置可能变成手牌或另一个按钮。只拦快速落在原点的后续触摸。
  if (screen==='gameplay' && skillTap && Date.now()<skillTap.until &&
      Math.hypot(t.clientX-skillTap.x,t.clientY-skillTap.y)<32)return
  lastTouchY = t.clientY
  if (!overlay && screen === 'gameplay' && gameState && gameState.phase === 'build' && !busy && !meOf(gameState).buildDone) {
    const hit = buildHit(t)
    if (hit) { buildDrag = {id:hit.id, x:t.clientX, y:t.clientY, ox:t.clientX, oy:t.clientY}; return }
  }
  // 按钮绘制在手牌上层，振听等按钮与手牌扩展热区相交时优先响应按钮。
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i]
    if (t.clientX >= r.x && t.clientX <= r.x + r.w && t.clientY >= r.y && t.clientY <= r.y + r.h) {
      press = { r, x: t.clientX, y: t.clientY, screen, version: moveStamp(gameState) }
      return
    }
  }
  if (!overlay && !busy && !netDown && !reconnecting && screen === 'gameplay' && gameState && (gameState.phase === 'play' || (gameState.settings.washizu && gameState.phase==='call'))) {
    const r = hitHand(t.clientX, t.clientY)
    if (r) {
      const me = meOf(gameState)
      const myTurn = gameState.phase==='play' && gameState.turn === me.seat
      const isNext = r.queue ? true : (gameState.mode === 2 ? false : true)
      if(me.forbidden?.includes(me.hand.find(x=>x.id===r.id)?.t)){
        wx.showToast({title:'禁止食替，请选其他牌',icon:'none'})
        return
      }
      const allowed = !me.delegated && myTurn && isNext && !((me.riichi || me.magic?.lock && !gameState.skills?.escaping) && !r.queue && r.id !== me.drawnId)
      drag = { version: moveStamp(gameState), tileId: r.id, startX: t.clientX, startY: t.clientY, x: t.clientX, y: t.clientY, dx: t.clientX - r.x, dy: t.clientY - r.y, moved: false, allowed }
      return
    }
  }
})

wx.onTouchMove(e => {
  dirty=true
  const t = touchPoint(e)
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
    const d=buildDrag, t=touchPoint(e)
    buildDrag=null
    if (!t || !gameState || gameState.phase!=='build' || meOf(gameState).buildDone) return
    if(locking && !d.moved && buildSelection.includes(d.id)) {
      rememberBuild()
      locks=locks.includes(d.id)?locks.filter(id=>id!==d.id):locks.concat(d.id)
      return
    }
    const hit=buildHit(t)
    moveBuild(d.id,d.moved?t.clientY>=trayY:!buildSelection.includes(d.id),d.moved&&hit?hit.id:null)
    return
  }
  if (press) {
    const tap = press
    press = null
    const t = touchPoint(e)
    if (t && tap.screen === screen && (screen !== 'gameplay' || tap.version === moveStamp(gameState)) &&
        Math.hypot(t.clientX - tap.x, t.clientY - tap.y) <= 8) {
      const wasSkills=overlay==='skills', draft=skillDraft
      tap.r.onClick()
      if(wasSkills!== (overlay==='skills') || wasSkills && draft!==skillDraft){
        skillTap={x:tap.x,y:tap.y,until:Date.now()+320}
        regions=[]
      }
    }
    return
  }
  if (!drag) return
  const d = drag
  drag = null
  if (d.version !== moveStamp(gameState)) return
  const me = gameState ? meOf(gameState) : null
  if (!me) return
  const end=touchPoint(e)
  if (!end) return
  d.x=end.clientX
  d.y=end.clientY
  if (Math.hypot(d.x-d.startX,d.y-d.startY)>8) d.moved=true
  if (gameState.settings.washizu && d.moved && Math.abs(d.x-d.startX)>Math.abs(d.y-d.startY)) {
    const target = handRects.length && hitHand(d.x, Math.max(d.y,handRects[0].y))
    if (target && target.id!==d.tileId) {
      const ids=handOrder.slice(), to=ids.indexOf(target.id)
      ids.splice(ids.indexOf(d.tileId),1)
      ids.splice(to,0,d.tileId)
      submitOrder(gameState,ids)
    }
    return
  }
  if (!gameState.settings.washizu && gameState.mode !== 2 && d.moved && Math.abs(d.x-d.startX)>Math.abs(d.y-d.startY)) {
    const target = hitHand(d.x,d.y)
    if (target && target.id !== d.tileId && target.id !== me.drawnId && d.tileId !== me.drawnId) {
      if (prefs.sort) toggle('sort')
      selectedTileId=null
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
  if(screen!=='gameplay'){
    ctx.fillStyle=C.bg
    fillWindow()
  }

  if (screen === 'home') drawHome()
  else if(screen==='display')drawPreferences(true)
  else if(screen==='voices')drawVoices(true)
  else if (screen === 'create') drawCreate()
  else if (screen === 'room') drawRoom()
  else if (screen === 'gameplay') drawGameplay()
  else if (screen === 'yaku') drawYakuList()
  else if (screen === 'yakuDetail') drawYakuDetail()
  else if (screen === 'assistant') drawAssistant()
  else if (screen === 'scores') drawScores()
  else if(screen==='replay')drawReplay()

  // 拖动中的牌
  if (drag && drag.moved && gameState) {
    const me = meOf(gameState)
    let tile = (me.hand || []).find(t => t.id === drag.tileId)
    if (!tile) tile = (me.queue || []).find(t => t.id === drag.tileId)
    const L = layout()
    if (tile) {
      const x=drag.x-drag.dx,y=drag.y-drag.dy-14
      drawTileFace(x,y,L.tw,L.th,tile.t,tile.red,0,{highlight:true})
      if(tile.hidden) markHidden(x,y,L.tw,L.th)
    }
  }

  drawInputModal()
  Controls.painted(Date.now())
  raf(frame)
}

// 触摸和短动画每帧绘制。静止时只更新时钟，减少移动端持续重绘。
let lastFrame=0, lastScreen='', lastVersion=-1, lastOverlay=null
let dirty=true
function frame() {
  const now=Date.now()
  const version=gameState && gameState.version
  const active=dirty || drag || buildDrag || flight || effect || press || prefs.motion && (now-revealAt<600/display.speed || now-riverAt<230/display.speed || now-turnStarted<250/display.speed) ||
    lastScreen!==screen || lastVersion!==version || lastOverlay!==overlay
  if (!visible || !active && now-lastFrame<100) return raf(frame)
  lastFrame=now
  lastScreen=screen
  lastVersion=version
  lastOverlay=overlay
  dirty=false
  render()
}

if(typeof wx.onWindowResize==='function') wx.onWindowResize(reflow)
if(wx.onShow) wx.onShow(options=>{
  visible=true
  if(options && options.query)inviteRoom(options.query)
  reflow()
  netDown=false
  if(screen==='gameplay' && (!gameState || gameState.status!=='end'))screenLight(true)
  resumeSync()
})

initCloud().then(() => {
  if(!state.localMode && typeof ensureOpenid==='function')ensureOpenid().then(()=>{dirty=true}).catch(()=>{})
  statusText = wx.localTable?'本地人机实战':wx.previewOnly ? '离线预览 · 模拟牌局' : state.localMode ? '本地演示模式（对局需开通云开发）' : '云开发已连接'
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
