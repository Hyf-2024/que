let cloud = null
let db = null
let _ = null
let rooms = null
let games = null
let initError = null
try {
  cloud = require('wx-server-sdk')
  cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
  db = cloud.database()
  _ = db.command
  rooms = db.collection('rooms')
  games = db.collection('games')
} catch (err) {
  initError = err
}

let collectionReady = false
async function ensureCollection() {
  if (collectionReady) return
  try {
    await db.createCollection('rooms')
  } catch (err) {
    // 集合已存在时忽略
  }
  try { await db.createCollection('gameViews') } catch (_) {}
  collectionReady = true
}

const ROUNDS = ['east', 'south']
const POINTS = [20000, 25000, 30000]
const UMA = ['5-10', '10-20', '10-30']
const TIMES = [3, 5, 10, 20, 30, 40, 60, 300]
const MIN_HAN = [0, 1, 2, 3, 4]
// 双人十七步：番缚可调到满贯及以上（满贯按 5 番计，役满为 13）
const MIN_HAN_2P = [0, 1, 2, 3, 4, 5, 6, 8, 11, 13]
const BUILD_TIMES = [60, 180, 300]

const DEFAULT_SETTINGS = {
  rounds: 'east',
  initialPoints: 25000,
  returnPoints: 30000,
  uma: '5-10',
  fantaan: true,
  redFives: true,
  thinkTime: 20,
  uniformTurns: true,
  kuikae: true,
  nuki: false,
  chi3: false,
  tenpaiRepeat: true,
  abortive: true,
  minHan: 0,
  buildTime: 180
}

function defaultSettings(mode) {
  return Object.assign({}, DEFAULT_SETTINGS, mode === 2 ? { minHan: 5 } : {})
}

const ok = data => ({ code: 0, data })
const fail = msg => ({ code: 1, msg })

function sanitizeSettings(input, mode) {
  const s = defaultSettings(mode)
  if (!input || typeof input !== 'object') return s
  if (mode === 4 && input.washizu === true) s.washizu = true
  else if (mode === 4 && input.skill === true) s.skill = true
  if (ROUNDS.indexOf(input.rounds) >= 0) s.rounds = input.rounds
  if (POINTS.indexOf(Number(input.initialPoints)) >= 0) s.initialPoints = Number(input.initialPoints)
  if (POINTS.indexOf(Number(input.returnPoints)) >= 0) s.returnPoints = Number(input.returnPoints)
  if (UMA.indexOf(input.uma) >= 0) s.uma = input.uma
  if (typeof input.fantaan === 'boolean') s.fantaan = input.fantaan
  if (typeof input.redFives === 'boolean') s.redFives = input.redFives
  if (TIMES.indexOf(Number(input.thinkTime)) >= 0) s.thinkTime = Number(input.thinkTime)
  // 吃碰杠与荣和共用出牌时限，不接受旧客户端传来的独立设置。
  s.callTime=s.ronTime=s.thinkTime
  if(mode!==2)for(const key of ['kuikae','tenpaiRepeat','abortive',...(mode===3?['nuki','chi3']:[])])
    if(typeof input[key]==='boolean')s[key]=input[key]
  const hanList = mode === 2 ? MIN_HAN_2P : MIN_HAN
  if (hanList.indexOf(Number(input.minHan)) >= 0) s.minHan = Number(input.minHan)
  if (BUILD_TIMES.indexOf(Number(input.buildTime)) >= 0) s.buildTime = Number(input.buildTime)
  if(s.skill){
    s.economy=input.economy==='B'?'B':'A'
    if(['free','arena'].includes(input.format))s.format=input.format
    s.rescue=!s.format && input.rescue===true
    s.rounds='south'
    s.initialPoints=s.economy==='B'?40000:25000
    s.returnPoints=s.initialPoints+5000
  }
  return s
}

function sanitizeProfile(p) {
  p = p || {}
  const nickname = String(p.nickname || '').trim().slice(0, 20) || '雀士'
  const avatar = String(p.avatar || '').slice(0, 500)
  return { nickname, avatar }
}

