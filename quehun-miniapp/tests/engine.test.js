const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const M = require(path.join(__dirname, '..', 'miniprogram', 'utils', 'mahjong.js'))

test('牌山：四人 136 张、三人 108 张且无二至八万、十七步使用 136 张', () => {
  assert.equal(M.buildWall(4, false).length, 136)
  assert.equal(M.buildWall(3, false).length, 108)
  assert.equal(M.buildWall(2, true).length, 136)

  const wall3 = M.buildWall(3, false)
  assert.ok(wall3.every(t => !(t.t >= 1 && t.t <= 7)), '三人模式不应包含 2-8 万')

  const wall4 = M.buildWall(4, false)
  assert.equal(new Set(wall4.map(t => t.id)).size, 136, '每张牌 id 唯一')
})

test('红宝牌：开启时每种五各一张红五，关闭时没有', () => {
  const on = M.buildWall(4, true)
  assert.equal(on.filter(t => t.red).length, 3)
  assert.deepEqual(on.filter(t => t.red).map(t => t.t).sort((a, b) => a - b), [4, 13, 22])

  const off = M.buildWall(4, false)
  assert.equal(off.filter(t => t.red).length, 0)
})

test('和牌判定：标准形、听牌等待、七对、国士', () => {
  // 123 234 345 567 88 万
  const h = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 18, 19, 20]
  assert.ok(M.isWin(h, 0))
  assert.ok(!M.isWin(h.slice(0, 13), 0))
  assert.deepEqual(M.waitsOf(h.slice(0, 13), 0), [20])

  // 七对子
  assert.ok(M.isWin([0, 0, 3, 3, 6, 6, 9, 9, 12, 12, 15, 15, 18, 18], 0))

  // 国士无双
  assert.ok(M.isWin([0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33, 27], 0))
})

test('鸣牌候选：吃、碰、杠', () => {
  assert.deepEqual(M.chiOptions([1, 2, 5, 6], 0, 4), [[0, 1, 2]])
  assert.ok(M.ponOption([5, 5, 9], 5))
  assert.ok(M.kanOption([5, 5, 5, 9], 5))
  assert.ok(!M.ponOption([5, 9], 5))
})

test('番型计算：立直自摸平和、混一色一气役牌、副露降番', () => {
  const h = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 18, 19, 20]
  const y = M.calcYaku({
    handTypes: h, melds: [], winTile: 18,
    ctx: { riichi: true, tsumo: true, ippatsu: true, fantaan: true }
  })
  assert.ok(y.yaku.some(x => x.name === '平和'))
  assert.ok(y.yaku.some(x => x.name === '门前清自摸和'))
  assert.ok(y.han >= 3)

  const y2 = M.calcYaku({
    handTypes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 31, 31, 31, 0, 0],
    melds: [], ctx: { bakaze: 0, jikaze: 0 }
  })
  assert.ok(y2.yaku.some(x => x.name === '混一色'))
  assert.ok(y2.yaku.some(x => x.name === '一气通贯'))
  assert.ok(y2.yaku.some(x => x.name === '役牌'))

  // 副露后混一色由 3 番降为 2 番
  const y3 = M.calcYaku({
    handTypes: [3, 4, 5, 6, 7, 8, 0, 0, 27, 27, 27],
    melds: [{ type: 'pon', tiles: [{ t: 31 }, { t: 31 }, { t: 31 }] }],
    ctx: {}
  })
  assert.equal(y3.yaku.find(x => x.name === '混一色').han, 2)
})

test('计分：亲家/子家、自摸/荣和支付结构', () => {
  const h = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 18, 19, 20]
  const s = M.score({
    handTypes: h, melds: [],
    ctx: { riichi: true, tsumo: true, ippatsu: true, doraIndicators: [20] },
    dealer: false, tsumo: true
  })
  assert.ok(s.han >= 1)
  assert.ok(s.payments.tsumoDealer > 0)
  assert.ok(s.payments.tsumoNon > 0)

  const s2 = M.score({
    handTypes: [0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 9, 9, 12, 12],
    melds: [], ctx: {}, dealer: true, tsumo: false
  })
  assert.ok(s2.han >= 1)
  assert.equal(s2.payments.ron % 100, 0)
})

test('座位风：按庄家与人数计算', () => {
  assert.equal(M.seatWind(0, 0, 4), 0)
  assert.equal(M.seatWind(1, 0, 4), 1)
  assert.equal(M.seatWind(3, 0, 4), 3)
  // 三人模式只有东南西
  assert.equal(M.seatWind(2, 0, 3), 2)
})
