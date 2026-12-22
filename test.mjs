import assert from 'node:assert/strict'
import {local} from './db-local.mjs'
import app from './dist/server/index.js'
const {readFileSync:readSource}=await import('node:fs')
const {runInNewContext}=await import('node:vm')
const audio={exports:{}},heard=[]
class AudioContext {
  createBuffer(_,n){return {getChannelData:()=>new Float32Array(n)}}
  createBufferSource(){return {connect(){},start(){heard.push(this.buffer)}}}
}
runInNewContext(readSource('client/utils/feedback.js','utf8'),{
  module:audio,AudioContext,matchMedia:()=>({matches:true}),wx:{getStorageSync(){},setStorageSync(){}}
})
const feedback=audio.exports
assert.equal(feedback.prefs.motion,false)
feedback.unlock()
for(const name of ['draw','drop','chi','pon','kan','riichi','ron','tsumo'])feedback.cue(name)
assert.equal(new Set(heard).size,8)
feedback.toggle('sound')
feedback.cue('draw')
assert.equal(heard.length,8)
console.log('Sound controls and reduced motion PASS')
const DB=local()
const call=async(i,path,action,args={},bad=false)=>{
 const r=await app.fetch(new Request('https://game.test/api/'+path,{method:'POST',headers:{'x-seat':String(i).padStart(64,'0'),'content-type':'application/json'},body:JSON.stringify({action,...args})}),{DB})
 const result=await r.json()
 assert.equal(result.code,bad?1:0,action+' '+result.msg)
 return result.data
}
const room=(i,action,args,bad)=>call(i,'room',action,args,bad)
const game=(i,action,args,bad)=>call(i,'game',action,args,bad)
let buildTest=true
for(const [n,washizu,thinkTime] of [[2,false,20],[2,false,10],[3,false,30],[4,false,40],[4,true,60]]){
 const initial=Date.now()

 const {roomId,roomNo}=await room(1,'create',{mode:n,settings:{washizu,thinkTime},profile:{nickname:'A'}})
 const ref={roomId}
 assert.equal((await room(2,'get',{roomNo})).roomId,roomId)
 const seats=Array.from({length:n},(_,i)=>i+1)
 await Promise.all(seats.slice(1).map(i=>room(i,'join',{roomId,profile:{nickname:'P'+i}})))
 await Promise.all(seats.slice(1).map(i=>room(i,'ready',{roomId,ready:true})))
 await room(2,'start',ref,true)
 await room(1,'start',ref)
 const views=await Promise.all(seats.map(i=>game(i,'init',ref)))
 await game(8,'get',ref,true)
 for(const v of views){
   assert.equal(v.players.length,n)
   for(const p of v.players)if(p.seat!==v.meSeat){
     assert.equal(p.hand,undefined)
     assert.equal(p.pool,undefined)
     assert.equal(!!p.visibleHand,washizu)
     if(washizu)for(const t of p.visibleHand)assert.ok(!t||t.id===undefined)
   }
 }
 if(n===2 && buildTest){
   buildTest=false
   const {default:vm}=await import('node:vm')
   const {readFileSync}=await import('node:fs')
   const mod={exports:{}}
   vm.runInNewContext(readFileSync('server/game/mahjong.js','utf8'),{module:mod})
   const actions=views.map(v=>({roomId,tiles:mod.exports.pickTenpai(v.players[v.meSeat].pool).map(x=>x.id),
     windowEnd:v.buildDeadline,expectedVersion:v.version}))
   await Promise.all(actions.map((a,i)=>game(i+1,'build',a)))
   await game(2,'build',actions[1],true)
   assert.equal((await game(1,'get',ref)).phase,'play')
 }else if(n===2){
   const row=DB.sql.prepare('SELECT payload FROM tables_live WHERE id=?').get(roomId)
   const x=JSON.parse(row.payload)
   x.game.buildDeadline=Date.now()-100
   DB.sql.prepare('UPDATE tables_live SET payload=? WHERE id=?').run(JSON.stringify(x),roomId)
   assert.equal((await game(1,'get',ref)).phase,'play')
   const stage=JSON.parse(DB.sql.prepare('SELECT payload FROM tables_live WHERE id=?').get(roomId).payload)
   const end=structuredClone(stage)
   Object.assign(end.game,{phase:'end',result:{type:'ryuukyoku'}})
   end.game.round.kyoku=1
   const write=payload=>DB.sql.prepare('UPDATE tables_live SET payload=? WHERE id=?').run(JSON.stringify(payload),roomId)
   write(end)
   const next=await game(1,'next',{roomId,expectedVersion:end.game.version})
   assert.equal(next.round.kyoku,2)
   assert.equal(next.round.bakaze,0)
   write(stage)
 }
 const first=await game(1,'get',ref)
 assert.equal(first.settings.thinkTime,thinkTime)
 assert.ok(first.autoDeadline>=initial+thinkTime*1000 && first.autoDeadline<=Date.now()+thinkTime*1000)
 const actor=1+views.findIndex(x=>x.meSeat===first.turn)
 let v=await game(actor,'get',ref)
 let me=v.players[v.meSeat]
 if(washizu){
   const ids=me.hand.map(x=>x.id).reverse()
   v=await game(actor,'reorder',{roomId,expectedVersion:v.version,ids})
   assert.deepEqual(v.players[v.meSeat].hand.map(x=>x.id),ids)
 }
 const tile=(n===2?me.queue:me.hand)[0]
 const move={roomId,expectedVersion:v.version,tileId:tile.id}
 await game(actor,'discard',move)
 await game(actor,'discard',move,true)
 const observer=actor===1?2:1
 const synced=await game(observer,'get',ref)
 assert.equal(synced.discardCount,1)
 assert.equal(synced.players[v.meSeat].discards[0].t,tile.t)
 const vote=(await room(1,'proposeDissolve',ref)).dissolveVote
 for(const i of seats.slice(1))await room(i,'voteDissolve',{roomId,startedAt:vote.startedAt,agree:true})
 assert.equal((await room(1,'get',ref)).status,'ended')
 console.log(n,washizu?'washizu':'classic',thinkTime,'s PASS')
}