async function genRoomNo() {
  for (let i = 0; i < 20; i++) {
    const no = String(Math.floor(100000 + Math.random() * 900000))
    const res = await rooms
      .where({ roomNo: no, status: _.in(['waiting', 'playing']) })
      .count()
    if (!res.total) return no
  }
  throw new Error('房间号生成失败，请重试')
}

const { expire, VOTE, presence } = require('./idle')
async function findRoom(event) {
  return measure('read',async()=>expire(db, await lookupRoom(event)))
}

async function lookupRoom(event) {
  if (event.roomId) {
    const res = await rooms.doc(event.roomId).get()
    return res.data || null
  }
  if (event.roomNo) {
    const res = await rooms
      .where({ roomNo: String(event.roomNo), status: _.neq('ended') })
      .limit(1)
      .get()
    return res.data[0] || null
  }
  return null
}

function publicRoom(room) {
  const view = Object.assign({}, room, { roomId: room._id })
  delete view.quitSeats
  delete view.roster
  delete view.rematchId
  view.players=room.players.map(p=>Object.assign({},p,{connection:p.isBot?'bot':presence(room,p)}))
  for(let i=0;i<4;i++) delete view['seen'+i]
  return view
}

async function create(event, openid) {
  const mode = [2, 3, 4].indexOf(Number(event.mode)) >= 0 ? Number(event.mode) : 4
  const settings = sanitizeSettings(event.settings, mode)
  const profile = sanitizeProfile(event.profile)
  const roomNo = await genRoomNo()
  const now = Date.now()

  const data = {
    roomNo,
    version: 0,
    mode,
    status: 'waiting',
    settings,
    ownerOpenid: openid,
    players: [Object.assign({ openid, seat: 0, ready: false, joinedAt: now }, profile)],
    createdAt: now,
    updatedAt: now
  }
  const res = await rooms.add({ data })
  await pushRoom({...data,_id:res._id})
  return ok({ roomId: res._id, roomNo })
}

// 所有基于旧快照生成的房间修改都要校验版本，避免同时加入或投票时覆盖。
// 给每位真人推送自己的公开房间快照。rooms 继续仅云函数可读。
async function pushRoom(r) {
  const view=publicRoom(r)
  await Promise.all(r.players.filter(p=>!p.isBot).map(async p=>{
    try {
      await db.collection('gameViews').doc('r_'+r._id+'_'+p.openid).set({
        data:{openid:p.openid,roomId:r._id,updatedAt:Date.now(),view}
      })
    } catch (_) { /* 监听不可用时由查询校准 */ }
  }))
}
async function commitRoom(room, change) {
  const patch=change && {...change.data}
  if (change && change.data.dissolveVote && db.command.set) {
    change.data.dissolveVote=db.command.set(change.data.dissolveVote)
  }
  await measure('write',()=>writeRoom(room,change))
  if(patch) await pushRoom({...room,...patch,version:(room.version||0)+1})
}
async function writeRoom(room, change) {
  const version = room.version || 0
  if (change && Number.isInteger(room.version) && room.status === 'waiting') {
    const data = Object.assign({}, change.data, { version: version + 1 })
    const result = await rooms.where({ _id: room._id, version, status: 'waiting' }).update({ data })
    if (!result.stats || result.stats.updated !== 1) throw new Error('房间已更新，请刷新后重试')
    return
  }
  await db.runTransaction(async tx => {
    const ref = tx.collection('rooms').doc(room._id)
    const current = (await ref.get()).data
    if (!current || (current.version || 0) !== version) throw new Error('房间已更新，请刷新后重试')
    if (!change) return ref.remove()
    return ref.update({ data: Object.assign({}, change.data, { version: version + 1 }) })
  })
}

const validLevel = value => ['easy','normal','hard'].includes(value)
function firstEmpty(players) {
  let seat = 0
  while (players.some(p => p.seat === seat)) seat++
  return seat
}

