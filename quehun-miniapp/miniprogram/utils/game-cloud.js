// 小游戏云调用封装：不依赖 getApp()
// 云开发未开通时自动退化为本地演示模式，方便无后端调试房间流程
const { defaultsFor } = require('./settings')

// 云开发环境 ID（开通云开发后创建的环境）
const CLOUD_ENV = 'sore-flamingo-d1gtg3oohb5317215'

const state = {
  openid: '',
  profile: null,
  localMode: false
}

const DEFAULT_PROFILE = { nickname: '雀士', avatar: '' }
const LOCAL_KEY = 'quehun_game_local_rooms'

let identifying=null, editNumber=0, nicknameWrite=Promise.resolve()
const profileKey=()=>state.openid && !state.localMode?'que_profile_'+state.openid:'profile'

function getProfile() {
  if (state.profile) return state.profile
  let saved = null
  try {
    saved = wx.getStorageSync(profileKey()) || (!wx.getStorageSync('que_profile_migrated') && wx.getStorageSync('profile'))
  } catch (err) {}
  state.profile = Object.assign({}, DEFAULT_PROFILE, saved || {})
  return state.profile
}

function setProfile(profile) {
  state.profile = Object.assign({}, DEFAULT_PROFILE, profile || {})
  try {
    wx.setStorageSync(profileKey(), state.profile)
    if(profileKey()!=='profile')wx.setStorageSync('que_profile_migrated',true)
  } catch (err) {}
  return state.profile
}

function saveNickname(nickname) {
  const version=++editNumber
  const profile=setProfile({...getProfile(),nickname,unsynced:true})
  nicknameWrite=nicknameWrite.then(async()=>{
    await ensureOpenid()
    if(version!==editNumber)return false
    setProfile(profile)
    if(state.localMode)return false
    await callRoom({action:'setNickname',nickname},true)
    if(version===editNumber)setProfile({...profile,unsynced:false})
    return true
  }).catch(()=>false)
  return nicknameWrite
}

function readRooms() {
  try {
    return wx.getStorageSync(LOCAL_KEY) || {}
  } catch (err) {
    return {}
  }
}

function writeRooms(rooms) {
  try {
    wx.setStorageSync(LOCAL_KEY, rooms)
  } catch (err) {}
}

function genRoomNo(rooms) {
  for (let i = 0; i < 20; i++) {
    const no = String(Math.floor(100000 + Math.random() * 900000))
    const used = Object.keys(rooms).some(id => rooms[id].roomNo === no && rooms[id].status !== 'ended')
    if (!used) return no
  }
  return String(Date.now()).slice(-6)
}

function publicRoom(room) {
  return Object.assign({}, room, { roomId: room._id })
}

