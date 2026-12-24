const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const Module = require('module')

// ---- 内存 wx-server-sdk：支持 where 指令(in/neq)、doc、add、count ----
function createRoomMock() {
  const stores = { rooms: new Map(), games: new Map(), gameViews:new Map() }
  let openid = ''

  const cmd = {
    in: vals => ({ __op: 'in', vals }),
    neq: v => ({ __op: 'neq', v }),
    eq: v => ({ __op: 'eq', v })
  }
  const matchValue = (actual, cond) => {
    if (cond && typeof cond === 'object' && cond.__op) {
      if (cond.__op === 'in') return cond.vals.includes(actual)
      if (cond.__op === 'neq') return actual !== cond.v
      if (cond.__op === 'eq') return actual === cond.v
      return false
    }
    return actual === cond
  }

  let transactions = Promise.resolve()
  const collection = name => ({
    where(query) {
      const rows = () => [...stores[name].values()].filter(d =>
        Object.keys(query || {}).every(k => matchValue(d[k], query[k])))
      return {
        limit() { return this },
        orderBy() { return this },
        update: async ({data}) => {
          const matched = rows()
          matched.forEach(r => stores[name].set(r._id, Object.assign({}, r, data)))
          return {stats:{updated:matched.length}}
        },
        count: async () => ({ total: rows().length }),
        get: async () => ({ data: rows() })
      }
    },
    doc(id) {
      return {
        get: async () => ({ data: stores[name].get(id) || null }),
        set: async ({data}) => stores[name].set(id,{_id:id,...data}),
        update: async ({ data }) => {
          const cur = stores[name].get(id)
          if (cur) stores[name].set(id, Object.assign({}, cur, data))
        },
        remove: async () => stores[name].delete(id)
      }
    },
    add: async ({ data }) => {
      const _id = data._id || ('id_' + Math.random().toString(36).slice(2))
      stores[name].set(_id, Object.assign({ _id }, data))
      return { _id }
    }
  })

  const sdk = {
    init() {},
    DYNAMIC_CURRENT_ENV: 'test',
    database: () => ({
      runTransaction: fn => {
        const result = transactions.then(() => fn({ collection }))
        transactions = result.catch(() => {})
        return result
      },
      command: cmd,
      collection,
      createCollection: async () => ({})
    }),
    getWXContext: () => ({ OPENID: openid })
  }

  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return sdk
    return origLoad.call(this, request, parent, isMain)
  }
  const roomPath = path.join(__dirname, '..', 'cloudfunctions', 'room', 'index.js')
  delete require.cache[require.resolve(roomPath)]
  const room = require(roomPath)

  return {
    stores,
    async callAs(id, event) { openid = id; return room.main(event) },
    restore() { Module._load = origLoad }
  }
}

async function startedRoom(mock, mode = 4) {
  const created = await mock.callAs('u0', {
    action: 'create', mode, settings: {}, profile: { nickname: '房主' }
  })
  assert.equal(created.code, 0, created.msg)
  const roomId = created.data.roomId
  for (let i = 1; i < mode; i++) {
    const j = await mock.callAs('u' + i, { action: 'join', roomId, profile: { nickname: 'p' + i } })
    assert.equal(j.code, 0, j.msg)
    const r = await mock.callAs('u' + i, { action: 'ready', roomId, ready: true })
    assert.equal(r.code, 0, r.msg)
  }
  const s = await mock.callAs('u0', { action: 'start', roomId })
  assert.equal(s.code, 0, s.msg)
  return roomId
}

test('对局进行中不能直接 leave，必须走解散投票', async () => {
  const mock = createRoomMock()
  const roomId = await startedRoom(mock)
  const r = await mock.callAs('u1', { action: 'leave', roomId })
  assert.equal(r.code, 1)
  assert.match(r.msg, /解散投票/)
  mock.restore()
})