async function addBot(event, openid) {
  const room = await findRoom(event)
  if (!room || room.status !== 'waiting' || room.ownerOpenid !== openid)
    return fail('仅等待中的房主可添加人机')
  const difficulty = event.difficulty === undefined ? 'normal' : event.difficulty
  if (!validLevel(difficulty)) return fail('请选择有效的人机难度')
  const seat = event.seat
  if (!Number.isInteger(seat) || seat < 0 || seat >= room.mode) return fail('座位无效')
  if (room.players.some(p => p.seat === seat)) return fail('座位已被占用')
  const names = ['青竹','白梅','松风','流云']
  const name = names.find(n => !room.players.some(p => p.nickname === '人机·' + n))
  const now = Date.now()
  const bot = {openid:'bot:'+require('crypto').randomBytes(12).toString('hex'), seat, isBot:true, difficulty, ready:true, nickname:'人机·'+name, avatar:'', joinedAt:now}
  const players = room.players.concat(bot).sort((a,b) => a.seat-b.seat)
  await commitRoom(room, {data:{players, updatedAt:now}})
  return ok(publicRoom(await findRoom(event)))
}

async function join(event, openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在或已结束')
  if (room.status !== 'waiting') return fail('对局已开始，无法加入')
  if (room.players.some(p => p.openid === openid)) return ok({ roomId: room._id, roomNo: room.roomNo })

  if (room.roster && !room.roster.includes(openid)) return fail('仅限上局玩家加入')
  if (room.players.length >= room.mode) return fail('房间已满')

  const seat = firstEmpty(room.players)

  const profile = sanitizeProfile(event.profile)
  const players = room.players.concat([
    Object.assign({ openid, seat, ready: false, joinedAt: Date.now() }, profile)
  ]).sort((a,b) => a.seat-b.seat)

  await commitRoom(room, {
    data: { players, updatedAt: Date.now() }
  })
  return ok(Object.assign(publicRoom(room), { players, version: (room.version || 0) + 1, updatedAt: Date.now() }))
}

// 同一终局只生成一间续局房。玩家主动确认后才入座，准备状态重新计算。
async function rematch(event, openid) {
  const source = await lookupRoom({ roomId: event.roomId })
  if (!source || source.endedReason !== 'finished' || source.status !== 'ended') return fail('本场尚未正常结束')
  if (!source.players.some(p => p.openid === openid)) return fail('仅限上局玩家加入')
  if (source.rematchId) await findRoom({ roomId: source.rematchId })
  const no = source.rematchId ? null : await genRoomNo()
  const id = require('crypto').randomBytes(12).toString('hex')
  return db.runTransaction(async tx => {
    const old = tx.collection('rooms').doc(source._id)
    const r = (await old.get()).data
    if (!r || r.status !== 'ended' || r.endedReason !== 'finished') return fail('本场已关闭')
    const me = r.players.find(p => p.openid === openid)
    if (!me) return fail('仅限上局玩家加入')
    const now = Date.now()
    const player = Object.assign(sanitizeProfile(me), { openid, ready: false, joinedAt: now, seat: 0 })
    if (!r.rematchId) {
      const data = { roomNo: no, mode: r.mode, settings: r.settings, status: 'waiting', version: 0,
        ownerOpenid: openid, players: [player], roster: r.players.map(p => p.openid),
        createdAt: now, updatedAt: now }
      // 单人技能桌原班续局，带回人机座位与难度。手牌和技能由新牌局初始化。
      if(r.settings?.skill && r.players.filter(p=>p.isBot).length===3){
        data.players.push(...r.players.filter(p=>p.isBot).map((p,i)=>({
          openid:p.openid,nickname:p.nickname,avatar:'',seat:i+1,isBot:true,
          difficulty:p.difficulty,ready:true,joinedAt:now
        })))
      }
      await tx.collection('rooms').doc(id).set({ data })
      await old.update({ data: { rematchId: id, version: (r.version || 0) + 1 } })
      return ok({ roomId: id, roomNo: no })
    }
    const ref = tx.collection('rooms').doc(r.rematchId)
    const target = (await ref.get()).data
    if (!target || target.status === 'ended') return fail('续局房已关闭，请重新建房')
    if (!target.players.some(p => p.openid === openid)) {
      if (target.status !== 'waiting' || target.players.length >= target.mode) return fail('续局房已开局或已满')
      player.seat = firstEmpty(target.players)
      await ref.update({ data: { players: target.players.concat(player).sort((a,b) => a.seat-b.seat), updatedAt: now, version: target.version + 1 } })
    }
    return ok({ roomId: r.rematchId, roomNo: target.roomNo })
  })
}

