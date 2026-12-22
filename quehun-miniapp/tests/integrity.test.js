const test = require('node:test')
const assert = require('node:assert/strict')
const { createCloudMock } = require('./helpers/mock-cloud')
const M = require('../cloudfunctions/game/mahjong')

const tiles = types => types.map((t, id) => ({ t, id }))
const ready = [0,1,2, 3,4,5, 11,12,13, 23,24,25, 31]
const unready = [0,2,4,6,8, 9,11,13,15,17, 27,28,29]

async function setup(t, mode = 4) {
  const mock = createCloudMock()
  t.after(mock.restore)
  mock.seedRoom('r', mode, Array.from({ length: mode }, (_, i) => ({ openid: 'u' + i })))
  const call = (seat, action, extra) => mock.callAs('u' + seat, { roomId: 'r', action, ...extra })
  const init = await call(0, 'init', { mode: 2, settings: { initialPoints: 1 }, players: [] })
  assert.equal(init.code, 0, init.msg)
  const read = () => mock.docs.get('g_r')
  const g = read()
  g.turn = g.dealer = 0
  if (mode === 4) { g.doraIndicators = []; g.uraIndicators = [] }
  return { call, g, read }
}

test('初始化采用数据库房间配置，拒绝非成员重复初始化', async t => {
  const { call, g } = await setup(t)
  assert.equal(g.mode, 4)
  assert.equal(g.players[0].score, 25000)
  assert.equal((await call(9, 'init')).code, 1)
})

function windowFor(seats, chankan = false) {
  return { discard: { seat: 0, tile: { t: 31, id: 99 } },
    eligible: Object.fromEntries(seats.map(i => [i, { ron: true }])),
    passed: [], pendingRons: [], pendingCall: null, chankan }
}

for (const n of [1, 2, 3]) test('流局点数守恒及立直棒继承，听牌人数 ' + n, async t => {
  const { call, g, read } = await setup(t)
  g.players.forEach((p, i) => { p.hand = tiles(i < n ? ready : unready) })
  g.round.riichiSticks = 2
  g.phase = 'call'
  g.callWindow = windowFor([1])
  g.wall = []
  assert.equal((await call(1, 'pass')).code, 0)
  const delta = Object.values(read().result.deltas)
  assert.deepEqual(delta, g.players.map((_, i) => i < n ? 3000 / n : -3000 / (4 - n)))
  for(const p of g.players) assert.equal((await call(p.seat, 'next')).code, 0)
  assert.equal(read().round.riichiSticks, 2)
})

test('补杠无人抢杠，原玩家摸岭上牌', async t => {
  const { call, g, read } = await setup(t)
  g.phase = 'call'
  g.callWindow = windowFor([1], true)
  const id = g.deadWall[0].id
  await call(1, 'pass')
  assert.equal(read().turn, 0)
  assert.equal(read().players[0].drawnId, id)
  assert.equal(read().callWindow, null)
})

test('头跳按座次，后提交者也能优先', async t => {
  const { call, g, read } = await setup(t)
  g.phase = 'call'
  g.callWindow = windowFor([1, 2])
  for (const i of [2, 1]) {
    g.players[i].hand = tiles(ready)
    g.players[i].riichi = true
  }
  for (const i of [2, 1]) assert.equal((await call(i, 'call', { type: 'ron' })).code, 0)
  assert.equal(read().result.winnerSeat, 1)
})

test('仅有红宝牌不能荣和', async t => {
  const { call, g, read } = await setup(t)
  g.players[0].hand = tiles([...unready, 31])
  g.players[1].hand = tiles(ready)
  g.players[1].hand[4].red = true
  assert.equal((await call(0, 'discard', { tileId: 13 })).code, 0)
  assert.ok(!read().callWindow?.eligible[1]?.ron)
})

test('庄家自摸红五计番，本场每人加付100点，立直棒只发一次', async t => {
  const { call, g, read } = await setup(t)
  const hand = tiles([...ready, 31])
  hand[4].red = true
  g.players[0].hand = hand
  g.players[0].drawnId = 13
  g.players[0].discards = tiles([9])
  g.round.honba = 1
  g.round.riichiSticks = 1
  const base = M.score({ handTypes: M.typesOf(hand), handTiles: hand, melds: [],
    dealer: true, tsumo: true, ctx: { tsumo: true } })
  assert.equal((await call(0, 'tsumo')).code, 0)
  const r = read().result
  assert.equal(r.yaku.find(y => y.name === '宝牌').han, 1)
  assert.equal(r.deltas[1], -base.payments.tsumoAll - 100)
  assert.equal(r.deltas[0], 1000 - 3 * r.deltas[1])
  assert.equal(read().round.riichiSticks, 0)
})

test('三人东风战第三局换庄结束', async t => {
  const { call, g, read } = await setup(t, 3)
  g.round.kyoku = 2
  g.phase = 'end'
  g.result = { type: 'ron', winnerSeat: 1 }
  for(const p of g.players) await call(p.seat, 'next')
  assert.equal(read().status, 'end')
})

test('同时跳过不会互相覆盖，冲突者刷新后可重试', async t => {
  const { call, g, read } = await setup(t)
  g.phase = 'call'
  g.callWindow = windowFor([1, 2])
  const results = await Promise.all([call(1, 'pass'), call(2, 'pass')])
  assert.deepEqual(results.map(r => r.code).sort(), [0, 1])
  const loser = results.findIndex(r => r.code === 1)
  assert.match(results[loser].msg, /刷新/)
  assert.equal((await call(loser + 1, 'pass')).code, 0)
  assert.equal(read().phase, 'play')
})

