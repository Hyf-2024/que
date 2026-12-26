// 内存版 wx-server-sdk：让 cloudfunctions/game 可以在 Node 单测里直接跑。
// 每个测试用例调用 createCloudMock() 得到独立数据库与 callAs()。
const Module = require('module')
const path = require('path')

function createCloudMock() {
  const docs = new Map()
  const { AsyncLocalStorage } = require('node:async_hooks')
  const identity = new AsyncLocalStorage()

  let transactions = Promise.resolve()
  const collection = name => ({
    where(query) {
      const match = () => [...docs.values()].filter(d =>
        Object.keys(query || {}).every(k => Array.isArray(query[k]) ? d._id && !d.roomId && query[k].includes(d[k]) : d[k] === query[k]))
      return {
        limit() { return this },
        orderBy() { return this },
        count: async () => ({total:match().length}),
        get: async () => ({ data: structuredClone(match()) }),
        update: async ({data}) => {
          const rows = match()
          rows.forEach(r => docs.set(r._id, Object.assign({}, r, structuredClone(data))))
          return {stats:{updated:rows.length}}
        }
      }
    },
    doc(id) {
      return {
        get: async () => (docs.has(id) ? { data: structuredClone(docs.get(id)) } : { data: null }),
        set: async ({ data }) => { docs.set(id, Object.assign({ _id: id }, data)) },
        update: async ({ data }) => {
          const cur = docs.get(id)
          if (cur) docs.set(id, Object.assign({}, cur, data))
        },
        remove: async () => { docs.delete(id) }
      }
    },
    add: async ({ data }) => {
      if (data._id && docs.has(data._id)) {
        const err = new Error('duplicate key')
        err.errCode = -502002
        throw err
      }
      const _id = data._id || ('auto_' + Math.random().toString(36).slice(2))
      docs.set(_id, Object.assign({ _id }, data))
      return { _id }
    }
  })

  const sdk = {
    init() {},
    DYNAMIC_CURRENT_ENV: 'test-env',
    database: () => ({
      runTransaction: fn => {
        const result = transactions.then(() => fn({ collection }))
        transactions = result.catch(() => {})
        return result
      },
      collection,
      command: { in: values => values, set: value => value },
      createCollection: async () => ({})
    }),
    getWXContext: () => ({ OPENID: identity.getStore() })
  }

  // 拦截 require('wx-server-sdk')，测试结束后 restore()
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return sdk
    return origLoad.call(this, request, parent, isMain)
  }

  const gamePath = path.join(__dirname, '..', '..', 'cloudfunctions', 'game', 'index.js')
  // 清缓存，保证每个 mock 都是全新的云函数模块状态
  delete require.cache[require.resolve(gamePath)]
  const game = require(gamePath)
  const roomPath=path.join(__dirname,'..','..','cloudfunctions','room','index.js')
  delete require.cache[require.resolve(roomPath)]
  const room=require(roomPath)

  async function callAs(openid, event) {
    return identity.run(openid, () => game.main(event))
  }

  return {
    docs, simulation:game.simulation,
    seedRoom(roomId, mode, players, settings = {}) {
      docs.set(roomId, { _id: roomId, updatedAt: Date.now(), mode, players, settings, status: 'playing' })
    },
    callRoomAs:(openid,event)=>identity.run(openid,()=>room.main(event)),
    callAs,
    restore() { Module._load = origLoad }
  }
}

// 十七步组牌辅助：用向听数下降搜索一组听牌，返回 tile id 数组。
// 与云函数 autoBuild 同思路，仅用于测试构造合法 build 请求。
function findTenpaiIds(M, pool) {
  const sh = hand => M.shantenOf(hand.map(x => x.t), 0)
  for (let restart = 0; restart < 8; restart++) {
    const p = pool.slice().sort(() => Math.random() - 0.5)
    let hand = p.slice(0, 13)
    let rest = p.slice(13)
    let cur = sh(hand)
    for (let iter = 0; iter < 3000 && cur > 0; iter++) {
      let improved = false
      for (let a = 0; a < hand.length && !improved; a++) {
        for (let b = 0; b < rest.length; b++) {
          const h2 = hand.slice()
          h2[a] = rest[b]
          const s2 = sh(h2)
          if (s2 < cur || (s2 === cur && Math.random() < 0.1)) {
            const tmp = hand[a]
            hand = h2
            rest[b] = tmp
            cur = s2
            improved = true
            break
          }
        }
      }
      if (!improved) {
        const p2 = pool.slice().sort(() => Math.random() - 0.5)
        hand = p2.slice(0, 13)
        rest = p2.slice(13)
        cur = sh(hand)
      }
    }
    if (M.isTenpai(hand, [])) return hand.map(t => t.id)
  }
  // 兜底：七对子胚子
  const byType = new Map()
  pool.forEach(t => {
    if (!byType.has(t.t)) byType.set(t.t, [])
    byType.get(t.t).push(t)
  })
  const pairs = []
  for (const list of byType.values()) {
    if (list.length >= 2 && pairs.length < 6) pairs.push(list[0], list[1])
  }
  if (pairs.length === 12) {
    const extra = pool.find(t => !pairs.includes(t))
    const hand = pairs.concat(extra ? [extra] : [])
    if (hand.length === 13 && M.isTenpai(hand, [])) return hand.map(t => t.id)
  }
  throw new Error('测试数据中未找到听牌组合')
}

module.exports = { createCloudMock, findTenpaiIds }