async function leave(event, openid) {
  const room = await findRoom(event)
  if (!room || room.status === 'ended') return ok({})
  if (!room.players.some(p => p.openid === openid)) return ok({})

  // 对局进行中不允许直接退出（会破坏牌局座位与结算），必须走解散投票
  if (room.status === 'playing' && !(room.dissolveVote && room.dissolveVote.status === 'approved')) {
    return fail('对局进行中不能直接退出，请发起解散投票')
  }

  const players = room.players.filter(p => p.openid !== openid)
  const nextOwner = players.find(p => !p.isBot)
  if (!nextOwner) {
    await commitRoom(room, room.roster ? { data: { status: 'ended', endedReason: 'empty', players: [], updatedAt: Date.now() } } : null)
    return ok({})
  }

  const patch = { players, updatedAt: Date.now() }
  if (room.ownerOpenid === openid) patch.ownerOpenid = nextOwner.openid

  await commitRoom(room, { data: patch })
  return ok({})
}

async function ready(event, openid, retries = 2) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在')
  if (room.status !== 'waiting') return fail('对局已开始')
  const me = room.players.find(p => p.openid === openid)
  if (!me) return fail('你不在该房间中')
  const desired = !!event.ready
  if (me.ready === desired) return ok(Object.assign(publicRoom(room), { ready: desired }))
  const players = room.players.map(p => p === me ? Object.assign({}, p, { ready: desired }) : p)
  const updatedAt = Date.now()
  try {
    await commitRoom(room, { data: { players, updatedAt } })
  } catch (err) {
    // 三位好友可以同时点准备。重新读取后仅改自己的状态，开局后不重放。
    if (retries && err.message === '房间已更新，请刷新后重试') return ready(event, openid, retries - 1)
    throw err
  }
  return ok(Object.assign(publicRoom(room), { players, ready: desired, version: (room.version || 0) + 1, updatedAt }))
}

async function updateSettings(event, openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在')
  if (room.ownerOpenid !== openid) return fail('只有房主可以修改每局设置')
  if (room.status !== 'waiting') return fail('对局已开始，无法修改设置')

  const settings = sanitizeSettings(event.settings, room.mode)
  await commitRoom(room, {
    data: { settings, updatedAt: Date.now() }
  })
  return ok({ settings })
}

async function start(event, openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在')
  if (room.ownerOpenid !== openid) return fail('只有房主可以开始对局')
  if (room.status !== 'waiting') return fail('对局已开始')
  if (room.players.length !== room.mode) return fail('人数未满，无法开始')

  const notReady = room.players.filter(p => p.openid !== room.ownerOpenid && !p.ready)
  if (notReady.length) return fail('还有玩家未准备')

  await commitRoom(room, {
    data: { status: 'playing', startedAt: Date.now(), updatedAt: Date.now() }
  })
  return ok(Object.assign(publicRoom(room), { status: 'playing', version: (room.version || 0) + 1, updatedAt: Date.now() }))
}

async function manage(event,openid) {
  const r=await findRoom(event)
  if (!r || r.status!=='waiting' || r.ownerOpenid!==openid) return fail('仅等待中的房主可管理座位')
  const target=r.players.find(p=>p.openid===event.target && p.openid!==openid)
  if (!target) return fail('该玩家已不在房间')
  const now=Date.now()
  if (event.action==='setBotLevel') {
    if (!target.isBot || !validLevel(event.difficulty)) return fail('人机或难度无效')
    if (target.difficulty===event.difficulty) return ok(publicRoom(r))
    const players=r.players.map(p=>p===target ? {...p,difficulty:event.difficulty} : p)
    await commitRoom(r,{data:{players,updatedAt:now}})
  } else if(event.action==='removePlayer') {
    const players=r.players.filter(p=>p!==target)
    await commitRoom(r,{data:{players,updatedAt:now}})
  } else {
    if(target.ready) return fail('对方已准备')
    if(r.nudge && now-r.nudge.at<10000) return fail('请稍后再提醒')
    await commitRoom(r,{data:{nudge:{at:now,target:target.openid},updatedAt:now}})
  }
  return ok(publicRoom(await findRoom(event)))
}

