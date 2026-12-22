const test=require('node:test')
const assert=require('node:assert/strict')
const Table=require('../miniprogram/utils/table')
const M=require('../miniprogram/utils/mahjong')

const tiles=types=>types.map((t,id)=>({t,id}))
function setup(mode=4) {
  const me={seat:0,hand:[],melds:[],discards:[],jikaze:0}
  const other={seat:1,hand:tiles([16,16,16]),melds:[],discards:[]}
  const g={mode,players:[me,other],doraIndicators:[],dealer:0,round:{bakaze:0},minHan:5,settings:{}}
  return {g,me,other}
}

test('推测剩余数量不读取其他玩家手牌，不重复计算已鸣牌河',()=>{
  const {g,me,other}=setup()
  me.hand=tiles([10,11,12,13,13,15])
  me.discards=[{t:3,called:true}]
  other.melds=[{tiles:tiles([3,3,3])}]
  other.discards=tiles([15,12])
  g.doraIndicators=[15]
  const counts=Table.remaining(g,me)
  assert.equal(counts[3],1)
  assert.equal(counts[13],2)
  assert.equal(counts[15],1)
  assert.equal(counts[16],4)
})

test('三人等待张数排除二至八万，七对和国士分组不丢牌',()=>{
  const {g,me}=setup(3)
  me.hand=tiles([0,0,0,9,10,11,18,19,20,21,22,23,4])
  assert.deepEqual(Table.analyze(g,me,me.hand).waits,[])
  for(const hand of [tiles([0,0,2,2,4,4,6,6,9,9,11,11,29]),tiles([0,8,9,17,18,26,27,28,29,30,31,32,33])]) {
    const sets=Table.groups(hand,M.waitsOf(M.typesOf(hand),0)[0])
    assert.deepEqual(sets.flat().map(t=>t.id).sort((a,b)=>a-b),hand.map(t=>t.id))
  }
})

test('十七步按整池扣除自己的已见牌，估算使用已有计分函数，不计未知里宝',()=>{
  const {g,me,other}=setup(2)
  const hand=tiles([0,1,2,3,4,5,11,12,13,23,24,25,31])
  me.pool=hand.concat(tiles([31,31]))
  me.discards=tiles([31])
  const info=Table.analyze(g,me,hand)
  assert.equal(info.left,1)
  assert.equal(info.best.enough,false)
  assert.equal(info.best.han,1)
  assert.equal(info.best.points,2000)
  other.discards=tiles([31])
  const exhausted=Table.analyze(g,me,hand)
  assert.equal(exhausted.left,0)
  assert.equal(exhausted.best,undefined)
})

test('结算普通、赤、里宝区分，副露和和牌张都计入',()=>{
  const reveal={hand:[{t:4,red:true}],win:{t:4},melds:[tiles([9,9,9])],dora:[3],ura:[17]}
  assert.deepEqual(Table.bonuses(reveal,4),{normal:2,red:1,ura:3})
})

test('手动排序保留旧顺序，新摸牌始终靠右',()=>{
  const hand=tiles([0,1,2,3])
  assert.deepEqual(Table.ordered(hand,[2,5,0,1],3).map(t=>t.id),[2,0,1,3])
})

test('瓦西子逐家扣除明牌和可见牌，不推算暗牌，听牌明细保留未见零张',()=>{
  const {g,me,other}=setup()
  g.settings.washizu=true
  me.hand=tiles([0,1,2,9,10,11,18,19,20,24,25,26,33,32])
  other.visibleHand=[{t:33},null]
  for(const seat of [2,3])g.players.push({seat,discards:[],melds:[],visibleHand:[null,{t:33}]})
  const waits=()=>Table.analyze(g,me,me.hand.slice(0,13)).rows
  assert.deepEqual(waits(),[{t:33,left:0}])
  other.visibleHand[0]=null
  assert.deepEqual(waits(),[{t:33,left:1}])
})