test('同一手牌指定不同和牌张，区分两面、边张与嵌张', () => {
  const handTypes = [0,1,2,3,4,5,6,7,8,9,9,18,19,20]
  for (const winTile of [18, 19, 20]) {
    const sc = M.score({ handTypes, winTile, tsumo: true })
    assert.equal(sc.yaku.some(y => y.name === '平和'), winTile === 18)
    assert.equal(sc.fu, winTile === 18 ? 20 : 30)
  }
})

test('二杯口与七对子选择较高点数，不重复计番', () => {
  const handTypes = [0,0,1,1,2,2,12,12,13,13,14,14,22,22]
  const sc = M.score({ handTypes, winTile: 12 })
  assert.ok(sc.yaku.some(y => y.name === '二杯口'))
  assert.ok(!sc.yaku.some(y => y.name === '七对子'))
})

test('荣和完成的刻子不计暗刻，单骑荣和可以四暗刻', () => {
  const handTypes = [0,0,0,4,4,4,11,11,11,20,20,20,29,29]
  const ron = M.score({ handTypes, winTile: 4 })
  assert.equal(ron.yakuman, 0)
  assert.ok(ron.yaku.some(y => y.name === '三暗刻'))
  assert.equal(M.score({ handTypes, winTile: 29 }).yakuman, 1)
})

test('三人万子指示牌、王牌与活牌分离', async t => {
  assert.equal(M.doraOf(0, 3), 8)
  assert.equal(M.doraOf(8, 3), 0)
  assert.equal(M.doraOf(0, 4), 1)
  const { g } = await setup(t, 3)
  assert.equal(g.wall.length, 54)
  assert.equal(g.deadWall.length, 14)
  assert.deepEqual(g.doraIndicators, [g.deadWall[4].t])
  assert.deepEqual(g.uraIndicators, [g.deadWall[5].t])
  const all = g.wall.concat(g.deadWall, ...g.players.map(p => p.hand))
  assert.equal(new Set(all.map(t => t.id)).size, 108)
})

test('立直后暗杠需保持面子和待牌', () => {
  assert.ok(M.canRiichiKan([31,31,31,0,1,2,9,10,11,18,19,20,27], 0, 31))
  assert.ok(!M.canRiichiKan([1,1,1,2,2,2,3,3,3,9,10,11,27], 0, 1))
})

test('过期操作不能改变牌局，立直后的下一次弃牌结束一发', async t => {
  const { g, call, read } = await setup(t)
  const p = g.players[0]
  p.riichi = p.ippatsu = true
  const tileId = p.hand.at(-1).id
  p.drawnId = tileId
  const stale = await call(0, 'discard', { tileId, expectedVersion: 55 })
  assert.equal(stale.code, 1)
  assert.equal(read().discardCount, 0)
  assert.equal((await call(0, 'discard', { tileId, expectedVersion: 0 })).code, 0)
  assert.equal(read().players[0].ippatsu, false)
  assert.equal(read().players[0].discards[0].riichi, false)
})

test('终局供托归首位，含马点与返点的顺位分守恒', async t => {
  const { g, call, read } = await setup(t)
  g.phase = 'end'
  g.round.kyoku = 3
  g.round.riichiSticks = 1
  g.players.forEach((p, i) => { p.score = [20000, 35000, 24000, 20000][i] })
  g.result = { type: 'ryuukyoku', tenpai: {} }
  for(const p of g.players) assert.equal((await call(p.seat, 'next')).code, 0)
  assert.equal(read().status, 'end')
  assert.equal(read().players[1].score, 36000)
  assert.deepEqual(read().result.final.map(r => r.points), [36, -1, -15, -20])
})

test('庄家首摸天和、闲家首摸地和均不要求立直', async t => {
  const { g, call, read } = await setup(t)
  for (const i of [0, 1]) {
    read().turn = i
    read().players[i].hand = tiles([...ready, 31])
    read().players[i].drawnId = 13
    const r = await call(i, 'get')
    assert.equal(r.data.players[i].tsumo.yaku[0].name, i ? '地和' : '天和')
  }
})

test('荣和后只展示赢家牌面，下一局仍能查看上局，不带编号或其他手牌',async t=>{
  const {call,g}=await setup(t)
  g.phase='call'
  g.callWindow=windowFor([1])
  g.players[1].hand=tiles(ready)
  g.players[1].riichi=true
  g.uraIndicators=[27]
  const before=(await call(2,'get')).data
  assert.equal(before.players[1].hand,undefined)
  assert.equal(before.result,null)
  const result=(await call(1,'call',{type:'ron'})).data.result
  assert.equal(result.reveal.hand.length,13)
  assert.equal(result.reveal.win.t,31)
  assert.deepEqual(result.reveal.ura,[27])
  assert.ok(result.reveal.hand.every(t=>t.id==null))
  for(const p of g.players) if(p.seat!==2) await call(p.seat,'next')
  const next=await call(2,'next')
  assert.equal(next.code,0,next.msg)
  assert.deepEqual(next.data.previous.result.reveal,result.reveal)
  assert.ok(next.data.previous.players.every(p=>!p.openid && !p.hand && !p.pool))
  assert.equal(next.data.result,null)
})

test('自摸的和牌张单独显示，未立直不展示里宝',async t=>{
  const {call,g}=await setup(t)
  g.players[0].hand=tiles([...ready,31])
  g.players[0].drawnId=13
  g.uraIndicators=[2]
  const result=(await call(0,'tsumo')).data.result
  assert.equal(result.reveal.hand.length,13)
  assert.equal(result.reveal.win.t,31)
  assert.deepEqual(result.reveal.ura,[])
})
