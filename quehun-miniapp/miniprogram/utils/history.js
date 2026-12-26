// 本机只留收到的最近 48 个小局，牌谱分开存，避免整本重写。
const key='que_hands_v10_'
function snapshot(g){
  const r=g.result
  return {id:g.roomId+'_'+g.recordNo,room:g.roomId,seq:g.recordNo,mode:g.mode,
    skill:!!g.settings.skill,washizu:g.settings.washizu,round:g.round,me:g.meSeat,at:Date.now(),
    players:g.players.map(p=>({seat:p.seat,nick:p.nickname,bot:p.isBot,score:p.score})),
    winner:r.winnerSeat,from:r.fromSeat,type:r.type,final:r.final||null}
}
function archive(storage,user,g){
  if(!user || !g.replay?.length || !g.result || g.result.type==='aborted')return
  const prefix=key+user
  const index=storage.getStorageSync(prefix)||[]
  const item=snapshot(g),old=index.find(v=>v.id===item.id)
  if(old && (old.final || !item.final))return
  const next=[item,...index.filter(v=>v.id!==item.id)]
  storage.setStorageSync(prefix+'_'+item.id,{events:g.replay,result:g.result})
  storage.setStorageSync(prefix,next.slice(0,48))
  for(const v of next.slice(48))storage.removeStorageSync(prefix+'_'+v.id)
}
function list(storage,user){
  try{
    const rows=storage.getStorageSync(key+user)
    return Array.isArray(rows)?rows:[]
  }catch(_){return []}
}
function load(storage,user,id){
  try{return storage.getStorageSync(key+user+'_'+id)}catch(_){return null}
}
function stats(rows){
  const table=new Map()
  for(const row of rows){
    for(const p of row.players){
      if(p.bot)continue
      const mine=p.seat===row.me
      const id=mine?'me':'friend:'+p.nick
      if(!table.has(id))table.set(id,{name:mine?'我':p.nick,mine,hands:0,won:0,lost:0,matches:0,first:0,rank:0})
      const v=table.get(id)
      v.hands++
      if(row.winner===p.seat)v.won++
      if(row.from===p.seat && row.type==='ron')v.lost++
      const rank=row.final?.find(r=>r.seat===p.seat)?.rank
      if(rank){v.matches++;v.rank+=rank;if(rank===1)v.first++}
    }
  }
  return [...table.values()].sort((a,b)=>Number(b.mine)-Number(a.mine)||b.hands-a.hands)
}
module.exports={archive,list,load,stats,snapshot}
