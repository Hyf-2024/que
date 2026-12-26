const test=require('node:test')
const assert=require('node:assert/strict')
const Bot=require('../cloudfunctions/game/bot')
const Coach=require('../miniprogram/utils/coach')
const {crossReport}=require('../scripts/scout-report')

const tiles=types=>types.map((t,id)=>({t,id}))
test('1820336 首局，双立直的一向听不再打七万，退到庄家现物六万',()=>{
  // 固定旧版第八摸的本座输入。白被碰走，仅在明刻里计一次。
  const hand=tiles([14,27,0,15,15,5,6,27,1,16,3])
  const river=[8,28,26,23,21,20,1,11]
  const p={seat:3,hand,discards:tiles(river),melds:[{type:'pon',tiles:tiles([31,31,31])}],score:25000,magic:{}}
  const opponents=[
    {seat:0,dealer:true,score:24000,riichi:true,open:0,river:[25,30,7,30,12,33,5,30,4]},
    {seat:1,score:24000,riichi:true,open:0,river:[7,9,2,8,31,33,32,22,24]},
    {seat:2,score:25000,open:0,river:[5,6,4,18,33,7,31,24]}
  ]
  const marks=[{target:1,t:17},{target:1,t:26}]
  function choose(omit){
    const visible=hand.map(x=>x.t).concat(omit?[]:[17,26],opponents[0].river,
      opponents[1].river.filter(t=>t!==31),opponents[2].river,river,[31,31,31,8])
    const move=Bot.strategy(p,{mode:4,bakaze:0,jikaze:3,indicators:[8],fantaan:true,minHan:0,
      opponents,skills:{marks:omit==='scout'?[]:marks},omit,visible,wallCount:32}).discard()
    return hand[move.tileId].t
  }
  assert.equal(choose(),5)
  assert.equal(choose('scout'),6)
  assert.equal(choose('blind'),6)
})

const simple=[1,2,3,10,11,12,19,20,21,4,4,14,15,29]
function ready({types=simple,lead=4000,late=false,marks=[{target:1,t:13},{target:1,t:16}],omit}={}){
  const hand=tiles(types)
  const me={seat:0,score:25000+lead,hand,discards:[],melds:[],magic:{draws:5,uses:{}}}
  const opponents=[1,2,3].map(seat=>({seat,score:25000,river:[],open:0,dealer:seat===1}))
  const skills={items:[{id:'scout',cost:700}],funds:6500,marks,
    targets:opponents.map(q=>({seat:q.seat,slots:[0,1]}))}
  const table={mode:4,bakaze:1,jikaze:1,indicators:[26],fantaan:true,minHan:0,wallCount:28,late,
    opponents,omit,skills,visible:types.concat(omit?[]:marks.map(x=>x.t),26)}
  return {me,opponents,bot:()=>Bot.strategy(me,table)}
}

test('查明待牌后领先可默听，末局落后仍可追分，无役不能把宝牌当役',()=>{
  const a=ready().bot().discard()
  assert.equal(a.tileId,13)
  assert.equal(a.riichi,false)
  assert.equal(ready({lead:-4000,late:true}).bot().discard().riichi,true)
  assert.equal(ready({marks:[]}).bot().discard().riichi,true)
  assert.equal(ready({omit:'blind'}).bot().discard().riichi,true)
  // 东单骑，含幺九，四组顺子无其他役。
  const noYaku=[0,1,2,11,12,13,21,22,23,5,6,7,27,29]
  assert.equal(ready({types:noYaku,marks:[{target:1,t:27}]}).bot().discard().riichi,true)
})

test('领先听牌可先核实余量，缺少现物时优先查立直庄家',()=>{
  const {opponents,bot}=ready({marks:[]})
  assert.equal(bot().skill()?.id,'scout')
  assert.equal(ready({marks:[],lead:-4000,late:true}).bot().skill(),undefined)
  for(const q of opponents)q.riichi=true
  opponents[1].score+=20000
  assert.equal(bot().skill().target,1)
  opponents[0].river=[1]
  assert.equal(bot().skill().target,2)
})

test('现物按种类取交集，排除食替，失效、他家视角及立直预览不显示默听建议',()=>{
  const {me,opponents}=ready()
  const g={players:[me,...opponents],skills:{marks:[{target:1,t:13}]},meSeat:0}
  const info={waits:[13,16],left:4,rows:[{state:'有役',left:4},{state:'绝张',left:0}]}
  const note=(t=29,declaring=false)=>Coach.scoutNote(g,me,t,info,declaring)
  assert.match(note(),/可默听/)
  assert.equal(note(29,true),'')
  info.rows[0].state='无役'
  assert.equal(note(),'')
  opponents[0].riichi=opponents[1].riichi=true
  opponents[0].discards=tiles([4,1,2])
  opponents[1].discards=tiles([4,1,3])
  me.forbidden=[1]
  assert.equal(note(),'共通现物 1 种')
  assert.equal(note(4),'对立直家均为现物')
  assert.equal(Coach.scoutNote(g,opponents[0],29,info,false),'')
  g.skills.marks=[]
  assert.equal(note(),'')
})

test('交叉检验仅比较轮换的新策略座位，校验旧版全开结果与共同牌序',()=>{
  const seat=(rank,net)=>({rank,net,hands:8,dealIn:1})
  const old=[1,2,3,4].map((r,i)=>[seat(r,[11000,2000,0,-13000][i])])
  const a={start:1,n:2,suite:'scoutA',orders:[['a'],['b']],pairs:[old,old]}
  const b={...a,suite:'scoutCross',matches:10,pairs:a.pairs.map((row,i)=>row.map(([x])=>[
    {...x,net:x.net+2000*i},x]))}
  const r=crossReport(b,a)
  assert.equal(r.oldLoss,2)
  assert.equal(r.newLoss,1)
  assert.equal(r.net.avg,1000)
  assert.equal(r.net.se,1000)
  assert.throws(()=>crossReport({...b,orders:[['a'],['c']]},a))
  assert.throws(()=>crossReport({...b,pairs:b.pairs.map(row=>row.slice().reverse())},a))
})
