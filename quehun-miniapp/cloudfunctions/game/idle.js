// 真人动作决定房间是否空闲。心跳只用于判断连接，不给房间续时。
const IDLE = 600000
const VOTE = 30000
const stale = r => r && r.status !== 'ended' && Date.now() - (r.updatedAt || r.createdAt || Date.now()) >= IDLE
const due = r => r && r.status === 'playing' && r.dissolveVote && r.dissolveVote.status === 'open' &&
  Date.now() >= (r.dissolveVote.deadline || r.dissolveVote.startedAt + VOTE)
function presence(room, p, now=Date.now()) {
  const s = room['seen'+p.seat]
  if (!s || s.id !== p.openid) return 'unknown'
  return !s.away && now-s.at < 25000 ? 'online' : 'offline'
}

async function expire(db, room) {
  if (!stale(room) && !due(room)) return room
  return db.runTransaction(async tx => {
    const ref = tx.collection('rooms').doc(room._id)
    const r = (await ref.get()).data
    if (!stale(r) && !due(r)) return r
    const game = tx.collection('games').doc('g_' + room._id)
    const g = r.status === 'playing' ? (await game.get()).data : null
    const last = g && (g.lastHumanAt || g.updatedAt)
    const now = Date.now()
    const idle = stale(r) && (!last || now-last>=IDLE)
    const change = { version: (r.version || 0) + 1 }
    if (!idle && !due(r)) {
      // 长局同步上次真人动作时间，避免每轮心跳都开启事务。
      if (last && last>r.updatedAt) await ref.update({data:{updatedAt:last}})
      return r
    }
    if (!idle) {
      const vote = r.dissolveVote
      const pending = r.players.filter(p=>vote.votes[p.openid]==null)
      const pass = r.players.every(p=>vote.votes[p.openid]!==false) &&
        r.players.some(p=>vote.votes[p.openid]===true && !p.isBot) &&
        pending.every(p=>presence(r,p,now)==='offline')
      change.dissolveVote = Object.assign({},vote,{status:pass?'approved':'expired',finishedAt:now})
      if (!pass) {
        await ref.update({data:change})
        return Object.assign({},r,change)
      }
    }
    Object.assign(change,{status:'ended',endedReason:idle?'idle':'dissolved',endedAt:now})
    if (g && g.status === 'playing') {
      await game.update({data:{status:'end',phase:'end',aborted:true,updatedAt:now,
        version:(g.version||0)+1,result:{type:'aborted',reason:idle?'连续 10 分钟无人操作':'投票通过，房间已解散'}}})
    }
    await ref.update({data:change})
    return Object.assign({},r,change)
  })
}
module.exports = { IDLE, VOTE, expire, presence }