for(const value of [3,5,10,20,30,40,60,0,999]){
 const {roomId}=await room(1,'create',{mode:3,settings:{thinkTime:value}})
 const view=await room(1,'get',{roomId})
 assert.equal(view.settings.thinkTime,value===0||value===999?5:value)
}
{
 const {roomId}=await room(1,'create',{mode:3})
 const ref={roomId}
 await room(2,'addBot',{roomId,seat:2},true)
 await room(1,'addBot',{roomId,seat:3},true)
 await room(1,'addBot',{roomId,seat:1})
 const mixed=await room(2,'join',{...ref,profile:{isBot:true}})
 assert.deepEqual(mixed.players.map(p=>!!p.isBot),[false,true,false])
 await room(1,'leave',ref)
 const after=await room(2,'get',ref)
 assert.equal(after.ownerOpenid,mixed.players[2].openid)
 await room(2,'removePlayer',{...ref,target:after.players[0].openid})
 await room(2,'addBot',{roomId,seat:0})
 await room(2,'leave',ref)
 await room(1,'get',ref,true)
}
{
 const {roomId}=await room(1,'create',{mode:2})
 const results=await Promise.allSettled([room(1,'addBot',{roomId,seat:1}),room(2,'join',{roomId})])
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
 assert.deepEqual((await room(1,'get',{roomId})).players.map(p=>p.seat),[0,1])
}
console.log('Seat permissions, last seat, cleanup and time choices PASS')

{
 const {roomId}=await room(1,'create',{mode:4})
 const ref={roomId}
 await room(2,'join',ref)
 await room(1,'addBot',{roomId,seat:2,difficulty:'extreme'},true)
 await room(1,'addBot',{roomId,seat:2,difficulty:'hard'})
 const r=await room(1,'addBot',{roomId,seat:3})
 const target=r.players[2].openid
 assert.equal(r.players[3].difficulty,'normal')
 await room(2,'setBotLevel',{roomId,target,difficulty:'easy'},true)
 await room(1,'setBotLevel',{roomId,target:r.players[1].openid,difficulty:'hard'},true)
 for(const difficulty of ['extreme','__proto__',null,42])await room(1,'setBotLevel',{roomId,target,difficulty},true)
 await room(1,'setBotLevel',{roomId,target,difficulty:'easy'})
 const seen=await room(2,'get',ref)
 assert.deepEqual(seen.players.slice(2).map(p=>p.difficulty),['easy','normal'])
 assert.ok(seen.players[2].ready && seen.players[2].openid===target)
 await room(1,'removePlayer',{roomId,target})
 await room(1,'addBot',{roomId,seat:2,difficulty:'hard'})
 await room(1,'setBotLevel',{roomId,target,difficulty:'easy'},true)
 await room(2,'ready',{roomId,ready:true})
 await room(1,'start',ref)
 await room(1,'setBotLevel',{roomId,target:r.players[3].openid,difficulty:'hard'},true)
 const view=await game(2,'init',ref)
 assert.deepEqual(view.players.slice(2).map(p=>p.difficulty),['hard','normal'])
 assert.ok(!view.players[0].difficulty && !view.players[1].difficulty)
 console.log('Individual difficulty, permissions, stale seats and game lock PASS')
}