function localCall(data) {
  const action = data.action
  const openid = state.openid || 'local-openid'
  const rooms = readRooms()
  const findRoom = () => {
    if (data.roomId) return rooms[data.roomId] || null
    if (data.roomNo) {
      const key = Object.keys(rooms).find(id => String(rooms[id].roomNo) === String(data.roomNo))
      return key ? rooms[key] : null
    }
    return null
  }
  const save = room => {
    rooms[room._id] = room
    writeRooms(rooms)
    return publicRoom(room)
  }
  const profileOf = p => ({
    nickname: String((p && p.nickname) || '雀士').slice(0, 20),
    avatar: String((p && p.avatar) || '').slice(0, 500)
  })

  if (action === 'whoami') return Promise.resolve({ openid })

  if (action === 'create') {
    const mode = [2, 3, 4].indexOf(Number(data.mode)) >= 0 ? Number(data.mode) : 4
    const now = Date.now()
    const room = {
      _id: 'local-' + now + '-' + Math.floor(Math.random() * 1000),
      roomNo: genRoomNo(rooms),
      mode,
      status: 'waiting',
      settings: Object.assign(defaultsFor(mode), data.settings || {}),
      ownerOpenid: openid,
      players: [Object.assign({ openid, seat: 0, ready: false, joinedAt: now }, profileOf(data.profile))],
      createdAt: now,
      updatedAt: now
    }
    return Promise.resolve(save(room)).then(r => ({ roomId: r.roomId, roomNo: r.roomNo }))
  }

  const room = findRoom()
  if (action === 'get') {
    if (!room) return Promise.reject(new Error('房间不存在或已结束'))
    return Promise.resolve(publicRoom(room))
  }
  if (!room) return Promise.reject(new Error('房间不存在'))

  // 未连接云开发时只演示等待室。对局裁决和人机决策仍在 game 云函数执行。
  if (['addBot','setBotLevel','removePlayer'].includes(action)) {
    if (room.status !== 'waiting' || room.ownerOpenid !== openid)
      return Promise.reject(new Error('仅等待中的房主可管理座位'))
    const difficulty = data.difficulty === undefined ? 'normal' : data.difficulty
    if (!['easy','normal','hard'].includes(difficulty)) return Promise.reject(new Error('人机难度无效'))
    if (action === 'addBot') {
      const seat = data.seat
      if (!Number.isInteger(seat) || seat<0 || seat>=room.mode || room.players.some(p=>p.seat===seat))
        return Promise.reject(new Error('座位不可用'))
      const now = Date.now()
      room.players.push({openid:'bot:local-'+seat+'-'+now,seat,nickname:'人机·'+(seat+1),
        isBot:true,ready:true,difficulty,connection:'bot',joinedAt:now})
      room.players.sort((a,b)=>a.seat-b.seat)
    } else {
      const p=room.players.find(q=>q.openid===data.target && q.isBot)
      if (!p) return Promise.reject(new Error('人机已离开'))
      if (action==='removePlayer') room.players=room.players.filter(q=>q!==p)
      else p.difficulty=difficulty
    }
    room.updatedAt=Date.now()
    return Promise.resolve(save(room))
  }

  if (action === 'join') {
    if (room.status !== 'waiting') return Promise.reject(new Error('对局已开始，无法加入'))
    if (room.players.some(p => p.openid === openid)) {
      return Promise.resolve(publicRoom(room))
    }
    if (room.players.length >= room.mode) return Promise.reject(new Error('房间已满'))
    const used = room.players.map(p => p.seat)
    let seat = 0
    while (used.indexOf(seat) >= 0) seat++
    room.players.push(Object.assign({
      openid, seat, ready: false, joinedAt: Date.now()
    }, profileOf(data.profile)))
    room.updatedAt = Date.now()
    return Promise.resolve(save(room))
  }

  if (action === 'ready') {
    if (room.status !== 'waiting') return Promise.reject(new Error('对局已开始'))
    const me = room.players.find(p => p.openid === openid)
    if (!me) return Promise.reject(new Error('你不在该房间中'))
    me.ready = !!data.ready
    room.updatedAt = Date.now()
    return Promise.resolve(save(room))
  }

  if (action === 'updateSettings') {
    if (room.ownerOpenid !== openid) return Promise.reject(new Error('只有房主可以修改每局设置'))
    room.settings = Object.assign(defaultsFor(room.mode), data.settings || {})
    room.updatedAt = Date.now()
    return Promise.resolve(save(room))
  }

  if (action === 'start') {
    if (room.ownerOpenid !== openid) return Promise.reject(new Error('只有房主可以开始对局'))
    if (room.status !== 'waiting') return Promise.reject(new Error('对局已开始'))
    if (room.players.length !== room.mode) return Promise.reject(new Error('人数未满，无法开始'))
    if (room.players.some(p => p.openid !== openid && !p.ready)) {
      return Promise.reject(new Error('还有玩家未准备'))
    }
    room.status = 'playing'
    room.startedAt = Date.now()
    room.updatedAt = Date.now()
    return Promise.resolve(save(room))
  }

  if (action === 'leave') {
    if (!room.players.some(p => p.openid === openid)) return Promise.resolve({})
    room.players = room.players.filter(p => p.openid !== openid).map((p, i) => Object.assign({}, p, { seat: i }))
    const nextOwner = room.players.find(p=>!p.isBot)
    if (!nextOwner) {
      delete rooms[room._id]
      writeRooms(rooms)
      return Promise.resolve({})
    }
    if (room.ownerOpenid === openid) room.ownerOpenid = nextOwner.openid
    room.updatedAt = Date.now()
    return Promise.resolve(save(room))
  }

  return Promise.reject(new Error('未知操作：' + action))
}

function canFallback(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return /601034|没有权限|未开通云开发|请先开通云开发/.test(msg)
}

const Controls = require('./controls')
function dispatch(name,data) {
  const start=Date.now()
  const trace=['ready','start','init','discard','build','get'].includes(data.action)
  // 微信在切网时可能既不成功也不失败。超时只读回状态，不重发写操作。
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('连接超时，请在牌桌内重连')),data.action==='get'?6500:12000)
    Promise.resolve().then(()=>wx.cloud.callFunction({name,data:Object.assign({},data,{trace})}))
      .then(resolve,reject).finally(()=>clearTimeout(timer))
  }).then(res=>{
    if(trace) Controls.record(data.action,start,res.result && res.result.timing)
    return res
  })
}

