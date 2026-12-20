const { settingsLabels, MODE_LABEL } = require('../../utils/settings')
const { callRoom, getProfile } = require('../../utils/cloud')

Page({
  data: {
    room: null,
    seats: [],
    modeLabel: '',
    labels: [],
    isOwner: false,
    inRoom: false,
    meReady: false,
    loading: true,
    error: ''
  },

  onLoad(options) {
    this.roomId = options.id || ''
    this.watcher = null
    this.pollTimer = null
  },

  onShow() {
    if (!this.roomId) {
      this.setData({ loading: false, error: '缺少房间参数，请从分享卡片或房间号重新进入' })
      return
    }
    this.ensureOpenid().then(() => {
      this.fetchRoom()
      this.startWatch()
    })
  },

  onHide() {
    this.stopSync()
  },

  onUnload() {
    this.stopSync()
  },

  ensureOpenid() {
    const app = getApp()
    if (app.globalData.openid) return Promise.resolve(app.globalData.openid)
    return callRoom({ action: 'whoami' }).then(data => {
      app.globalData.openid = data.openid
      return data.openid
    })
  },

  fetchRoom() {
    return callRoom({ action: 'get', roomId: this.roomId })
      .then(room => {
        this.applyRoom(room)
      })
      .catch(() => {
        this.setData({ loading: false, error: '房间不存在或已结束' })
      })
  },

  // 实时同步：优先使用数据库监听，失败时退化为轮询
  startWatch() {
    if (this.watcher || this.pollTimer) return
    const db = wx.cloud.database()
    try {
      this.watcher = db
        .collection('rooms')
        .doc(this.roomId)
        .watch({
          onChange: snapshot => {
            const doc = snapshot.docs && snapshot.docs[0]
            if (!doc) {
              this.setData({ loading: false, error: '房间已解散' })
              return
            }
            this.applyRoom(doc)
          },
          onError: err => {
            console.warn('实时监听不可用，改为轮询', err)
            this.watcher = null
            this.startPolling()
          }
        })
    } catch (err) {
      console.warn('实时监听不可用，改为轮询', err)
      this.watcher = null
      this.startPolling()
    }
  },

  startPolling() {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      this.fetchRoom()
    }, 3000)
  },

  stopSync() {
    if (this.watcher) {
      this.watcher.close()
      this.watcher = null
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  },

  applyRoom(room) {
    const app = getApp()
    const openid = app.globalData.openid
    const players = room.players || []
    const me = players.find(p => p.openid === openid)

    const seats = []
    for (let i = 0; i < room.mode; i++) {
      const p = players.find(x => x.seat === i)
      seats.push(
        p
          ? Object.assign({}, p, { occupied: true, initial: String(p.nickname || '雀').charAt(0) })
          : { seat: i, occupied: false }
      )
    }

    this.setData({
      room,
      seats,
      modeLabel: MODE_LABEL[room.mode] || room.mode + ' 人模式',
      labels: settingsLabels(room.settings, room.mode),
      isOwner: room.ownerOpenid === openid,
      inRoom: !!me,
      meReady: !!(me && me.ready),
      loading: false,
      error: ''
    })

    // 通过分享进入但尚未入座：提示加入
    if (!me && room.status === 'waiting') {
      if (players.length >= room.mode) {
        wx.showToast({ title: '房间已满', icon: 'none' })
      } else if (!this.joinPrompted) {
        this.joinPrompted = true
        wx.showModal({
          title: '加入房间',
          content: '要加入房间 ' + room.roomNo + ' 吗？',
          confirmText: '加入',
          success: res => {
            if (res.confirm) this.doJoin()
          }
        })
      }
    }
  },

  joinRoom() {
    this.doJoin()
  },

  doJoin() {
    callRoom({
      action: 'join',
      roomId: this.roomId,
      profile: getProfile()
    })
      .then(() => this.fetchRoom())
      .catch(() => {})
  },

  toggleReady() {
    callRoom({
      action: 'ready',
      roomId: this.roomId,
      ready: !this.data.meReady
    })
      .then(() => this.fetchRoom())
      .catch(() => {})
  },

  startGame() {
    callRoom({ action: 'start', roomId: this.roomId })
      .then(() => {
        wx.showToast({ title: '对局已开始', icon: 'success' })
        this.fetchRoom()
      })
      .catch(() => {})
  },

  copyRoomNo() {
    const no = this.data.room && this.data.room.roomNo
    if (!no) return
    wx.setClipboardData({ data: String(no) })
  },

  leaveRoom() {
    wx.showModal({
      title: '退出房间',
      content: this.data.isOwner ? '你是房主，退出后房主将转给其他玩家。确定退出吗？' : '确定退出当前房间吗？',
      success: res => {
        if (!res.confirm) return
        callRoom({ action: 'leave', roomId: this.roomId })
          .then(() => {
            this.stopSync()
            wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/index/index' }) })
          })
          .catch(() => {})
      }
    })
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' })
  },

  goAssistant() {
    const room = this.data.room
    if (!room) return
    const s = room.settings || {}
    wx.navigateTo({
      url: '/pages/assistant/assistant?minHan=' + (s.minHan || 0) + '&mode=' + room.mode + '&fantaan=' + (s.fantaan ? 1 : 0)
    })
  },

  onShareAppMessage() {
    const room = this.data.room
    return {
      title: room ? '【' + room.roomNo + '】来打 ' + room.mode + ' 人麻将，就等你了' : '来打一场麻将',
      path: '/pages/room/room?id=' + this.roomId
    }
  }
})