test('解散投票：任一玩家反对即否决，房间继续', async () => {
  const mock = createRoomMock()
  const roomId = await startedRoom(mock)

  const p = await mock.callAs('u0', { action: 'proposeDissolve', roomId })
  assert.equal(p.code, 0, p.msg)
  assert.equal(p.data.dissolveVote.status, 'open')
  assert.equal(p.data.dissolveVote.yes, 1)
  assert.equal(p.data.dissolveVote.pending, 3)

  await mock.callAs('u1', { action: 'voteDissolve', roomId, agree: true })
  await mock.callAs('u2', { action: 'voteDissolve', roomId, agree: true })
  const no = await mock.callAs('u3', { action: 'voteDissolve', roomId, agree: false })
  assert.equal(no.code, 0)
  assert.equal(no.data.dissolveVote.status, 'rejected')
  assert.equal(no.data.status, 'playing')
  mock.restore()
})

test('解散投票：全员同意后房间结束，牌局被置为中止', async () => {
  const mock = createRoomMock()
  const roomId = await startedRoom(mock)
  // 预置一份进行中的牌局文档
  mock.stores.games.set('g_' + roomId, { _id: 'g_' + roomId, roomId, status: 'playing', phase: 'play' })

  await mock.callAs('u0', { action: 'proposeDissolve', roomId })
  for (let i = 1; i < 4; i++) {
    const r = await mock.callAs('u' + i, { action: 'voteDissolve', roomId, agree: true })
    assert.equal(r.code, 0, r.msg)
    if (i < 3) assert.equal(r.data.status, 'playing')
  }
  const room = mock.stores.rooms.get(roomId)
  assert.equal(room.status, 'ended')
  assert.equal(room.endedReason, 'dissolved')
  assert.equal(room.dissolveVote.status, 'approved')

  const game = mock.stores.games.get('g_' + roomId)
  assert.equal(game.status, 'end')
  assert.equal(game.aborted, true)
  assert.equal(game.result.type, 'aborted')
  mock.restore()
})

test('机器人座位自动同意：仅剩真人与机器人时发起即通过', async () => {
  const mock = createRoomMock()
  const roomId = await startedRoom(mock, 2)
  // 把 u1 替换为机器人
  const room = mock.stores.rooms.get(roomId)
  room.players[1] = { openid: 'bot:1', seat: 1, nickname: 'AI', isBot: true, ready: true }
  mock.stores.rooms.set(roomId, room)
  mock.stores.games.set('g_' + roomId, { _id: 'g_' + roomId, roomId, status: 'playing' })

  const r = await mock.callAs('u0', { action: 'proposeDissolve', roomId })
  assert.equal(r.code, 0, r.msg)
  assert.equal(r.data.status, 'ended')
  assert.equal(r.data.dissolveVote.status, 'approved')
  assert.equal(r.data.dissolveVote.yes, 2)
  mock.restore()
})

test('非房间成员不能投票', async () => {
  const mock = createRoomMock()
  const roomId = await startedRoom(mock)
  await mock.callAs('u0', { action: 'proposeDissolve', roomId })
  const r = await mock.callAs('intruder', { action: 'voteDissolve', roomId, agree: true })
  assert.equal(r.code, 1)
  mock.restore()
})

test('同时加入房间时拒绝过期写入，重试后保留所有成员', async t => {
  const mock = createRoomMock()
  t.after(mock.restore)
  const created = await mock.callAs('u0', { action: 'create', mode: 4 })
  const roomId = created.data.roomId
  const join = id => mock.callAs(id, { action: 'join', roomId })
  const ids = ['u1', 'u2']
  const results = await Promise.all(ids.map(join))
  assert.deepEqual(results.map(r => r.code).sort(), [0, 1])
  const loser = results.findIndex(r => r.code === 1)
  assert.match(results[loser].msg, /刷新/)
  assert.equal((await join(ids[loser])).code, 0)
  assert.deepEqual(mock.stores.rooms.get(roomId).players.map(p => p.openid).sort(), ['u0', 'u1', 'u2'])
})

