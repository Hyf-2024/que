const { callRoom, getProfile } = require('../../utils/cloud')

Page({
  data: {
    profile: { nickname: '', avatar: '' },
    roomNo: ''
  },

  onShow() {
    const app = getApp()
    this.setData({ profile: getProfile() })
    if (!app.globalData.openid) {
      callRoom({ action: 'whoami' })
        .then(data => {
          app.globalData.openid = data.openid
        })
        .catch(() => {})
    }
  },

  onChooseAvatar(e) {
    const avatar = e.detail.avatarUrl
    this.setData({ 'profile.avatar': avatar })
    this.saveProfile()
  },

  onNicknameInput(e) {
    this.setData({ 'profile.nickname': e.detail.value })
  },

  onNicknameBlur() {
    this.saveProfile()
  },

  saveProfile() {
    const profile = this.data.profile
    const app = getApp()
    app.globalData.profile = profile
    wx.setStorageSync('profile', profile)
  },

  goCreate() {
    if (!this.checkProfile()) return
    wx.navigateTo({ url: '/pages/create/create' })
  },

  goYaku() {
    wx.navigateTo({ url: '/pages/yaku/yaku' })
  },

  onRoomNoInput(e) {
    this.setData({ roomNo: e.detail.value })
  },

  joinByRoomNo() {
    if (!this.checkProfile()) return
    const roomNo = String(this.data.roomNo || '').trim()
    if (!/^\d{6}$/.test(roomNo)) {
      wx.showToast({ title: '请输入 6 位房间号', icon: 'none' })
      return
    }
    callRoom({ action: 'get', roomNo })
      .then(room => {
        wx.navigateTo({ url: '/pages/room/room?id=' + room.roomId })
      })
      .catch(() => {})
  },

  checkProfile() {
    const profile = this.data.profile
    if (!profile.nickname || !String(profile.nickname).trim()) {
      wx.showToast({ title: '请先填写昵称', icon: 'none' })
      return false
    }
    return true
  }
})