// 仅由显式退出或重新进房改变。切后台和网络波动只改变心跳。
async function changeSeat(room,openid,quit) {
  const result=await db.runTransaction(async tx=>{
    const ref=tx.collection('rooms').doc(room._id)
    const current=(await ref.get()).data
    if(!current || current.status!=='playing')return current
    const p=current.players.find(x=>!x.isBot && x.openid===openid)
    if(!p)return null
    const seats=new Set(current.quitSeats || [])
    if(seats.has(p.seat)===quit)return current
    if(quit)seats.add(p.seat)
    else seats.delete(p.seat)
    const now=Date.now()
    const patch={quitSeats:[...seats],version:(current.version||0)+1,
      ['seen'+p.seat]:{id:openid,at:now,away:quit}}
    const game=tx.collection('games').doc('g_'+room._id)
    const g=(await game.get()).data
    if(current.players.every(x=>x.isBot || seats.has(x.seat))){
      if(g && g.status==='playing')await game.update({data:{
        status:'end',phase:'end',aborted:true,updatedAt:now,version:(g.version||0)+1,
        result:{type:'aborted',reason:'所有真人均已退出，房间已解散'}
      }})
      Object.assign(patch,{status:'ended',endedReason:'noHumans',endedAt:now})
    } else if(g?.status==='playing' && g.players?.some(q=>q.openid===openid)) {
      const players=g.players.map(q=>q.openid===openid?{...q,away:quit,hosting:quit,delegate:false}:q)
      await game.update({data:{players,updatedAt:now,version:(g.version||0)+1,moveVersion:g.moveVersion??g.version??0}})
    }
    await ref.update({data:patch})
    return {...current,...patch}
  })
  if(result)await pushRoom(result)
  return result
}

// 预设短语与表情。限频与投票、托管分离，不改变对局计时。
async function sendMessage(event,openid){
  const room=await findRoom(event)
  const p=room && room.players.find(p=>!p.isBot && p.openid===openid)
  if(!p || room.status!=='playing' || room.quitSeats?.includes(p.seat))return fail('请先进入对局')
  const id=event.messageId
  if(!Number.isInteger(id) || id<0 || id>=8)return fail('请选择快捷消息')
  const now=Date.now(),key='chatAt'+p.seat
  if(room[key] && now-room[key]<3000)return fail('请稍后再发送')
  const chat={id,seat:p.seat,at:now}
  await commitRoom(room,{data:{chat,[key]:now}})
  return ok({...publicRoom(room),chat,version:(room.version||0)+1})
}
async function exitGame(event,openid) {
  const room=await findRoom(event)
  if(!room || !room.players.some(p=>p.openid===openid && !p.isBot))return fail('你不在此房间')
  if(room.status==='waiting')return fail('对局尚未开始')
  const result=await changeSeat(room,openid,true)
  return result?ok(publicRoom(result)):fail('房间不存在')
}

async function get(event,openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在或已结束')
  const player=room.players.find(p=>p.openid===openid)
  if(player && room.status==='playing' && (room.quitSeats||[]).includes(player.seat)){
    if(!event.rejoin)return ok(publicRoom(room))
    const resumed=await changeSeat(room,openid,false)
    return resumed?ok(publicRoom(resumed)):fail('房间不存在')
  }
  if (player && room.status!=='ended' && (event.active===true || event.active===false)) {
    const key='seen'+player.seat, last=room[key], now=Date.now()
    const away=!event.active
    if(!last || last.id!==openid || !!last.away!==away || now-last.at>=10000) {
      const mark={id:openid,at:now,away}
      const cond={_id:room._id,status:room.status}
      if (Number.isInteger(room.version)) cond.version=room.version
      const written=await measure('write',()=>rooms.where(cond).update({data:{[key]:mark}}))
      if(written.stats && written.stats.updated) room[key]=mark
    }
  }
  return ok(publicRoom(room))
}

