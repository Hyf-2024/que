// 每局设置：选项与默认值，前端与云函数保持一致

const BOT_LEVELS = {easy:'简单',normal:'普通',hard:'困难'}
const validLevel = value => typeof value === 'string' && Object.hasOwn(BOT_LEVELS,value)
const botLabel = value => validLevel(value) ? BOT_LEVELS[value] : BOT_LEVELS.normal

const THINK_TIMES = [3, 5, 10, 20, 30, 40, 60]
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
    labels: THINK_TIMES.map(seconds => seconds + ' 秒'),
    values: THINK_TIMES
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
  thinkTime: 5,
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

function normalizeThinkTime(value) {
  const seconds = Number(value)
  return THINK_TIMES.includes(seconds) ? seconds : DEFAULT_SETTINGS.thinkTime
}

// 点击设置名称可查看按当前玩法和选项生成的说明。
function settingHelp(field, mode, s) {
  switch (field) {
    case 'uma': {
      const [inner, outer] = s.uma.split('-').map(Number)
      const scores = mode === 3 ? [outer, 0, -outer] : [outer, inner, -inner, -outer]
      const breakdown = scores.map((v, i) => '第' + (i+1) + '名 ' + (v > 0 ? '+' : '') + v).join('，')
      return '整场结束时，按名次给最终顺位分加分或扣分，不影响每局手里的点数。\n\n当前选了 ' + s.uma + '。' + breakdown + '。'
    }
    case 'fantaan':
      return '断幺九指整副牌只用万、筒、条的 2 到 8，不含 1、9、风牌和三元牌。\n\n开启后，吃、碰或明杠过也能算断幺九，计 1 番。关闭后，只有门前清才能算这个役。'
    case 'returnPoints':
      return '结算时，个人点数减去返点，每 1000 点折算为 1 分，再加上顺位马点。\n\n例如持有 35000 点，扣除 30000 点后得 5 分。全桌返点与起始点数的差额归第一名。'
    case 'rounds': {
      const n = mode === 3 ? 3 : 4
      return '东风战只打东场，共 ' + n + ' 局。半庄战打东、南两场，共 ' + n*2 + ' 局。连庄时会多打。'
    }
    case 'initialPoints':
      return '开局时每位玩家都有 ' + s.initialPoints + ' 点。之后根据和牌、放铳等情况增减。'
    case 'minHan':
      return '和牌至少要达到的番数。无番缚也要有役，只有宝牌不能和。\n\n' +
        (s.minHan ? '当前至少需要 ' + s.minHan + ' 番。有役后，宝牌也计入总番数。' : '例如只有断幺九这 1 番，选无番缚或 1 番缚都能和，选 2 番缚就不够。')
    case 'thinkTime':
      return '每次轮到你出牌或回应别人打出的牌，都有 ' + s.thinkTime + ' 秒。超时能和就自动和，否则自动出牌或跳过回应。' +
        (mode === 2 ? '\n\n十七步的组牌时间单独计算。' : '')
    case 'buildTime':
      return '十七步开局时，从 34 张牌中选 13 张组成听牌。超过 ' + s.buildTime/60 + ' 分钟还没确认，系统会尝试自动组牌。'
    case 'redFives':
      return '开启后，' + (mode === 3 ? '五筒、五条' : '五万、五筒、五条') + '各有一张红五。红五可当普通五使用，和牌时每张额外加 1 番。只有宝牌不能和。'
  }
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
      { label: '组牌时间', value: labelOf('buildTime', s.buildTime) },
      { label: '红宝牌', value: s.redFives ? '有' : '无' }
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
  BOT_LEVELS, validLevel, botLabel,
  OPTIONS,
  DEFAULT_SETTINGS,
  DEFAULT_SETTINGS_2P,
  defaultsFor,
  MODE_LABEL,
  indexOf,
  labelOf,
  minHanLabel,
  settingsLabels,
  settingHelp,
  normalizeThinkTime
}
