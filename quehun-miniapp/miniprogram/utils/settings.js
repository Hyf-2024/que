// 每局设置：选项与默认值，前端与云函数保持一致

const OPTIONS = {
  rounds: {
    label: '对局长度',
    labels: ['东风战', '半庄战'],
    values: ['east', 'south']
  },
  initialPoints: {
    label: '起始点数',
    labels: ['20000 点', '25000 点', '30000 点'],
    values: [20000, 25000, 30000]
  },
  uma: {
    label: '顺位马点',
    labels: ['5-10', '10-20', '10-30'],
    values: ['5-10', '10-20', '10-30']
  },
  thinkTime: {
    label: '思考时间',
    labels: ['3 秒', '5 秒', '10 秒', '20 秒', '30 秒', '40 秒', '60 秒', '300 秒'],
    values: [3, 5, 10, 20, 30, 40, 60, 300]
  },
  callTime: {
    label:'吃碰杠',labels:['3 秒','5 秒','10 秒'],values:[3,5,10]
  },
  ronTime: {
    label:'荣和',labels:['5 秒','10 秒','15 秒','20 秒'],values:[5,10,15,20]
  },
  minHan: {
    label: '番缚',
    labels: ['无番缚', '1 番缚', '2 番缚', '3 番缚', '4 番缚'],
    values: [0, 1, 2, 3, 4]
  },
  // 双人十七步：原版规则为满贯缚，这里允许下调或上调
  // 数值为满足番缚所需的最低番数（满贯按 5 番计，役满为 13）
  minHan2: {
    label: '番缚',
    labels: ['无番缚', '1 番缚', '2 番缚', '3 番缚', '4 番缚', '满贯缚', '跳满缚', '倍满缚', '三倍满缚', '役满缚'],
    values: [0, 1, 2, 3, 4, 5, 6, 8, 11, 13]
  },
  buildTime: {
    label: '组牌时间',
    labels: ['1 分钟', '3 分钟', '5 分钟'],
    values: [60, 180, 300]
  }
}

const DEFAULT_SETTINGS = {
  rounds: 'east',
  initialPoints: 25000,
  returnPoints: 30000,
  uma: '5-10',
  fantaan: true,
  redFives: true,
  thinkTime: 20,
  callTime: 5,
  ronTime: 10,
  kuikae: true,
  nuki: false,
  chi3: false,
  tenpaiRepeat: true,
  abortive: true,
  minHan: 0,
  buildTime: 180
}

// 双人十七步默认设置：满贯缚，3 分钟组牌
const DEFAULT_SETTINGS_2P = Object.assign({}, DEFAULT_SETTINGS, { minHan: 5 })

function defaultsFor(mode) {
  return Object.assign({}, mode === 2 ? DEFAULT_SETTINGS_2P : DEFAULT_SETTINGS)
}

const MODE_LABEL = { 2: '双人 · 十七步', 3: '三人麻将', 4: '四人麻将' }

function indexOf(field, value) {
  const opt = OPTIONS[field]
  if (!opt) return -1
  return opt.values.indexOf(value)
}

function labelOf(field, value) {
  const i = indexOf(field, value)
  return i >= 0 ? OPTIONS[field].labels[i] : String(value)
}

function minHanLabel(value, mode) {
  const opt = mode === 2 ? OPTIONS.minHan2 : OPTIONS.minHan
  const i = opt.values.indexOf(Number(value))
  return i >= 0 ? opt.labels[i] : opt.labels[0]
}

// 用于房间页展示
function settingsLabels(settings, mode) {
  const s = Object.assign({}, defaultsFor(mode), settings || {})
  const base = [
    { label: '对局长度', value: labelOf('rounds', s.rounds) },
    { label: '起始点数', value: s.initialPoints + ' 点' }
  ]
  if (mode === 2) {
    return base.concat([
      { label: '番缚', value: minHanLabel(s.minHan, 2) },
      { label: '出牌限时', value: labelOf('thinkTime', s.thinkTime) },
      { label: '组牌时间', value: labelOf('buildTime', s.buildTime) }
    ])
  }
  return base.concat([
    { label: '返点', value: s.returnPoints + ' 点' },
    { label: '顺位马点', value: s.uma },
    { label: '食断', value: s.fantaan ? '有' : '无' },
    { label: '红宝牌', value: s.redFives ? '有' : '无' },
    { label: '思考时间', value: labelOf('thinkTime', s.thinkTime) },
    { label: '番缚', value: minHanLabel(s.minHan, mode) }
  ])
}

module.exports = {
  OPTIONS,
  DEFAULT_SETTINGS,
  DEFAULT_SETTINGS_2P,
  defaultsFor,
  MODE_LABEL,
  indexOf,
  labelOf,
  minHanLabel,
  settingsLabels
}