// ---------- 对局解散投票 ----------
// 规则：对局中任意玩家可发起；全体玩家一致同意后解散；任一玩家反对即否决。
// 机器人/托管座位（isBot 或 openid 以 bot: 开头）自动同意。
function isAutoVote(p) {
  return !!(p && (p.isBot || p.autoVote || /^bot:/.test(String(p.openid || ''))))
}

function voteSummary(room) {
  const vote = room.dissolveVote
  if (!vote || vote.status !== 'open') return vote || null
  const votes = Object.assign({}, vote.votes)
  room.players.forEach(p => {
    if (isAutoVote(p) && votes[p.openid] == null) votes[p.openid] = true
  })
  const total = room.players.length
  const yes = room.players.filter(p => votes[p.openid] === true).length
  const no = room.players.filter(p => votes[p.openid] === false).length
  const pending = total - yes - no
  return Object.assign({}, vote, { votes, total, yes, no, pending })
}

async function abortGame(roomId, reason) {
  if (!games) return
  try {
    const res = await games.where({ roomId }).limit(1).get()
    const g = res.data && res.data[0]
    if (!g) return
    // status=end 后 game 云函数会拒绝一切写操作；result.type=aborted 供客户端展示
    await games.doc(g._id).update({
      data: {
        status: 'end',
        version: (g.version || 0) + 1,
        phase: 'end',
        aborted: true,
        abortReason: reason || '玩家投票解散',
        result: { type: 'aborted', reason: reason || '玩家投票解散' },
        updatedAt: Date.now()
      }
    })
  } catch (err) {
    // 牌局可能尚未创建，不影响房间解散
    console.warn('[room] abortGame skipped', err && err.message)
  }
}

async function proposeDissolve(event, openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在')
  if (!room.players.some(p => p.openid === openid)) return fail('你不在该房间中')
  if (room.status !== 'playing') return fail('当前没有进行中的对局')
  if (room.dissolveVote && room.dissolveVote.status === 'open') {
    return ok(publicRoom(room))
  }

  const now = Date.now()
  const votes = {}
  room.players.forEach(p => {
    if (p.openid === openid || isAutoVote(p)) votes[p.openid] = true
  })
  let dissolveVote = {
    status: 'open',
    by: openid,
    startedAt: now,
    deadline: now + VOTE,
    votes
  }
  const patched = Object.assign({}, room, { dissolveVote, updatedAt: now })
  const summary = voteSummary(patched)

  if (summary.pending === 0 && summary.no === 0) {
    // 全员（含机器人）立即同意
    summary.status = 'approved'
    summary.finishedAt = now
    await commitRoom(room, {
      data: {
        dissolveVote: summary,
        status: 'ended',
        endedReason: 'dissolved',
        endedAt: now,
        updatedAt: now
      }
    })
    await abortGame(room._id, '全员同意解散')
  } else {
    await commitRoom(room, { data: { dissolveVote: summary, updatedAt: now } })
  }
  const fresh = await findRoom({ roomId: room._id })
  return ok(publicRoom(fresh))
}

