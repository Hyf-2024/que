App({
  globalData: {
    openid: '',
    profile: null
  },

  onLaunch() {
    if (!wx.cloud) {
      console.error('当前基础库过低，请使用 2.2.3 以上版本以使用云开发能力')
      return
    }
    wx.cloud.init({ env: 'sore-flamingo-d1gtg3oohb5317215', traceUser: true })

    this.globalData.profile = wx.getStorageSync('profile') || null

    // 获取当前用户 openid，用于判断房主身份与座位归属
    wx.cloud.callFunction({
      name: 'room',
      data: { action: 'whoami' }
    }).then(res => {
      const openid = res.result && res.result.data && res.result.data.openid
      if (openid) this.globalData.openid = openid
    }).catch(err => {
      console.error('获取用户身份失败', err)
    })
  }
})
