const assert=require('node:assert/strict')
const {createCloudMock}=require('./mock-cloud')
const pick=['swallow','tide','wind','seal','cicada']
const swap=['market','swallow','tide','scout','cicada']
const roster=Array.from({length:4},(_,i)=>({openid:'u'+i,nickname:'人'+i}))
const tiles=(ts,n=0)=>ts.map((t,i)=>({id:n+i,t}))
function room(t,settings={}){
  const db=createCloudMock()
  t.after(db.restore)
  db.seedRoom('r',4,roster,{skill:true,format:'free',thinkTime:30,kuikae:true,...settings})
  const read=()=>db.docs.get('g_r')
  const call=(i,action,data={})=>db.callAs('u'+i,{roomId:'r',action,expectedVersion:read()?.version,...data})
  return {db,E:db.simulation,read,call}
}
async function start(t,load=pick,settings={}){
  const r=room(t,settings)
  const init=await r.call(0,'init')
  assert.equal(init.data.phase,'draft')
  for(let i=0;i<4;i++){
    const result=await r.call(i,'draft',{ids:Array.isArray(load[0])?load[i]:load,expectedVersion:0})
    assert.equal(result.code,0,result.msg)
  }
  const g=r.read()
  return {...r,g,p:g.players[g.turn],q:g.players[(g.turn+1)%4]}
}
module.exports={room,start,pick,swap,roster,tiles}
