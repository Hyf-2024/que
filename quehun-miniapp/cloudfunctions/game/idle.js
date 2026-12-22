// 只统计真人提交的有效操作。兼容尚未记录 lastHumanAt 的旧牌局。
const IDLE = 600000
const stale = r => r && r.status !== 'ended' && Date.now() - (r.updatedAt || r.createdAt || Date.now()) >= IDLE

async function expire(db, room) {
  if (!stale(room)) return room
  return db.runTransaction(async tx => {
    const ref = tx.collection('rooms').doc(room._id)
    const r = (await ref.get()).data
    if (!stale(r)) return r
    const game = tx.collection('games').doc('g_' + room._id)
    const g = r.status === 'playing' ? (await game.get()).data : null
    const last = g && (g.lastHumanAt || g.updatedAt)
    if (last && Date.now() - last < IDLE) return r
    const now = Date.now()
    const change = { status: 'ended', endedReason: 'idle', endedAt: now, version: (r.version || 0) + 1 }
    if (g && g.status === 'playing') {
      await game.update({ data: { status: 'end', phase: 'end', aborted: true, updatedAt: now,
        version: (g.version || 0) + 1, result: { type: 'aborted', reason: '连续 10 分钟无人操作' } } })
    }
    await ref.update({ data: change })
    return Object.assign({}, r, change)
  })
}
module.exports = { IDLE, expire }
