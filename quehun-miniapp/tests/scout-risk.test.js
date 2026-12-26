const test=require('node:test')
const assert=require('node:assert/strict')
const Bot=require('../cloudfunctions/game/bot')
const {risk}=require('../miniprogram/utils/coach')
const {paired,loss,diff,validate}=require('../scripts/scout-report')

// 从旧版代表性负差中取当时本座可见的输入。省略未知牌与牌山。
function decision({ts,seat=2,jikaze,indicator,rivers,riichi=[],seen,wallCount,red=[]}){
  const hand=ts.map((t,id)=>({t,id,red:red.includes(t)}))
  const p={hand,discards:rivers[seat].map(t=>({t})),score:25000,magic:{},melds:[],seat}
  const marks=seen.map(([target,t],slot)=>({target,t,slot}))
  const opponents=rivers.map((river,i)=>({seat:i,score:25000,riichi:riichi.includes(i),open:0,river})).filter(o=>o.seat!==seat)
  const table={mode:4,bakaze:0,jikaze,indicators:[indicator],fantaan:true,minHan:0,wallCount,opponents,
    visible:ts.concat(marks.map(m=>m.t),rivers.flat(),indicator),skills:{marks}}
  const move=Bot.strategy(p,table).discard()
  return hand[move.tileId].t
}

test('1340040 第三局：核对进张后舍白有 15 张、舍九索有 7 张，单张白不重复计罚',()=>{
  const ts=[3,31,26,1,25,19,2,0,18,11,12,4,13,2]
  const rivers=[[0,2,5,2,4,9,5],[29,12,29,4,26,25,3],[14,23,29,11,4,9,28],[29,19,31,18,26,28,30]]
  const choose=seen=>decision({ts,jikaze:0,indicator:21,wallCount:39,rivers,seen})
  const publicTiles=ts.concat(rivers.flat(),21)
  // 用独立列出的有效牌和四枚上限回算余量。换成未影响进张的北，舍白的优势也仍足够。
  const left=(draws,known)=>draws.reduce((n,t)=>n+4-publicTiles.concat(known).filter(x=>x===t).length,0)
  assert.equal(left([18,19,20,24,25,26],[31,22]),15)
  assert.equal(left([20,25,31],[31,22]),7)
  assert.equal(left([20,25,31],[30,22]),8)
  assert.equal(choose([]),26)
  assert.equal(choose([[3,31],[3,22]]),31)
  assert.equal(choose([[3,30],[3,22]]),31)
})

test('910062 第二局：见立直家八索不把七索改为未过筋更多的四索',()=>{
  assert.equal(decision({ts:[12,10,4,9,8,22,8,23,13,11,10,9,21,24],red:[4,13],jikaze:3,indicator:4,wallCount:44,
    rivers:[[1,16,26,12,1,28],[9,26,12,2,0,4],[16,18,0,27,0],[29,3,28,25,30,30]],
    seen:[[3,12],[3,10],[0,25],[0,14]],riichi:[0]}),24)
})

test('910119 首局：两家立直时一家的同牌和近张不叠加到足以改变舍牌',()=>{
  assert.equal(decision({ts:[9,24,24,27,33,9,8,10,33,27,6,6,16,10],seat:3,jikaze:0,indicator:17,wallCount:20,
    rivers:[[29,30,31,15,23,18,0,31,14,30,20],[28,11,30,1,5,13,33,27,33,0,22],
      [29,12,13,20,4,11,31,30,7,9,4],[20,14,28,1,19,3,32,11,0,12,7]],
    seen:[[1,17],[1,16]],riichi:[1,2]}),16)
})

test('风险提示保留公开判断，优先立直家，不跨家拼搭，现物与失效标记不提示',()=>{
  const me={seat:0,melds:[],discards:[]}
  const open={seat:1,melds:[{},{}],discards:[]}
  const active={seat:2,melds:[],discards:[],riichi:true}
  const g={meSeat:0,players:[me,open,active],skills:{marks:[{target:1,t:1},{target:2,t:2}]}}
  assert.equal(risk(g,me,3).mark,'较危险')
  assert.equal(risk(g,me,3).near.target,2)
  assert.equal(risk(g,me,3).hint,'近张仅供参考')
  g.skills.marks.push({target:2,t:1})
  assert.equal(risk(g,me,3).hint,'两张可搭')
  assert.equal(risk(g,open,3).near,undefined)
  active.discards.push({t:3})
  assert.equal(risk(g,me,3).near.target,1)
  open.discards.push({t:3})
  assert.equal(risk(g,me,3).near,undefined)
  g.skills.marks=[]
  assert(!risk(g,me,3).hint)
})

test('侦察优先补没有现物的立直家，有现物时不做第二次追查',()=>{
  const p={hand:[{id:0,t:5}],seat:0,discards:[],score:25000,magic:{draws:5,uses:{scout:1}},melds:[]}
  const opponents=[{seat:1,dealer:true,riichi:true,open:0,river:[5]},{seat:2,riichi:true,open:0,river:[]}]
  const skills={marks:[],targets:opponents.map(q=>({seat:q.seat,slots:[0,1]})),
    items:[{id:'scout',cost:700}],funds:3000}
  const choose=()=>Bot.strategy(p,{mode:4,bakaze:0,jikaze:0,indicators:[],visible:[5],
    wallCount:24,opponents,skills}).skill()
  assert.equal(choose().target,2)
  opponents[1].river.push(5)
  assert.equal(choose(),undefined)
})

test('专项统计按同座全开减禁用，阈值含等号，标准误按种子而非座位',()=>{
  const row=x=>[{net:x},{net:0}]
  assert.equal(loss(diff([{net:8000},{net:20000}])),1)
  assert.equal(loss(diff([{net:-13000},{net:-14000}])),0)
  assert.equal(loss(-11999),0)
  const old=[Array(4).fill(row(-12000)),Array(4).fill(row(0))]
  const now=old.map(()=>Array(4).fill(row(0)))
  const [base,,delta]=paired(old,now,p=>100*loss(diff(p)))
  assert.deepEqual(base,{avg:50,se:50})
  assert.deepEqual(delta,{avg:-50,se:50})
})

test('专项统计拒绝牌序不一致、分母或配对方向错误',()=>{
  const seat=(rank,net=0)=>({rank,net,hands:8,dealIn:0})
  const z={n:1,start:20,suite:'scoutA',matches:5,orders:[['same']],
    pairs:[Array.from({length:4},(_,i)=>[seat(i+1),seat(i+1,i?0:12000)])],
    samples:{'A-scout':[[-12000,0,0,0]]},runs:{'A-scout':{paired:{net:-12000,loss12000:1}}}}
  assert.equal(validate(z,z),1)
  assert.throws(()=>validate(z,{...z,orders:[['different']]}))
  assert.throws(()=>validate(z,{...z,n:2}))
  assert.throws(()=>validate(z,{...z,samples:{'A-scout':[[12000,0,0,0]]}}))
})
