const { OPTIONS, defaultsFor, indexOf, labelOf, minHanLabel } = require('../../utils/settings')
const { callRoom, getProfile } = require('../../utils/cloud')

const MODES = [
  { value: 2, title: '2 人', desc: '十七步' },
  { value: 3, title: '3 人', desc: '三人麻将' },
  { value: 4, title: '4 人', desc: '四人麻将' }
]

Page({
  data: {
    modes: MODES,
    mode: 4,
    settings: defaultsFor(4),
    optRounds: OPTIONS.rounds,
    optPoints: OPTIONS.initialPoints,
    optUma: OPTIONS.uma,
    optTime: OPTIONS.thinkTime,
    optMinHan: OPTIONS.minHan,
    optMinHan2: OPTIONS.minHan2,
    optBuildTime: OPTIONS.buildTime,
    idx: {},
    labels: {},
    creating: false
  },

  onLoad() {
    this.refresh()
  },

  refresh() {
    const s = this.data.settings
    const mode = this.data.mode
    this.setData({
      idx: {
        rounds: indexOf('rounds', s.rounds),
        initialPoints: indexOf('initialPoints', s.initialPoints),
        uma: indexOf('uma', s.uma),
        thinkTime: indexOf('thinkTime', s.thinkTime),
        minHan: (mode === 2 ? OPTIONS.minHan2 : OPTIONS.minHan).values.indexOf(s.minHan),
        buildTime: indexOf('buildTime', s.buildTime)
      },
      labels: {
        rounds: labelOf('rounds', s.rounds),
        initialPoints: labelOf('initialPoints', s.initialPoints),
        uma: labelOf('uma', s.uma),
        thinkTime: labelOf('thinkTime', s.thinkTime),
        minHan: minHanLabel(s.minHan, mode),
        buildTime: labelOf('buildTime', s.buildTime)
      }
    })
  },

  // 切换模式时恢复该模式的默认设置，避免带入不适用的选项
  onModeTap(e) {
    const mode = Number(e.currentTarget.dataset.mode)
    if (mode === this.data.mode) return
    this.setData({ mode, settings: defaultsFor(mode) })
    this.refresh()
  },

  onPicker(e) {
    const field = e.currentTarget.dataset.field
    const opt = OPTIONS[field]
    const value = opt.values[Number(e.detail.value)]
    this.setData({ ['settings.' + field]: value })
    this.refresh()
  },

  onMinHan(e) {
    const opt = this.data.mode === 2 ? OPTIONS.minHan2 : OPTIONS.minHan
    const value = opt.values[Number(e.detail.value)]
    this.setData({ 'settings.minHan': value })
    this.refresh()
  },

  onSwitch(e) {
    const field = e.currentTarget.dataset.field
    this.setData({ ['settings.' + field]: e.detail.value })
  },

  createRoom() {
    if (this.data.creating) return
    this.setData({ creating: true })
    callRoom({
      action: 'create',
      mode: this.data.mode,
      settings: this.data.settings,
      profile: getProfile()
    })
      .then(data => {
        wx.redirectTo({
          url: '/pages/room/room?id=' + data.roomId
        })
      })
      .catch(() => {
        this.setData({ creating: false })
      })
  }
})
