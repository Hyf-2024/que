const { YAKU, hanText } = require('../../utils/yaku')

const TYPE_TEXT = {
  yaku: '一般役',
  yakuman: '役满',
  score: '计分规则'
}

Page({
  data: {
    yaku: null,
    typeText: '',
    openText: ''
  },

  onLoad(options) {
    const yaku = YAKU.find(y => y.id === options.id)
    if (!yaku) {
      wx.showToast({ title: '未找到该番型', icon: 'none' })
      setTimeout(() => wx.navigateBack(), 800)
      return
    }

    let openText
    if (yaku.type === 'score') {
      openText = '计分规则，不涉及鸣牌'
    } else if (yaku.hanOpen === 0) {
      openText = '门清限定：一旦吃、碰、杠即不成立'
    } else if (yaku.hanOpen === yaku.han) {
      openText = '鸣牌后同样成立，番数不变'
    } else {
      openText = '鸣牌后番数降为 ' + yaku.hanOpen + ' 番'
    }

    this.setData({
      yaku: Object.assign({}, yaku, { hanText: hanText(yaku) }),
      typeText: TYPE_TEXT[yaku.type] || '',
      openText
    })
  }
})
