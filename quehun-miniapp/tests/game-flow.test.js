const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const { createCloudMock, findTenpaiIds } = require('./helpers/mock-cloud')
const MJ = require(path.join(__dirname, '..', 'miniprogram', 'utils', 'mahjong.js'))

const players = n => Array.from({ length: n }, (_, i) => ({ openid: 'u' + i, nickname: '玩家' + i }))

async function initGame(mock, { mode = 4, n = mode, roomId, minHan = 0 } = {}) {
  const id = roomId || ('r' + Math.random().toString(36).slice(2, 8))
  mock.seedRoom(id, mode, players(n), { minHan })
  const res = await mock.callAs('u0', {
    action: 'init', roomId: id, mode, players: players(n), minHan,
    settings: { redFives: true, fantaan: true }
  })
  assert.equal(res.code, 0, res.msg || 'init 失败')
  return { roomId: id, game: res.data }
}

test('init：四人 13*4 手牌、三人去 2-8 万、十七步进入组牌且每人 34 张牌池', async () => {
  {
    const mock = createCloudMock()
    const { roomId } = await initGame(mock, { mode: 4 })
    const stored = mock.docs.get('g_' + roomId)
    assert.equal(stored.players.length, 4)
    const allIds = stored.players.flatMap(p => p.hand.map(t => t.id))
    // 庄家起手 14 张，其余 13 张
    assert.equal(allIds.length, 53)
    assert.equal(new Set(allIds).size, 53, '起手手牌 id 不重复')
    assert.ok(stored.players.every(p => p.score === 25000))
    mock.restore()
  }
  {
    const mock = createCloudMock()
    const { roomId } = await initGame(mock, { mode: 3 })
    const stored = mock.docs.get('g_' + roomId)
    assert.equal(stored.players.length, 3)
    assert.ok(stored.players.every(p => p.hand.every(t => !(t.t >= 1 && t.t <= 7))))
    mock.restore()
  }
  {
    const mock = createCloudMock()
    const { roomId, game } = await initGame(mock, { mode: 2 })
    assert.equal(game.phase, 'build')
    const stored = mock.docs.get('g_' + roomId)
    assert.ok(stored.players.every(p => p.pool.length === 34))
    assert.ok(stored.players.every(p => p.hand.length === 0 && p.queue.length === 0))
    mock.restore()
  }
})

test('init：人数与模式不符返回错误', async () => {
  const mock = createCloudMock()
  mock.seedRoom('bad-count', 3, players(4))
  const res = await mock.callAs('u0', {
    action: 'init', roomId: 'bad-count', mode: 3, players: players(4), settings: {}
  })
  assert.equal(res.code, 1)
  assert.match(res.msg, /人数/)
  mock.restore()
})

test('init 幂等：同一房间重复创建返回同一牌局，不重新发牌', async () => {
  const mock = createCloudMock()
  const { roomId, game } = await initGame(mock, { mode: 4 })
  const again = await mock.callAs('u1', {
    action: 'init', roomId, mode: 4, players: players(4), settings: {}
  })
  assert.equal(again.code, 0)
  assert.equal(again.data.dealer, game.dealer)
  const hand0First = game.players.find(p => p.seat === 0).hand
  // u1 视角看不到 u0 手牌，直接比对存储（视图按牌面排序，这里按 id 排序后比较）
  const stored = mock.docs.get('g_' + roomId)
  const idsNow = stored.players[0].hand.map(t => t.id).sort((a, b) => a - b)
  const idsBefore = hand0First.map(t => t.id).sort((a, b) => a - b)
  assert.deepEqual(idsNow, idsBefore)
  mock.restore()
})

test('视图隔离：只能看到自己的 hand/pool/queue，他人只有张数与副露', async () => {
  const mock = createCloudMock()
  const { roomId } = await initGame(mock, { mode: 4 })
  const view = (await mock.callAs('u1', { action: 'get', roomId })).data
  for (const p of view.players) {
    if (p.seat === view.meSeat) {
      assert.ok(Array.isArray(p.hand) && [13, 14].includes(p.hand.length))
    } else {
      assert.equal(p.hand, undefined)
      assert.equal(p.pool, undefined)
      assert.equal(p.queue, undefined)
      assert.equal(typeof p.handCount, 'number')
    }
  }
  mock.restore()
})