function callRoom(data, silent) {
  return new Promise((resolve, reject) => {
    if (state.localMode || !wx.cloud) {
      state.localMode = true
      localCall(data).then(resolve, reject)
      return
    }
    dispatch('room',data).then(res => {
      const result = res.result || {}
      if (result.code === 0) {
        resolve(result.data)
      } else {
        const msg = result.msg || '操作失败'
        console.error('[room] 返回错误', msg)
        if (!silent) wx.showToast({ title: msg.slice(0, 40), icon: 'none' })
        reject(new Error(msg))
      }
    }).catch(err => {
      if (canFallback(err) && !data.roomId && !data.roomNo && !state.openid) {
        state.localMode = true
        localCall(data).then(resolve, reject)
        return
      }
      console.error('[room] 调用失败', err)
      if (!silent) {
        const raw = err && (err.errMsg || err.message)
        wx.showToast({ title: raw ? String(raw).slice(0, 40) : '网络异常，请稍后重试', icon: 'none' })
      }
      reject(err)
    })
  })
}

function callGame(data, silent) {
  return new Promise((resolve, reject) => {
    if (!wx.cloud || state.localMode) {
      reject(new Error('对局需要云开发，请先开通并连接云环境'))
      return
    }
    dispatch('game',data).then(res => {
      const result = res.result || {}
      if (result.code === 0) resolve(result.data)
      else {
        const msg = result.msg || '操作失败'
        if (!silent) wx.showToast({ title: msg, icon: 'none' })
        reject(new Error(msg))
      }
    }).catch(err => {
      console.error('[game] 调用失败', err)
      if (!silent) {
        const raw = err && (err.errMsg || err.message)
        wx.showToast({ title: raw ? String(raw).slice(0, 40) : '网络异常，请稍后重试', icon: 'none' })
      }
      reject(err)
    })
  })
}

function initCloud() {
  state.localMode = false
  if (!wx.cloud) {
    state.localMode = true
    state.openid = 'local-openid'
    return Promise.resolve(state.openid)
  }
  try {
    wx.cloud.init({ env: CLOUD_ENV, traceUser: true })
  } catch (err) {
    state.localMode = true
    state.openid = 'local-openid'
    return Promise.resolve(state.openid)
  }
  state.openid = ''
  return Promise.resolve(state.openid)
}

function ensureOpenid() {
  if (state.openid) return Promise.resolve(state.openid)
  if(identifying)return identifying
  const version=editNumber
  identifying=callRoom({action:'whoami'},true).then(data=>{
    state.openid=data && data.openid || ''
    if(state.openid && version===editNumber && !editNumber){
      state.profile=null
      const saved=getProfile()
      if(saved.unsynced)saveNickname(saved.nickname)
      else if(data.nickname)setProfile({...saved,nickname:data.nickname})
      else if(saved.nickname!=='雀士')setProfile(saved)
    }
    return state.openid
  }).finally(()=>{identifying=null})
  return identifying
}

// 实时监听「本人座位视图」。返回 watcher（用 .close() 关闭）；
// 不支持或权限不足时返回 null，调用方继续依赖轮询兜底。
function watchGameView(roomId, openid, onChange, onDisconnect) {
  try {
    if (!wx.cloud || state.localMode || !roomId || !openid || typeof wx.cloud.database !== 'function') {
      return null
    }
    const db = wx.cloud.database()
    const docId = 'v_' + roomId + '_' + openid
    let closed = false
    const watcher = db.collection('gameViews').doc(docId).watch({
      onChange(snapshot) {
        if (closed || !snapshot || !snapshot.docs || !snapshot.docs.length) return
        const doc = snapshot.docs[0]
        if (doc && doc.view) onChange(doc.view)
      },
      onError(err) {
        // 权限未配置/集合不存在/网络断开：关闭监听，轮询仍可保证可用
        if (!closed && onDisconnect) onDisconnect()
        console.warn('[gameViews watch]', err && (err.errMsg || err.message))
        closed = true
        try { watcher.close() } catch (e) {}
      }
    })
    return {
      close() {
        closed = true
        try { watcher.close() } catch (e) {}
      }
    }
  } catch (err) {
    console.warn('[watchGameView] unavailable', err && err.message)
    return null
  }
}

module.exports = { state, getProfile, setProfile, saveNickname, callRoom, callGame, initCloud, ensureOpenid, watchGameView }