const {rules}=await import('./server/game/rules.test.mjs')
await rules(room,game,DB,app)
const {botCases}=await import('./server/game/bot.test.mjs')
await botCases(room,game,DB.sql)

// 模拟轮询时钟，跑完整小局，确保人机不会卡在组牌、鸣牌或出牌阶段。
const clock=Date.now
let now=clock()
Date.now=()=>now
try {
 {
   const {roomId}=await room(1,'create',{mode:3,settings:{thinkTime:60}})
   const ref={roomId}
   for(const i of [2,3]){await room(i,'join',ref);await room(i,'ready',{...ref,ready:true})}
   await room(1,'start',ref)
   const first=await game(1,'init',ref)
   now+=59999
   const waiting=await game(1,'get',ref)
   assert.equal(waiting.discardCount,0)
   assert.equal(waiting.autoDeadline,first.autoDeadline)
   now++
   const auto=await game(1,'get',ref)
   assert.ok(auto.discardCount===1||auto.phase==='end')
   console.log('60 s timeout boundary PASS')
 }
 for(const [mode,washizu] of [[2,false],[3,false],[4,false],[4,true]]){
   now=clock()
   const {roomId}=await room(1,'create',{mode,settings:{washizu,thinkTime:60}})
   const ref={roomId}
   const levels=mode===2?['hard']:['easy','hard','normal'].slice(0,mode-1)
   for(let seat=mode-1;seat>0;seat--)await room(1,'addBot',{roomId,seat,difficulty:levels[seat-1]})
   await room(1,'addBot',{roomId,seat:1},true)
   const ready=await room(1,'get',ref)
   assert.ok(ready.players.slice(1).every(p=>p.isBot&&p.ready))
   assert.deepEqual(ready.players.map(p=>p.seat),Array.from({length:mode},(_,i)=>i))
   await room(1,'start',ref)
   await room(1,'addBot',{roomId,seat:1},true)
   let v=await game(1,'init',ref)
   assert.deepEqual(v.players.slice(1).map(p=>p.difficulty),levels)
   if(mode===2){
     assert.ok(v.players[1].buildDone && !v.players[1].pool)
     const {default:vm}=await import('node:vm')
     const {readFileSync}=await import('node:fs')
     const mod={exports:{}}
     vm.runInNewContext(readFileSync('server/game/mahjong.js','utf8'),{module:mod})
     const tiles=mod.exports.pickTenpai(v.players[0].pool).map(x=>x.id)
     v=await game(1,'build',{...ref,tiles,expectedVersion:v.version})
   }
   for(let i=0;i<180 && v.phase!=='end';i++){
     const me=v.players[0], move={roomId,expectedVersion:v.version}
     if(v.phase==='call'){
       assert.ok(me.options)
       assert.equal(v.autoDeadline,now+60000)
       v=await game(1,'pass',move)
     }else if(v.turn===0){
       assert.equal(v.autoDeadline,now+60000)
       const tileId=(mode===2?me.queue:me.hand).at(-1).id
       v=await game(1,'discard',{...move,tileId})
     }else{
       assert.ok(v.players[v.turn].isBot)
       assert.equal(v.autoDeadline,now+500)
       now+=500
       const before=v.discardCount, indicators=v.doraIndicators.length
       v=await game(1,'get',ref)
       assert.ok(v.phase==='end'||v.discardCount===before+1||v.doraIndicators.length===indicators+1)
     }
   }
   assert.equal(v.phase,'end')
   assert.equal((await room(1,'proposeDissolve',ref)).status,'ended')
   console.log(mode,washizu?'washizu':'classic','bots PASS',v.discardCount)
 }
}finally{Date.now=clock}
