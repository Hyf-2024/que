const test=require('node:test')
const assert=require('node:assert/strict')
const {createCloudMock}=require('./helpers/mock-cloud')
const S=require('../cloudfunctions/game/skills')
const O=require('../cloudfunctions/game/opening')
const {tips,toggle}=require('../miniprogram/utils/loadout')
const {room,start,pick,swap,roster,tiles}=require('./helpers/skill-room')
test('十二选五穷举 792 组，解围占位，客户端替换和云端池校验一致',()=>{
  assert.deepEqual(Object.keys(tips),S.pool)
  const p={poolIds:S.pool}
  let count=0
  for(let mask=0;mask<4096;mask++){
    const ids=S.pool.filter((_,i)=>mask&(1<<i))
    assert.equal(O.valid(p,ids),ids.length===5)
    if(ids.length!==5)continue
    count++
    const other=S.pool.find(k=>!ids.includes(k))
    assert.deepEqual(toggle(ids,other),ids)
    assert(O.valid(p,toggle(toggle(ids,ids[0]),other)))
    assert(!O.valid(p,ids.slice(0,4).concat(ids[0])))
    assert(!O.valid(p,ids.slice(0,4).concat('constructor')))
  }
  assert.equal(count,792)
})
test('随机竞技发选独立、无重复，刷新不重抽，拒绝池外、重复、覆盖及代他家提交',async t=>{
  const {read,call,db}=room(t,{format:'arena',rescue:true})
  const a=(await call(0,'init')).data
  assert.equal(a.choice.items.length,8)
  assert(!a.settings.rescue && a.players.every(p=>!p.poolIds && !p.loadout && p.handCount===0))
  assert.deepEqual((await call(0,'init')).data.choice,a.choice)
  const ids=a.choice.recommended
  const outside=S.pool.find(id=>!a.choice.items.some(it=>it.id===id))
  for(const invalid of [ids.slice(1),ids.concat(outside),ids.slice(1).concat(outside),ids.slice(1).concat(ids[1])])
    assert.equal((await call(0,'draft',{ids:invalid})).code,1)
  assert.equal((await db.callAs('visitor',{action:'draft',roomId:'r',ids,expectedVersion:0})).code,1)
  const two=await Promise.all([0,0].map(i=>call(i,'draft',{ids,seat:2,expectedVersion:0})))
  assert.equal(two.filter(r=>r.code===0).length,1)
  assert(!read().players[2].loadout)
  const another=(await call(1,'get')).data
  assert.deepEqual(another.choice.selected,[])
  assert(!another.players[0].recommended && !another.players[0].hand)
  assert.equal((await call(1,'delegate',{enabled:true})).code,0)
  assert(read().players[1].loadout)
  read().players[2].away=true
  await call(0,'get')
  assert(read().players[2].loadout)
  read().autoDeadline=1
  await call(0,'get')
  assert(read().players.every(p=>O.valid(p,p.loadout)))
  assert.deepEqual(read().players[0].loadout,ids)
  const g=read(),p=g.players[g.turn]
  if(g.phase==='market'){g.autoDeadline=1;await call(0,'get')}
  assert.equal(read().phase,'play')
  assert.equal((await call(p.seat,'draft',{ids})).code,1)
  assert.equal((await call(p.seat,'skill',{id:S.pool.find(id=>!p.loadout.includes(id))})).code,1)
})
test('固定独立伪随机流抽 12000 份候选，每项入池率接近 8/12，两座候选交集均值接近 64/12',()=>{
  let state=101,count=0
  const draft=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296)
  const freq=Object.fromEntries(S.pool.map(id=>[id,0]))
  for(let i=0;i<3000;i++){
    const g={settings:{format:'arena'},players:[{},{},{},{}],skillRandom:{draft}}
    O.draft(g)
    for(const p of g.players){
      assert.equal(new Set(p.poolIds).size,8)
      assert(O.valid(p,p.recommended))
      for(const id of p.poolIds)freq[id]++
    }
    count+=g.players[0].poolIds.filter(id=>g.players[1].poolIds.includes(id)).length
  }
  for(const n of Object.values(freq))assert(Math.abs(n-8000)<220)
  assert(Math.abs(count/3000-64/12)<.09)
})
for(const n of [0,1,2,3,4])test('暗市 '+n+' 家参与，庄家最后摸第十四张，无自返、无来源、单环守恒',async t=>{
  const {read,call,g}=await start(t,swap,{economy:n===4?'B':'A'})
  assert.equal(g.phase,'market')
  assert.equal(g.wall.length,70)
  const first=g.wall[0].id
  const choices=g.players.map(p=>p.hand[0].id)
  const base=g.version
  assert(g.players.every(p=>p.hand.length===13 && p.drawnId==null))
  assert.equal((await call(0,'market',{tileId:first})).code,1)
  for(let i=0;i<4;i++){
    const request={tileId:i<n?choices[i]:null,expectedVersion:base}
    const r=await call(i,'market',request)
    assert.equal(r.code,0,r.msg)
    assert.equal((await call(i,'market',request)).code,1)
    if(i<3){
      const v=(await call(3,'init')).data
      assert.equal(v.phase,'market')
      assert(v.players.every(q=>q.handCount===13 && !q.magic.incoming && !q.magic.spent))
      assert.equal(v.log.length,0)
      assert(!JSON.stringify(v).includes('offer'))
    }
  }
  const after=read()
  assert.equal(after.phase,'play')
  assert.equal(after.players[g.dealer].drawnId,first)
  const all=after.players.flatMap(p=>p.hand).concat(after.wall,after.deadWall)
  assert.equal(all.length,136)
  assert.equal(new Set(all.map(t=>t.id)).size,136)
  const map=[]
  for(const p of after.players){
    const yes=n>=3 && p.seat<n
    const pos=choices.findIndex(id=>p.hand.some(t=>t.id===id))
    if(!yes)assert.equal(pos,p.seat)
    else{assert(pos>=0 && pos<n && pos!==p.seat);map.push(pos)}
    assert.equal(p.magic.spent,yes?(n===4?100:800):0)
    assert.equal(p.score,n===4?39900:25000)
    assert(!p.magic.acted && !('offer' in p.magic))
    const v=(await call(p.seat,'init')).data
    assert(v.players.every(q=>q.seat===p.seat || !q.magic.incoming))
    assert.equal(v.skills.items.length,5)
    assert(!v.choice)
  }
  if(n>=3){
    const reached=new Set()
    for(let i=0;!reached.has(i);i=map[i])reached.add(i)
    assert.equal(reached.size,n)
  }
  assert.equal(after.record[0].hands.flat().length,52)
  assert(!JSON.stringify(after.record).includes('offer'))
})
test('暗市托管离线和超时不代付，少于三人携带直接略过',async t=>{
  const r=await start(t,swap)
  assert.equal((await r.call(0,'market',{tileId:r.g.players[0].hand[0].id})).code,0)
  await r.call(1,'delegate',{enabled:true})
  r.read().players[2].away=true
  await r.call(0,'get')
  r.read().autoDeadline=1
  await r.call(0,'get')
  assert.equal(r.read().phase,'play')
  assert(r.read().players.every(p=>!p.magic.spent))
  const {g}=await start(t,[pick,swap,pick,swap])
  assert.equal(g.phase,'play')
  assert.equal(g.players[1].magic.marketResult,'携带不足三家')
})

