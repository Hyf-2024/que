const test = require('node:test')
const assert = require('node:assert/strict')
const { createCloudMock } = require('./helpers/mock-cloud')

const players = n => Array.from({ length: n }, (_, i) => ({ openid: 'u' + i, nickname: '玩家' + i }))

async function init(mock, settings = {}) {
  const roomId = 'host-' + Math.random().toString(36).slice(2, 8)
  mock.seedRoom(roomId, 4, players(4), settings)
  const res = await mock.callAs('u0', {
    action: 'init', roomId, mode: 4, players: players(4),
    minHan: 0, settings: Object.assign({ redFives: true, fantaan: true }, settings)
  })
  assert.equal(res.code, 0, res.msg)
  return roomId
}

async function get(mock, roomId, openid = 'u0') {
  const r = await mock.callAs(openid, { action: 'get', roomId })
  assert.equal(r.code, 0, r.msg)
  return r.data
}

test('未到托管时间不会自动打牌', async () => {
  const mock = createCloudMock()
  const roomId = await init(mock, { thinkTime: 10 })
  await get(mock, roomId) // 首次请求仅建立截止时间
  const g = await get(mock, roomId)
  assert.equal(g.discardCount, 0)
  mock.restore()
})

test('超时后由 get 惰性托管当前座位打牌，并标记 hosting', async () => {
  const mock = createCloudMock()
  const roomId = await init(mock, { thinkTime: 0 })
  const armed = await get(mock, roomId)
  const dealer = armed.turn

  // thinkTime=0：第二次轮询即触发托管
  const after = await get(mock, roomId, 'u1')
  assert.ok(after.discardCount >= 1, '应已自动打出至少一张牌')
  const stored = mock.docs.get('g_' + roomId)
  assert.equal(stored.players[dealer].hosting, true)
  mock.restore()
})

test('全员超时托管可自动推进到本局结束，不卡死', async () => {
  const mock = createCloudMock()
  const roomId = await init(mock, { thinkTime: 0 })
  let g = null
  // 每个动作最多需要两次 get（第一次武装截止、第二次执行），给足上限
  for (let i = 0; i < 400; i++) {
    g = await get(mock, roomId)
    if (g.phase === 'end') break
  }
  assert.equal(g.phase, 'end', '托管应推进到结算，最后 discardCount=' + g.discardCount)
  assert.ok(g.result && g.result.type)
  mock.restore()
})

test('托管中玩家一旦手动打牌，立即解除 hosting', async () => {
  const mock = createCloudMock()
  const roomId = await init(mock, { thinkTime: 10 })
  let g = await get(mock, roomId)
  const dealer = g.turn

  // 模拟该座位此前已被托管标记
  const stored = mock.docs.get('g_' + roomId)
  stored.players[dealer].hosting = true
  mock.docs.set('g_' + roomId, stored)

  const view = await get(mock, roomId, 'u' + dealer)
  const tile = view.players.find(p => p.seat === dealer).hand[0]
  const r = await mock.callAs('u' + dealer, { action: 'discard', roomId, tileId: tile.id })
  assert.equal(r.code, 0, r.msg)
  const me = r.data.players.find(p => p.seat === dealer)
  assert.equal(me.hosting, false)
  mock.restore()
})
