const { YAKU, hanText, matchesFilter } = require('../../utils/yaku')

const FILTERS = [
  { label: '全部', value: 'all' },
  { label: '1 番', value: '1' },
  { label: '2 番', value: '2' },
  { label: '3 番', value: '3' },
  { label: '6 番', value: '6' },
  { label: '役满', value: 'yakuman' },
  { label: '计分', value: 'score' }
]

Page({
  data: {
    keyword: '',
    filter: 'all',
    filters: FILTERS,
    list: []
  },

  onLoad() {
    this.build()
  },

  onKeyword(e) {
    this.setData({ keyword: e.detail.value })
    this.build()
  },

  onFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.value })
    this.build()
  },

  build() {
    const kw = String(this.data.keyword || '').trim()
    const filter = this.data.filter
    const list = YAKU.filter(y => {
      if (!matchesFilter(y, filter)) return false
      if (kw && y.name.indexOf(kw) < 0 && (y.cond || '').indexOf(kw) < 0) return false
      return true
    }).map(y => Object.assign({}, y, { hanText: hanText(y) }))
    this.setData({ list })
  },

  goDetail(e) {
    wx.navigateTo({
      url: '/pages/yaku-detail/yaku-detail?id=' + e.currentTarget.dataset.id
    })
  }
})