test('三位好友同时准备只需各点一次，重复准备不续期，房主可直接开局', async t => {
  const mock = createRoomMock()
  t.after(mock.restore)
  const { roomId } = (await mock.callAs('u0', { action: 'create', mode: 4 })).data
  const ids = ['u1', 'u2', 'u3']
  for (const id of ids) await mock.callAs(id, { action: 'join', roomId })
  const ready = id => mock.callAs(id, { action: 'ready', ready: true, roomId })
  const results = await Promise.all(ids.map(ready))
  assert.deepEqual(results.map(r => r.code), [0, 0, 0])
  const before = mock.stores.rooms.get(roomId)
  assert.equal((await ready('u2')).data.version, before.version)
  assert.equal((await mock.callAs('u0', { action: 'start', roomId })).data.status, 'playing')
})

test('解散投票期间房间空闲过期，迟到的投票不能覆盖解散原因', async t => {
  const mock = createRoomMock()
  t.after(mock.restore)
  const roomId = await startedRoom(mock, 2)
  await mock.callAs('u0', { action: 'proposeDissolve', roomId })
  mock.stores.rooms.get(roomId).updatedAt = Date.now() - 601000
  const r = await mock.callAs('u1', { action: 'voteDissolve', roomId, agree: true })
  assert.equal(r.code, 1)
  assert.equal(mock.stores.rooms.get(roomId).endedReason, 'idle')
})

test('好友同时续局进入同一房间，原局不被改写，其他人无法加入', async t => {
  const mock = createRoomMock()
  t.after(mock.restore)
  const roomId = await startedRoom(mock)
  const old = mock.stores.rooms.get(roomId)
  const again = id => mock.callAs(id, { action: 'rematch', roomId })
  assert.equal((await again('u1')).code, 1)
  Object.assign(old, { status: 'ended', endedReason: 'finished' })
  assert.equal((await again('other')).code, 1)
  const results = await Promise.all(['u1','u2','u1'].map(again))
  for (const r of results) assert.equal(r.code,0,r.msg)
  const next = results[0].data.roomId
  assert.notEqual(next,roomId)
  assert.ok(results.every(r=>r.data.roomId===next))
  const fresh=mock.stores.rooms.get(next)
  assert.equal(fresh.players.length,2)
  assert.ok(fresh.players.every(p=>!p.ready))
  assert.deepEqual(fresh.settings,old.settings)
  assert.equal((await mock.callAs('other',{action:'join',roomId:next})).code,1)
  assert.equal(mock.stores.rooms.get(roomId).status,'ended')
  await Promise.all(['u0','u3'].map(again))
  assert.equal(mock.stores.rooms.get(next).players.length,4)
})

test('瓦西子仅四人房可开启，房主提醒限频和移出座位',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  for(const mode of [2,3,4]){
    const {roomId}=(await mock.callAs('u0',{action:'create',mode,settings:{washizu:true}})).data
    assert.equal(!!mock.stores.rooms.get(roomId).settings.washizu,mode===4)
    if(mode!==4) continue
    await mock.callAs('u1',{action:'join',roomId})
    const cmd={action:'nudge',roomId,target:'u1'}
    assert.equal((await mock.callAs('u1',cmd)).code,1)
    assert.equal((await mock.callAs('u0',cmd)).code,0)
    assert.equal((await mock.callAs('u0',cmd)).code,1)
    assert.equal((await mock.callAs('u0',{...cmd,action:'removePlayer'})).data.players.length,1)
  }
})
for(const active of [true,false,undefined]) test('投票超时只允许已离线者弃权，心跳不延长房间寿命 '+active,async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const roomId=await startedRoom(mock,2)
  const room=()=>mock.stores.rooms.get(roomId)
  const {updatedAt,version}=room()
  const r=await mock.callAs('u1',{action:'get',roomId,active,trace:true})
  assert.equal(r.data.players[1].connection,active==null?'unknown':active?'online':'offline')
  assert.ok(r.timing.serverAt)
  assert.equal(room().updatedAt,updatedAt)
  assert.equal(room().version,version)
  await mock.callAs('u0',{action:'proposeDissolve',roomId})
  assert.equal((await mock.callAs('u1',{action:'voteDissolve',roomId,startedAt:1,agree:true})).code,1)
  room().dissolveVote.deadline=Date.now()-1
  await mock.callAs('u0',{action:'get',roomId})
  assert.equal(room().status,active===false?'ended':'playing')
  assert.equal(room().dissolveVote.status,active===false?'approved':'expired')
})