for(const format of ['classic','free','arena'])test(format+' 从真实建房、补齐人机到终局和新半庄',async t=>{
  const db=createCloudMock()
  t.after(db.restore)
  const room=async e=>{
    const r=await db.callRoomAs('p',e)
    assert.equal(r.code,0,r.msg)
    return r.data
  }
  const {roomId}=await room({action:'create',mode:4,settings:{skill:true,format,thinkTime:60,loadout:pick,poolIds:swap}})
  for(let seat=1;seat<4;seat++)await room({roomId,action:'addBot',seat})
  const initial=await room({action:'start',roomId})
  assert(!initial.settings.loadout && !initial.settings.poolIds)
  async function enter(id){
    const read=()=>db.docs.get('g_'+id)
    const act=async(action,data={})=>{
      const r=await db.callAs('p',{roomId:id,action,expectedVersion:read()?.version,...data})
      assert.equal(r.code,0,r.msg)
      return r.data
    }
    let v=await act('init')
    if(format!=='classic'){
      assert.equal(v.phase,'draft')
      assert.equal(v.choice.selected.length,0)
      assert.equal(v.choice.items.length,format==='arena'?8:12)
      v=await act('draft',{ids:v.choice.items.filter(x=>x.id!=='market').slice(-5).map(x=>x.id)})
    }
    assert.equal(v.phase,'play')
    assert.equal(v.skills.items.length,5)
    assert(read().players.every(p=>!p.cicadaUsed && !p.lockUsed))
    return {g:read(),act}
  }
  const {g,act}=await enter(roomId)
  // 固定南四局自摸，验证真实结算、供托和续房路径。
  g.round.kyoku=7;g.dealer=1;g.turn=0
  g.players[0].hand=tiles([0,1,2,3,4,5,11,12,13,23,24,25,31,31])
  g.players[0].drawnId=13
  g.players[0].cicadaUsed=true
  assert.equal((await act('tsumo')).phase,'end')
  const result=await act('next')
  assert.equal(result.status,'end')
  assert.equal(result.result.final.length,4)
  const again=await room({action:'rematch',roomId})
  await room({action:'start',roomId:again.roomId})
  assert.notEqual(again.roomId,roomId)
  await enter(again.roomId)
})
test('单人练习限定本机首局，三家人机参与暗市，借东风可吃，燕返和金蝉可实操',async t=>{
  const {prepare}=require('../preview/practice')
  for(const kind of ['market','wind','swallow','cicada']){
    const db=createCloudMock()
    t.after(db.restore)
    const E=db.simulation
    db.seedRoom('r',4,roster.map((r,i)=>({...r,isBot:!!i})),{skill:true,format:'free',thinkTime:60})
    await db.callAs('u0',{action:'init',roomId:'r'})
    const g=db.docs.get('g_r')
    assert(!prepare(E,g,'u1',kind))
    const v=prepare(E,g,'u0',kind)
    const p=g.players[0]
    assert(v)
    if(kind==='market'){
      assert(g.players.slice(1).every(x=>x.magic.offer!=null))
      const done=await db.callAs('u0',{action:'market',tileId:p.hand[0].id,roomId:'r',expectedVersion:0})
      assert.equal(done.data.phase,'play')
      assert(done.data.players[0].magic.incoming)
    }
    if(kind==='wind'){
      assert(E.useSkill(g,p,{id:'wind',target:1}))
      E.applyDiscard(g,0,p.drawnId,false)
      for(let i=0;i<12 && !g.callWindow?.eligible[0]?.chi;i++){
        if(g.callWindow)g.callWindow.showUntil=0
        g.autoDeadline=1;E.maybeAutoAct(g)
      }
      assert.deepEqual(g.callWindow.eligible[0].chi,[[13,14,15]])
    }
    if(kind==='swallow'){
      assert.equal(v.phase,'before')
      assert(E.useSkill(g,p,{id:'swallow',river:0}))
    }
    if(kind==='cicada'){
      const ids=[2,9].map(t=>p.hand.find(x=>x.t===t).id)
      assert(E.useSkill(g,p,{id:'cicada',ids}))
      assert.equal(p.discards[0].t,9)
    }
  }
})
