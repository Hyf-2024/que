// 只通过本机预览 HTTP 接口操作四个独立座位，不接触服务端内存。
const test=require('node:test')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const path=require('node:path')

test('本机四人桌隔离会话、选技、交换和听潮，重连和重复提交不改选择',async t=>{
  const server=spawn(process.execPath,['preview/server.js'],{
    cwd:path.resolve(__dirname,'..'),env:{...process.env,PORT:'0'},
    stdio:['ignore','pipe','inherit'],windowsHide:true
  })
  t.after(async()=>{
    if(server.exitCode===null && server.signalCode===null){
      const closed=once(server,'exit')
      server.kill()
      await closed
    }
  })
  const [startup]=await once(server.stdout,'data',{signal:AbortSignal.timeout(10000)})
  const origin=startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
  const seats=[0,1,2,3],sessions=Array.from({length:5},()=>randomUUID())
  let roomId
  async function request(i,name,action,data={}){
    const response=await fetch(origin+'/play',{
      method:'POST',headers:{origin,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),
      body:JSON.stringify({name,session:sessions[i],data:{action,roomId,...data}})
    })
    assert.equal(response.status,200)
    const raw=await response.text()
    assert(!sessions.some(s=>raw.includes(s)),'公开视图不能包含任何本机会话值')
    const {result}=JSON.parse(raw)
    if(name==='game' && result.code===0){
      const v=result.data
      assert.equal(v.meSeat,i)
      for(const q of v.players){
        assert(!q.poolIds && !q.loadout && !q.recommended)
        if(q.seat!==i)assert(!q.hand && !q.magic?.incoming && !q.magic?.tide && !q.magic?.offer)
      }
    }
    return result
  }
  async function ok(i,name,action,data){
    const r=await request(i,name,action,data)
    assert.equal(r.code,0,action+' '+(r.msg||''))
    return r.data
  }
  const room=(i,action,data)=>ok(i,'room',action,data)
  const game=(i,action,data)=>ok(i,'game',action,data)
  const all=(action='get')=>Promise.all(seats.map(i=>game(i,action)))
  const reject=async(i,action,data)=>assert.equal((await request(i,'game',action,data)).code,1)
  async function onceOnly(i,action,data){
    const replies=await Promise.all([0,1].map(()=>request(i,'game',action,data)))
    assert.deepEqual(replies.map(r=>r.code).sort(),[0,1])
  }
  const ids=['market','tide','wind','seal','cicada']
  const profile=i=>({nickname:'座位'+i})
  const created=await room(0,'create',{mode:4,settings:{skill:true,format:'free',thinkTime:60},profile:profile(0)})
  roomId=created.roomId
  for(const i of [1,2,3])await room(i,'join',{profile:profile(i)})
  const players=(await room(0,'get')).players
  assert.equal(new Set(players.map(p=>p.openid)).size,4)
  for(const i of seats)assert.equal((await room(i,'whoami')).openid,players[i].openid)
  for(const i of [1,2,3])await room(i,'ready',{ready:true})
  await room(0,'start')
  await reject(4,'init')
  const draft=await all('init')
  assert(draft.every(v=>v.phase==='draft' && v.choice.items.length===12 && v.choice.waiting))
  const selection={ids,expectedVersion:draft[0].version}
  await reject(4,'draft',selection)
  await onceOnly(0,'draft',{...selection,seat:2})
  assert((await game(2,'get')).choice.waiting)
  await room(0,'exitGame')
  await room(0,'get',{rejoin:true})
  assert.deepEqual((await game(0,'init')).choice.selected,ids)
  await reject(0,'draft',selection)
  for(const i of [1,2,3])await game(i,'draft',selection)
  const market=await all()
  assert(market.every(v=>v.phase==='market' && v.players.every(p=>p.handCount===13)))
  const offers=market.map((v,i)=>({expectedVersion:v.version,tileId:v.players[i].hand[0].id}))
  await reject(0,'market',offers[1])
  await onceOnly(0,'market',offers[0])
  const peer=await game(1,'init')
  assert(peer.choice.waiting && peer.log.length===0 && !peer.players[0].magic.spent)
  assert.equal((await game(0,'init')).choice.waiting,false)
  for(const i of [1,2,3])await game(i,'market',offers[i])
  await reject(0,'market',offers[0])
  const views=await all('init')
  assert(views.every(v=>v.phase==='play' && v.skills.items.length===5))
  const deck=views.flatMap((v,i)=>v.players[i].hand.map(t=>t.id))
  assert.equal(deck.length,53)
  assert.equal(new Set(deck).size,53)
  for(const [i,v] of views.entries()){
    const p=v.players[i]
    assert.equal(p.magic.spent,800)
    assert(p.magic.incoming && !p.hand.some(t=>t.id===offers[i].tileId))
    assert(offers.every(o=>deck.includes(o.tileId)))
  }
  const dealer=views[0].turn
  const forecast={expectedVersion:views[0].version,id:'tide'}
  await reject((dealer+1)%4,'skill',{...forecast,seat:dealer})
  await onceOnly(dealer,'skill',forecast)
  const reconnect=await all('init')
  for(const [i,v] of reconnect.entries()){
    assert.equal(!!v.skills.tide,i===dealer)
    assert.equal(v.players[dealer].magic.spent,2100)
    assert(!v.log.some(e=>e.skill==='tide' && 'tile' in e))
  }
})