test('房主可以按座位混合三档，换人和开局后旧操作失效',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const {roomId}=(await mock.callAs('owner',{action:'create',mode:4})).data
  const send=(action,params={},id='owner')=>mock.callAs(id,{action,roomId,...params})
  const add=(seat,difficulty)=>send('addBot',{seat,difficulty})
  for (const seat of [-1,0,4,'2']) assert.equal((await add(seat)).code,1)
  assert.equal((await add(1,'extreme')).code,1)
  assert.equal((await send('addBot',{seat:1},'stranger')).code,1)
  const a=await add(3,'hard')
  const target=a.data.players[1].openid
  assert.equal((await add(3)).code,1)
  await add(2,'easy')
  const b=await add(1)
  assert.deepEqual(b.data.players.map(p=>p.difficulty),[undefined,'normal','easy','hard'])
  assert.ok(b.data.players.slice(1).every(p=>p.isBot && p.ready && p.connection==='bot'))
  assert.equal((await send('setBotLevel',{target,difficulty:'easy'},'stranger')).code,1)
  assert.equal((await send('setBotLevel',{target,difficulty:'constructor'})).code,1)
  const c=await send('setBotLevel',{target,difficulty:'easy'})
  assert.deepEqual(c.data.players.map(p=>p.difficulty),[undefined,'normal','easy','easy'])
  await send('removePlayer',{target})
  const next=await add(3,'hard')
  assert.notEqual(next.data.players[3].openid,target)
  assert.equal((await send('setBotLevel',{target,difficulty:'easy'})).code,1)
  assert.equal((await send('start')).code,0)
  const replacement=next.data.players[3].openid
  assert.equal((await send('setBotLevel',{target:replacement,difficulty:'easy'})).code,1)
  assert.equal((await send('removePlayer',{target:replacement})).code,1)
  assert.equal((await send('proposeDissolve')).data.status,'ended')
})

test('混合房保留真人准备要求，只把房主转给真人，最后一位离开时关闭',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const {roomId}=(await mock.callAs('a',{action:'create',mode:3})).data
  const send=(id,action,args={})=>mock.callAs(id,{roomId,action,...args})
  await send('a','addBot',{seat:1})
  await send('b','join',{profile:{isBot:true,difficulty:'hard'}})
  assert.equal((await send('b','addBot',{seat:2})).code,1)
  assert.equal((await send('a','setBotLevel',{target:'b',difficulty:'easy'})).code,1)
  assert.equal((await send('a','start')).code,1)
  await send('a','leave')
  const r=mock.stores.rooms.get(roomId)
  assert.equal(r.ownerOpenid,'b')
  assert.deepEqual(r.players.map(p=>p.seat),[1,2])
  assert.equal((await send('b','addBot',{seat:0})).code,0)
  await send('b','leave')
  assert.ok(!mock.stores.rooms.has(roomId))
})

test('等待室和开局按真人推送最新房间，机器人不生成单独视图',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const {roomId}=(await mock.callAs('host',{action:'create',mode:3,settings:{thinkTime:300}})).data
  const send=(who,action,extra={})=>mock.callAs(who,{action,roomId,...extra})
  await send('host','addBot',{seat:2})
  await send('guest','join')
  await send('guest','ready',{ready:true})
  const view=who=>mock.stores.gameViews.get('r_'+roomId+'_'+who)
  assert.equal(view('host').view.players[1].ready,true)
  assert.equal(view('guest').view.settings.thinkTime,300)
  assert.equal(mock.stores.gameViews.size,2)
  assert.equal((await send('host','start')).code,0)
  for(const who of ['host','guest']){
    const doc=view(who)
    assert.equal(doc.openid,who)
    assert.equal(doc.view.status,'playing')
    assert.equal(doc.view.version,mock.stores.rooms.get(roomId).version)
    assert.ok(!doc.view.roster && !doc.view.seen0)
  }
})

