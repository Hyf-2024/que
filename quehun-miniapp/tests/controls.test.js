const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../miniprogram/utils/controls')
const Table = require('../miniprogram/utils/table')

test('快捷跳过不放弃荣和，自动摸切保留自摸、暗杠以及十七步选择',()=>{
  const g={mode:4,status:'playing',phase:'call',turn:0}
  const me={seat:0,options:{pon:true,ron:true}}
  assert.equal(C.automatic(g,me,{skip:true}),null)
  assert.deepEqual(C.automatic(g,me,{skip:true,win:true}),{action:'call',type:'ron'})
  delete me.options.ron
  assert.deepEqual(C.automatic(g,me,{skip:true}),{action:'pass'})
  g.phase='play'
  Object.assign(me,{riichi:true,hand:[{id:0}],drawnId:0,ankan:[0]})
  assert.equal(C.automatic(g,me,{cut:true}),null)
  me.ankan=[]
  assert.deepEqual(C.automatic(g,me,{cut:true}),{action:'discard',tileId:0})
  me.tsumo={}
  assert.equal(C.automatic(g,me,{cut:true}),null)
  assert.deepEqual(C.automatic(g,me,{win:true}),{action:'tsumo'})
  g.mode=2
  assert.equal(C.automatic(g,me,{cut:true,win:true}),null)
})
test('安全区与胶囊均不遮挡，小屏触点可反算',()=>{
  const v=C.viewport({windowWidth:610,windowHeight:320,safeArea:{left:25,right:595,bottom:299,top:8}},
    {left:520,height:40,top:10})
  assert.ok(v.width>=568 && v.height>=320)
  assert.equal(Math.round(v.left+v.width*v.scale),595)
  assert.equal(Math.round(v.left+v.barEnd*v.scale),515)
  assert.equal(Math.round(v.top+v.height*v.scale),299)
  assert.equal(Math.round((v.left+420*v.scale-v.left)/v.scale),420)
})
test('十七步草稿仅同局同牌池可用，重复编号作废',()=>{
  const pool=[{id:1},{id:3},{id:2}]
  const draft={key:'round',order:[3],selection:[1,2]}
  assert.ok(C.validDraft(draft,pool,'round'))
  assert.equal(C.validDraft(draft,pool,'next'),false)
  assert.equal(C.validDraft({...draft,order:[1]},pool,'round'),false)
})
test('余牌估算只减去对方公开牌，牌背不作猜测',()=>{
  const me={seat:0,hand:[{t:4}],melds:[],discards:[]}
  const rival={seat:1,visibleHand:[null,{t:4}],melds:[],discards:[],hand:[{t:4},{t:4}]}
  assert.equal(Table.remaining({mode:4,players:[me,rival]},me)[4],2)
})

test('横屏窗口保留胶囊下方宽度，忽略旋转前残留的竖屏边界',()=>{
  for(const [w,h,left,bottom] of [[568,320,0,0],[640,320,32,18],[812,375,46,21],[1024,768,0,20]]){
    const sys={windowWidth:w,windowHeight:h,safeArea:{left,right:w-left,top:0,bottom:h-bottom}}
    const v=C.viewport(sys,{left:w-98,top:6,height:32})
    assert.ok(v.width>=567.99 && v.height>=319.99)
    assert.equal(Math.round(v.width*v.scale),w-2*left)
    assert.equal(Math.round(v.height*v.scale),h-bottom)
    assert.equal(Math.round(v.barEnd*v.scale+v.left),w-103)
    assert.equal(Math.round(v.barBottom*v.scale+v.top),38)
    assert.equal(v.width,C.viewport(sys).width)
  }
  const v=C.viewport({windowWidth:844,windowHeight:390,safeArea:{right:390,bottom:810}},{left:295,top:48,height:32})
  assert.equal(Math.round(v.width*v.scale),844)
  assert.equal(v.barEnd,v.width)
})