async function voteDissolve(event, openid, retries = 2) {
  try {
    return await castVote(event,openid)
  } catch (e) {
    if (retries>0 && event.startedAt!=null && e.message==='房间已更新，请刷新后重试')
      return voteDissolve(event,openid,retries-1)
    throw e
  }
}
async function castVote(event,openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在')
  if (!room.players.some(p => p.openid === openid)) return fail('你不在该房间中')
  if (room.status !== 'playing') return fail('房间已关闭')
  const vote = room.dissolveVote
  if (!vote || vote.status !== 'open') return fail('当前没有进行中的解散投票')

  if (event.startedAt!=null && event.startedAt!==vote.startedAt) return fail('该投票已结束')
  if (vote.votes[openid]!=null) return ok(publicRoom(room))
  const agree = event.agree !== false
  const votes = Object.assign({}, vote.votes, { [openid]: agree })
  const now = Date.now()
  let summary = voteSummary(Object.assign({}, room, { dissolveVote: Object.assign({}, vote, { votes }) }))

  if (!agree) {
    summary.status = 'rejected'
    summary.finishedAt = now
    await commitRoom(room, { data: { dissolveVote: summary, updatedAt: now } })
    return ok(publicRoom(await findRoom({ roomId: room._id })))
  }

  if (summary.pending === 0 && summary.no === 0) {
    summary.status = 'approved'
    summary.finishedAt = now
    await commitRoom(room, {
      data: {
        dissolveVote: summary,
        status: 'ended',
        endedReason: 'dissolved',
        endedAt: now,
        updatedAt: now
      }
    })
    await abortGame(room._id, '全员同意解散')
  } else {
    await commitRoom(room, { data: { dissolveVote: summary, updatedAt: now } })
  }
  return ok(publicRoom(await findRoom({ roomId: room._id })))
}

async function cancelDissolve(event, openid) {
  const room = await findRoom(event)
  if (!room) return fail('房间不存在')
  if (room.ownerOpenid !== openid) return fail('只有房主可以取消投票')
  if (room.status !== 'playing' || !room.dissolveVote || room.dissolveVote.status !== 'open') return ok(publicRoom(room))
  const dissolveVote = Object.assign({}, room.dissolveVote, { status: 'canceled', finishedAt: Date.now() })
  await commitRoom(room, { data: { dissolveVote, updatedAt: Date.now() } })
  return ok(publicRoom(await findRoom({ roomId: room._id })))
}

const {measure,instrument}=require('./perf')
async function main(event) {
  let action = ''
  try {
    if (initError) {
      throw new Error('云函数初始化失败：' + String(initError.stack || initError.message || initError))
    }
    const { OPENID } = cloud.getWXContext()
    action = event.action
    if (action === 'create') await ensureCollection()
    switch (action) {
      case 'whoami': {
        if(!OPENID)return fail('需要登录')
        const doc=await db.collection('gameViews').doc('p_'+OPENID).get().catch(()=>null)
        return ok({openid:OPENID,nickname:doc && doc.data && doc.data.nickname || ''})
      }
      case 'setNickname': {
        if(!OPENID || typeof event.nickname!=='string' || !event.nickname.trim())return fail('昵称不能为空')
        const nickname=sanitizeProfile(event).nickname
        await ensureCollection()
        await db.collection('gameViews').doc('p_'+OPENID).set({data:{openid:OPENID,nickname,updatedAt:Date.now()}})
        return ok({nickname})
      }
      case 'message':
        return await sendMessage(event,OPENID)
      case 'exitGame':
        return await exitGame(event,OPENID)
      case 'create':
        return await create(event, OPENID)
      case 'join':
        return await join(event, OPENID)
      case 'rematch':
        return await rematch(event, OPENID)
      case 'leave':
        return await leave(event, OPENID)
      case 'ready':
        return await ready(event, OPENID)
      case 'updateSettings':
        return await updateSettings(event, OPENID)
      case 'start':
        return await start(event, OPENID)
      case 'proposeDissolve':
        return await proposeDissolve(event, OPENID)
      case 'voteDissolve':
        return await voteDissolve(event, OPENID)
      case 'cancelDissolve':
        return await cancelDissolve(event, OPENID)
      case 'addBot':
        return await addBot(event, OPENID)
      case 'setBotLevel':
      case 'removePlayer':
      case 'nudge':
        return await manage(event,OPENID)
      case 'get':
        return await get(event,OPENID)
      default:
        return fail('未知操作：' + action)
    }
  } catch (err) {
    if (err.message === '房间已更新，请刷新后重试') return fail(err.message)
    console.error('[room]', action, err)
    const detail = err && (err.stack || err.message) ? String(err.stack || err.message) : '服务异常，请稍后重试'
    return fail(detail.slice(0, 300))
  }
}
exports.main=instrument(main)