test('十七步：组牌必须听牌；完成后可从待打牌中任选一张（非队首）打出', async () => {
  const mock = createCloudMock()
  const { roomId } = await initGame(mock, { mode: 2 })

  // 未听牌的 13 张不能提交：从真实牌池里挑一组向听数 >0 的
  const pool0 = mock.docs.get('g_' + roomId).players[0].pool
  let badHand = pool0.slice(0, 13)
  if (MJ.isTenpai(badHand, [])) {
    // 极小概率前 13 张已听牌，换一张牌破坏听牌
    const rest = pool0.slice(13)
    for (const r of rest) {
      const candidate = badHand.slice()
      candidate[0] = r
      if (!MJ.isTenpai(candidate, [])) { badHand = candidate; break }
    }
  }
  assert.equal(MJ.isTenpai(badHand, []), false, '测试构造的非法牌型应未听牌')
  const bad = await mock.callAs('u0', { action: 'build', roomId, tiles: badHand.map(t => t.id) })
  assert.equal(bad.code, 1)
  assert.match(bad.msg, /听牌/)

  // 两家都组出听牌
  for (const seat of [0, 1]) {
    const view = (await mock.callAs('u' + seat, { action: 'get', roomId })).data
    const ids = findTenpaiIds(MJ, view.players.find(p => p.seat === seat).pool)
    const r = await mock.callAs('u' + seat, { action: 'build', roomId, tiles: ids })
    assert.equal(r.code, 0, r.msg || '组牌失败')
  }

  let g = (await mock.callAs('u0', { action: 'get', roomId })).data
  assert.equal(g.phase, 'play')
  const dealer = g.dealer
  const openid = 'u' + dealer
  g = (await mock.callAs(openid, { action: 'get', roomId })).data
  const me = g.players.find(p => p.seat === dealer)
  assert.equal(me.queue.length, 21)

  // 故意选第 6 张，验证“自由打出”而不是只能打第一张
  const chosen = me.queue[5]
  const r = await mock.callAs(openid, { action: 'discard', roomId, tileId: chosen.id })
  assert.equal(r.code, 0, r.msg || '打牌失败')
  // 无人可鸣牌时窗口会立即结算并推进，因此直接校验落库结果
  const storedAfter = mock.docs.get('g_' + roomId)
  const dealerAfter = storedAfter.players.find(p => p.seat === dealer)
  assert.equal(dealerAfter.queue.length, 20)
  assert.ok(!dealerAfter.queue.some(t => t.id === chosen.id))
  assert.ok(dealerAfter.discards.some(d => d.id === chosen.id))
  mock.restore()
})

test('四人对局：全员跳过鸣牌后牌局持续推进，轮次/牌河增长', async () => {
  const mock = createCloudMock()
  const { roomId } = await initGame(mock, { mode: 4 })

  const get = async seat => (await mock.callAs('u' + seat, { action: 'get', roomId })).data
  let g = await get(0)
  const startCount = g.discardCount
  let actions = 0

  while (g.phase !== 'end' && g.discardCount < startCount + 12 && actions++ < 300) {
    if (g.phase === 'call') {
      let acted = false
      for (let seat = 0; seat < 4; seat++) {
        const v = await get(seat)
        const mine = v.players.find(p => p.seat === seat)
        if (v.phase === 'call' && mine.options && !mine.passed) {
          const r = await mock.callAs('u' + seat, { action: 'pass', roomId })
          assert.equal(r.code, 0, r.msg || 'pass 失败')
          g = r.data
          acted = true
          break
        }
      }
      if (!acted) g = await get(g.turn)
      continue
    }

    if (g.phase === 'play') {
      const seat = g.turn
      const v = await get(seat)
      const mine = v.players.find(p => p.seat === seat)
      if (mine.tsumo) {
        const r = await mock.callAs('u' + seat, { action: 'tsumo', roomId })
        if (r.code === 0) { g = r.data; break }
      }
      const tile = mine.hand[0]
      const r = await mock.callAs('u' + seat, { action: 'discard', roomId, tileId: tile.id })
      assert.equal(r.code, 0, r.msg || '打牌失败')
      g = r.data
    }
  }

  assert.ok(g.phase === 'end' || g.discardCount >= startCount + 12,
    '牌局应推进至少 12 次打牌，实际 discardCount=' + g.discardCount)
  mock.restore()
})

