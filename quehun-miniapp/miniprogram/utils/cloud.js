// 云函数调用封装：统一处理 code/msg，出错时弹出提示
function callRoom(data) {
  return new Promise((resolve, reject) => {
    wx.cloud.callFunction({
      name: 'room',
      data
    }).then(res => {
      const result = res.result || {}
      if (result.code === 0) {
        resolve(result.data)
      } else {
        const msg = result.msg || '操作失败'
        wx.showToast({ title: msg, icon: 'none' })
        reject(new Error(msg))
      }
    }).catch(err => {
      console.error('[room] 调用失败', err)
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
      reject(err)
    })
  })
}

function getProfile() {
  const app = getApp()
  return (
    app.globalData.profile ||
    wx.getStorageSync('profile') || { nickname: '雀士', avatar: '' }
  )
}

module.exports = { callRoom, getProfile }
