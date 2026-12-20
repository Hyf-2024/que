const { analyze, tileIdx, idxName, idxSuit, idxNum, SUIT_NAME, HONORS, WINDS } = require('../../utils/analyzer')
const { OPTIONS } = require('../../utils/settings')

const PAD_SUIT = [
  { suit: 'm', name: '万', tiles: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { suit: 'p', name: '筒', tiles: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { suit: 's', name: '条', tiles: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { suit: 'z', name: '字', tiles: [1, 2, 3, 4, 5, 6, 7] }
]

const KIND_OPTIONS = [
  { label: '顺子', value: 'run', size: 3 },
  { label: '刻子', value: 'set', size: 3 },
  { label: '杠', value: 'kan', size: 4 }
]

function tileLabel(t) {
  return t[0] === 'z' ? HONORS[Number(t.slice(1)) - 1] : t.slice(1) + SUIT_NAME[t[0]]
}

function meldTiles(kind, suit, num) {
  if (kind === 'run') return [suit + num, suit + (num + 1), suit + (num + 2)]
  const size = kind === 'kan' ? 4 : 3
  const list = []
  for (let i = 0; i < size; i++) list.push(suit + num)
  return list
}

function meldLabel(meld) {
  if (meld.kind === 'run') return meld.tiles.map(t => t.slice(1)).join('') + SUIT_NAME[meld.tiles[0][0]]
  return tileLabel(meld.tiles[0]) + (meld.kind === 'kan' ? '（杠）' : '（刻）')
}

Page({
  data: {
    mode: 4,
    seventeen: false,
    dora: 0,
    fantaan: true,
    minHan: 0,
    minHanLabels: OPTIONS.minHan.labels,
    minHanIndex: 0,

    pads: [],
    hand: [],
    handView: [],
    maxHand: 14,
    melds: [],
    meldForm: { show: false, kindIdx: 0, suitIdx: 0, tileIdx: 0 },
    kindLabels: KIND_OPTIONS.map(k => k.label),
    suitLabels: ['万', '筒', '条', '字'],
    tileLabels: [],

    riichi: false,
    tsumo: false,
    windLabels: ['东', '南', '西', '北'],
    bakazeIdx: 0,
    jikazeIdx: 1,

    hasTiles: false,
    shantenText: '-',
    currentHan: 0,
    done: [],
    possible: [],
    impossible: [],
    combos: []
  },

  onLoad(options) {
    const mode = Number(options.mode) === 3 ? 3 : Number(options.mode) === 2 ? 2 : 4
    const seventeen = mode === 2
    const hanOpt = seventeen ? OPTIONS.minHan2 : OPTIONS.minHan
    const minHan = hanOpt.values.indexOf(Number(options.minHan)) >= 0 ? Number(options.minHan) : hanOpt.values[seventeen ? 5 : 0]
    this.setData({
      mode,
      seventeen,
      riichi: seventeen,
      fantaan: options.fantaan !== '0',
      minHan,
      minHanLabels: hanOpt.labels,
      minHanIndex: hanOpt.values.indexOf(minHan),
      pads: this.buildPads(mode),
      tileLabels: this.buildTileLabels(0)
    })
    this.rebuild()
  },

  buildPads(mode) {
    return PAD_SUIT.map(row => ({
      suit: row.suit,
      name: row.name,
      tiles: row.tiles.map(n => {
        const t = row.suit + n
        const disabled = mode === 3 && row.suit === 'm' && n >= 2 && n <= 8
        return { t, label: row.suit === 'z' ? HONORS[n - 1] : String(n), disabled }
      })
    }))
  },

  buildTileLabels(suitIdx) {
    const suit = PAD_SUIT[suitIdx].suit
    return PAD_SUIT[suitIdx].tiles.map(n => (suit === 'z' ? HONORS[n - 1] : String(n)))
  },

  // ---------- 输入 ----------
  addTile(e) {
    const t = e.currentTarget.dataset.tile
    const pad = this.data.pads.find(p => p.suit === t[0])
    const tile = pad && pad.tiles.find(x => x.t === t)
    if (!tile || tile.disabled) return
    if (this.data.hand.length >= this.data.maxHand) {
      wx.showToast({ title: '手牌已满', icon: 'none' })
      return
    }
    const used = this.data.hand.filter(x => x === t).length + this.data.melds.reduce((s, m) => s + m.tiles.filter(x => x === t).length, 0)
    if (used >= 4) {
      wx.showToast({ title: '该牌已有 4 张', icon: 'none' })
      return
    }
    this.setData({ hand: this.data.hand.concat(t) })
    this.rebuild()
  },

  removeTile(e) {
    const i = Number(e.currentTarget.dataset.index)
    const hand = this.data.hand.slice()
    hand.splice(i, 1)
    this.setData({ hand })
    this.rebuild()
  },

  clearHand() {
    this.setData({ hand: [] })
    this.rebuild()
  },

  // ---------- 副露 ----------
  toggleMeldForm() {
    this.setData({ 'meldForm.show': !this.data.meldForm.show })
  },

  onMeldKind(e) {
    this.setData({ 'meldForm.kindIdx': Number(e.detail.value) })
  },

  onMeldSuit(e) {
    const idx = Number(e.detail.value)
    this.setData({
      'meldForm.suitIdx': idx,
      'meldForm.tileIdx': 0,
      tileLabels: this.buildTileLabels(idx)
    })
    if (idx === 3 && this.data.meldForm.kindIdx === 0) this.setData({ 'meldForm.kindIdx': 1 })
  },

  onMeldTile(e) {
    this.setData({ 'meldForm.tileIdx': Number(e.detail.value) })
  },

  confirmMeld() {
    const f = this.data.meldForm
    const suitIdx = f.suitIdx
    const suit = PAD_SUIT[suitIdx].suit
    const num = PAD_SUIT[suitIdx].tiles[f.tileIdx]
    const kind = suit === 'z' ? (f.kindIdx === 2 ? 'kan' : 'set') : KIND_OPTIONS[f.kindIdx].value
    if (kind === 'run' && num > 7) {
      wx.showToast({ title: '顺子需从 1-7 起', icon: 'none' })
      return
    }
    const tiles = meldTiles(kind, suit, num)
    const meld = { kind, tiles, label: meldLabel({ kind, tiles }), kindLabel: KIND_OPTIONS.find(k => k.value === kind).label }
    const usedSize = this.data.melds.reduce((s, m) => s + m.tiles.length, 0) + tiles.length
    if (usedSize > 14) {
      wx.showToast({ title: '牌数超出', icon: 'none' })
      return
    }
    const melds = this.data.melds.concat(meld)
    this.setData({
      melds,
      'meldForm.show': false,
      riichi: false
    })
    this.trimHand(melds)
    this.rebuild()
  },

  trimHand(melds) {
    const maxHand = 14 - melds.reduce((s, m) => s + m.tiles.length, 0)
    const hand = this.data.hand.slice(0, maxHand)
    this.setData({ hand, maxHand })
  },

  removeMeld(e) {
    const i = Number(e.currentTarget.dataset.index)
    const melds = this.data.melds.slice()
    melds.splice(i, 1)
    this.setData({ melds })
    this.trimHand(melds)
    this.rebuild()
  },

  // ---------- 场况 ----------
  onMinHan(e) {
    const idx = Number(e.detail.value)
    const values = this.data.seventeen ? OPTIONS.minHan2.values : OPTIONS.minHan.values
    this.setData({ minHanIndex: idx, minHan: values[idx] })
    this.rebuild()
  },

  // 十七步：宝牌计入番缚
  onDora(e) {
    const dora = Math.max(0, Math.min(20, Number(e.detail.value) || 0))
    this.setData({ dora })
    this.rebuild()
  },

  onRiichi(e) {
    this.setData({ riichi: e.detail.value })
    this.rebuild()
  },

  onTsumo(e) {
    this.setData({ tsumo: e.currentTarget.dataset.v === '1' })
    this.rebuild()
  },

  onBakaze(e) {
    this.setData({ bakazeIdx: Number(e.detail.value) })
    this.rebuild()
  },

  onJikaze(e) {
    this.setData({ jikazeIdx: Number(e.detail.value) })
    this.rebuild()
  },

  // ---------- 分析 ----------
  rebuild() {
    const d = this.data
    const hasTiles = d.hand.length + d.melds.length > 0
    if (!hasTiles) {
      this.setData({ hasTiles: false, done: [], possible: [], impossible: [], combos: [], currentHan: 0, shantenText: '-' })
      return
    }
    const dora = d.seventeen ? d.dora : 0
    const res = analyze({
      hand: d.hand,
      melds: d.seventeen ? [] : d.melds,
      riichi: d.seventeen ? true : d.riichi,
      tsumo: d.seventeen ? false : d.tsumo,
      bakaze: WINDS[d.bakazeIdx],
      jikaze: WINDS[d.jikazeIdx],
      fantaan: d.fantaan,
      seventeen: d.seventeen,
      // 先按扣除宝牌后的门槛取组合，再在下方用含宝牌总番数过滤
      minHan: Math.max(0, d.minHan - dora)
    })

    const done = res.results.filter(r => r.status === 'done')
    const possible = res.results.filter(r => r.status === 'possible').sort((a, b) => a.missing - b.missing || b.han - a.han)
    const impossible = res.results.filter(r => r.status === 'impossible')
    const shanten = res.summary.shanten
    const combos = res.combos
      .map(c => Object.assign({}, c, { total: c.han + dora }))
      .filter(c => c.total >= d.minHan)

    this.setData({
      hasTiles: true,
      handView: d.hand.slice().sort((a, b) => tileIdx(a) - tileIdx(b)).map(t => ({ t, label: tileLabel(t), suit: t[0] })),
      shantenText: shanten < 0 ? '和牌形' : String(shanten),
      currentHan: res.summary.currentHan + dora,
      done,
      possible,
      impossible,
      combos
    })
  },

  showImpossible(e) {
    const item = this.data.impossible[Number(e.currentTarget.dataset.index)]
    if (item) wx.showModal({ title: item.name, content: item.need || '无法做成', showCancel: false })
  }
})