test('非当前回合打牌被拒绝', async () => {
  const mock = createCloudMock()
  const { roomId, game } = await initGame(mock, { mode: 4 })
  const other = (game.dealer + 1) % 4
  const view = (await mock.callAs('u' + other, { action: 'get', roomId })).data
  const tile = view.players.find(p => p.seat === other).hand[0]
  const r = await mock.callAs('u' + other, { action: 'discard', roomId, tileId: tile.id })
  assert.equal(r.code, 1)
  assert.match(r.msg, /轮/)
  mock.restore()
})

test('实时视图：每次落库按座位生成 gameViews，且不含他人手牌', async () => {
  const mock = createCloudMock()
  const { roomId, game } = await initGame(mock, { mode: 4 })

  // init 后即应物化 4 份视图
  for (let i = 0; i < 4; i++) {
    const doc = mock.docs.get('v_' + roomId + '_u' + i)
    assert.ok(doc, '缺少 u' + i + ' 的初始视图')
    assert.equal(doc.openid, 'u' + i)
  }

  // 庄家打一张，触发 saveGame -> publishViews
  const dealer = game.turn
  const stored = mock.docs.get('g_' + roomId)
  const tileId = stored.players[dealer].hand[0].id
  const r = await mock.callAs('u' + dealer, { action: 'discard', roomId, tileId })
  assert.equal(r.code, 0, r.msg)

  const mine = mock.docs.get('v_' + roomId + '_u' + dealer).view
  assert.equal(mine.meSeat, dealer)
  assert.ok(Array.isArray(mine.players[dealer].hand), '本人视图应含手牌')
  for (let s = 0; s < 4; s++) {
    if (s === dealer) continue
    assert.equal(mine.players[s].hand, undefined, '他人视图不能带 hand 数组')
    assert.equal(typeof mine.players[s].handCount, 'number')
  }

  // 其他座位的视图同样只含自己的手牌
  const otherSeat = (dealer + 1) % 4
  const otherView = mock.docs.get('v_' + roomId + '_u' + otherSeat).view
  assert.ok(Array.isArray(otherView.players[otherSeat].hand))
  assert.equal(otherView.players[dealer].hand, undefined)
  mock.restore()
})

test('非三麻不能拔北，托管要求明确开关且可取消',async t=>{
  const mock=createCloudMock()
  t.after(mock.restore)
  const {roomId,game}=await initGame(mock)
  const act=(action,enabled)=>mock.callAs('u'+game.turn,{roomId,action,enabled})
  assert.notEqual((await act('north')).code,0)
  assert.notEqual((await act('delegate','yes')).code,0)
  assert.equal((await act('delegate',true)).data.players[game.turn].delegated,true)
  assert.equal((await act('delegate',false)).data.players[game.turn].delegated,false)
})

test('技能操作走真实房间和牌局接口，B 桌一次重铸只扣一次，过期重放不再次扣款',async t=>{
  const mock=createCloudMock()
  t.after(mock.restore)
  const room=async (action,id='u0')=>{
    const r=await mock.callRoomAs(id,action)
    assert.equal(r.code,0,r.msg)
    return r.data
  }
  const {roomId}=await room({action:'create',mode:4,settings:{skill:true,economy:'B',rescue:true}})
  for(let seat=1;seat<4;seat++){
    await room({action:'join',roomId},'u'+seat)
    await room({action:'ready',roomId,ready:true},'u'+seat)
  }
  await room({action:'start',roomId})
  await mock.callAs('u0',{roomId,action:'init'})
  const read=()=>mock.docs.get('g_'+roomId)
  const p=read().players[read().turn]
  const event={action:'skill',id:'reforge',ids:[p.hand[0].id],roomId,expectedVersion:read().version}
  const first=await mock.callAs(p.openid,event)
  assert.equal(first.code,0,first.msg)
  assert.equal(first.data.skills.funds,39600)
  assert.equal(first.data.skills.items.length,6)
  assert.notEqual((await mock.callAs(p.openid,event)).code,0)
  assert.equal(read().players[p.seat].score,39600)
  assert.equal(read().buried.length,1)
})