test('昵称跟随当前账号，伪造 openid 不能读写他人昵称',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const who=id=>mock.callAs(id,{action:'whoami',openid:'a'})
  assert.equal((await mock.callAs('a',{action:'setNickname',nickname:'  小明 ',openid:'b'})).code,0)
  assert.equal((await who('a')).data.nickname,'小明')
  assert.equal((await who('b')).data.nickname,'')
  assert.equal((await mock.callAs('a',{action:'setNickname',nickname:' '})).code,1)
  assert.equal((await who('a')).data.nickname,'小明')
})

test('最后一位真人主动退出立即结束，切后台、重入和迟到心跳不会误判',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const roomId=await startedRoom(mock,3)
  const current=()=>mock.stores.rooms.get(roomId)
  current().players[2].isBot=true
  const key='g_'+roomId
  mock.stores.games.set(key,{_id:key,version:9,status:'playing',roomId,phase:'play'})
  const act=(id,action='exitGame',opts={})=>mock.callAs(id,{roomId,action,...opts})
  assert.equal((await act('stranger')).code,1)
  assert.equal((await act('u2')).code,1)
  await act('u1','get',{active:false})
  await act('u0')
  assert.equal(current().status,'playing')
  await act('u0','get',{active:true,rejoin:true})
  await act('u1')
  assert.equal(current().status,'playing')
  await act('u1','get',{active:true})
  const last=await act('u0')
  assert.equal(last.data.endedReason,'noHumans')
  assert.equal(mock.stores.games.get(key).result.type,'aborted')
  assert.equal(mock.stores.games.get(key).version,10)
  await act('u0')
  assert.equal(mock.stores.games.get(key).version,10)
})

test('旧版遗留的全人机对局首次检查就结束',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const roomId=await startedRoom(mock,2)
  mock.stores.rooms.get(roomId).players.forEach(p=>{p.isBot=true})
  const r=await mock.callAs('u0',{action:'get',roomId})
  assert.equal(r.data.endedReason,'noHumans')
})

test('主动退出写入托管标志，切后台不托管，按房号重新进房解除',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const roomId=await startedRoom(mock,3)
  const id='g_'+roomId
  const players=mock.stores.rooms.get(roomId).players
  mock.stores.games.set(id,{_id:id,roomId,status:'playing',version:9,phase:'play',players})
  const seat=()=>mock.stores.games.get(id).players[1]
  await mock.callAs('u1',{action:'get',roomId,active:false})
  assert.ok(!seat().away)
  await mock.callAs('u1',{action:'exitGame',roomId})
  assert.ok(seat().away && seat().hosting)
  await mock.callAs('u1',{action:'get',roomId,rejoin:true})
  assert.ok(!seat().away && !seat().hosting)
})

test('快捷消息限制成员、选项和发送间隔',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const roomId=await startedRoom(mock,3)
  const send=(who,messageId)=>mock.callAs(who,{roomId,action:'message',messageId})
  assert.notEqual((await send('outside',1)).code,0)
  assert.notEqual((await send('u1',8)).code,0)
  assert.equal((await send('u1',1)).data.chat.seat,1)
  assert.notEqual((await send('u1',2)).code,0)
  assert.equal((await send('u2',2)).code,0)
})

test('三麻建房保留自选规则，响应时限跟随出牌，新四人房不启用拔北',async t=>{
  const mock=createRoomMock()
  t.after(mock.restore)
  const create=async mode=>mock.stores.rooms.get((await mock.callAs('host'+mode,{action:'create',mode,
    settings:{thinkTime:40,ronTime:15,callTime:90,abortive:false,tenpaiRepeat:false,chi3:true,nuki:true}})).data.roomId).settings
  const s=await create(3)
  assert.deepEqual([s.thinkTime,s.ronTime,s.callTime],[40,40,40])
  assert.ok(s.chi3 && s.nuki && !s.abortive && !s.tenpaiRepeat)
  assert.equal((await create(4)).nuki,false)
})
