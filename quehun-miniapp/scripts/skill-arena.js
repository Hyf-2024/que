// node scripts/skill-arena.js 起点 种子数 previous|strategy|tuned 输出.json [并发数] [normal|easy] [standard|cash|focus|focusCash|counter|scoutA|scoutB|scoutInfo|scoutCross] [对照代码目录]
const fs=require('node:fs')
const assert=require('node:assert/strict')
// 对照版本使用同一个测量脚本，避免把旧版策略和试验开关带进线上判定。
const root=require('node:path').resolve(process.argv[9]||__dirname+'/..')
const {createCloudMock}=require(root+'/tests/helpers/mock-cloud')
const {defaultsFor}=require(root+'/miniprogram/utils/settings')
const Bot=require(root+'/cloudfunctions/game/bot')
const M=require(root+'/cloudfunctions/game/mahjong')
const {simulation:E,restore}=createCloudMock()
restore()
const ids=['scout','reforge','rollback','pact','lock','rescue']
const [start,count,profile,file,concurrency,difficulty='normal',suite='standard']=process.argv.slice(2)
const n=Number(count)
// 交叉检验只替换一个座位的策略。规则、洗牌与另外三家的决策均使用指定的基线。
const cross=suite==='scoutCross'
if(cross)assert(process.argv[9] && root!==require('node:path').resolve(__dirname,'..') && profile==='tuned')
const challenger=cross?require('../cloudfunctions/game/bot').strategy:null
let replaced=-1
const scout=suite==='scoutA'||suite==='scoutB'||suite==='scoutInfo'
assert(['original','previous','strategy','tuned'].includes(profile) && ['easy','normal'].includes(difficulty) &&
  (scout || cross || ['standard','cash','focus','focusCash','counter'].includes(suite)) && n>0 && Number.isInteger(+start))
function random(seed){
  let n=seed>>>0
  return ()=>{
    n=(n+0x6D2B79F5)>>>0
    let z=Math.imul(n^n>>>15,n|1)
    z^=z+Math.imul(z^z>>>7,z|61)
    return ((z^z>>>14)>>>0)/4294967296
  }
}
function verify(g,prior){
  const tiles=[...g.wall,...g.deadWall,...g.buried]
  for(const p of g.players){
    tiles.push(...p.hand,...p.discards.filter(t=>!t.called),...p.melds.flatMap(m=>m.tiles))
    assert.equal(p.hand.length+3*p.melds.length,g.phase==='play' && p.seat===g.turn || g.result?.type==='tsumo' && g.result.winnerSeat===p.seat?14:13)
  }
  if(g.result?.type==='ron' && g.record.at(-1).kind==='robbed'){
    const missing=prior.filter(t=>!tiles.some(x=>x.id===t.id))
    assert.equal(missing.length,1)
    assert.equal(missing[0].t,g.result.tile)
    tiles.push(...missing)
  }
  assert.equal(tiles.length,136)
  for(const t of tiles)assert.equal(t.t,Math.floor(t.id/4))
  assert.equal(new Set(tiles.map(t=>t.id)).size,136)
  assert.equal(g.rinshanUsed,g.kanCount+g.players.reduce((a,p)=>a+p.magic.swaps,0))
  assert.equal(g.doraIndicators.length,1+g.kanCount)
  assert.equal(g.players.reduce((a,p)=>a+p.score+(g.settings.economy==='B'?p.magic.spent:0),0)
    +1000*g.round.riichiSticks,g.total)
}
function add(map,key,obj){
  const row=map[key] ||= {}
  for(const [k,v] of Object.entries(obj))row[k]=(row[k]||0)+v
}
// 只观察实际走到 AI 选技的窗口。优先和牌或杠、未被轮到、付不起均不计机会。
let track
const strategy=Bot.strategy
Bot.strategy=function(p,table){
  const bot=(cross && p.seat===replaced ? challenger : strategy)(p,table)
  if(!track)return bot
  const decide=bot.skill
  bot.skill=()=>{
    const move=decide()
    const {out,seen}=track
    for(const item of table.skills.items)if(!item.reason){
      const first=!seen[p.seat].has(item.id)
      seen[p.seat].add(item.id)
      add(out.opportunity,item.id,{windows:1,hands:+first})
    }
    if(move){
      assert(seen[p.seat].has(move.id))
      add(out.timing,move.id,{first:+(p.magic.draws===1),second:+(p.magic.draws===2),uses:1})
      if(move.id==='scout'){
        const q=table.opponents.find(o=>o.seat===move.target)
        add(out.timing,'scout',{riichi:+q.riichi,open:+(q.open>=2),early:+(table.wallCount>36)})
      }
      if(move.id==='rescue')add(out.timing,'rescue',{atThree:+(p.magic.lock===3)})
      if(move.id==='reforge'){
        const sh=M.shantenOf(M.typesOf(p.hand),p.melds.length)
        add(out.timing,'sh'+sh,{uses:1,tiles:move.ids.length})
      }
    }
    return move
  }
  return bot
}
const rescueOn=variant=>['rescue','unassisted','counterlock'].includes(variant)
function play(seed,economy,variant,seat,checks){
  const initialPoints=economy==='A'?25000:40000
  const g={version:0,status:'playing',mode:4,minHan:0,dealer:seed%4,firstDealer:seed%4,log:[],
    settings:{...defaultsFor(4),skill:true,uniformTurns:false,economy,rescue:rescueOn(variant),
      initialPoints,returnPoints:initialPoints+5000,rounds:'south',original:profile==='original',previous:['previous','strategy'].includes(profile),legacyBot:profile==='previous'},
    round:{kyoku:0,bakaze:0,honba:0,riichiSticks:0},
    players:[0,1,2,3].map(i=>({...E.newPlayer({isBot:true,openid:String(i)},i,initialPoints),
      difficulty,omit:variant==='off'?'all':seat===i?(variant==='unassisted'?'rescue':variant==='counterlock'?'lock':variant):''}))}
  const out={match:{matches:1,hands:0},seats:{},skill:{},focus:{},totals:{},byRank:{},bySeat:{}}
  const users=Array.from({length:4},()=>new Set())
  const observe=['full','rescue'].includes(variant)
  if(observe)Object.assign(out,{opportunity:{},timing:{},tail:{}})
  let hand=0, cost=0
  const old=Math.random
  try{
    do{
      assert(hand<80)
      Math.random=random(Math.imul(seed,65537)+hand)
      if(!hand)E.dealRound(g)
      else if(!E.nextRound(g))break
      const prior=g.players.flatMap(p=>p.hand).concat(g.wall,g.deadWall)
      const hash=g.players.flatMap(p=>p.hand.slice(0,13)).concat(g.players[g.dealer].hand[13],g.wall,g.deadWall).map(x=>x.id).join(',')
      if(checks[hand])assert.equal(hash,checks[hand])
      else checks[hand]=hash
      const before=g.players.map(p=>p.score)
      const ranks=g.players.slice().sort((a,b)=>b.score-a.score ||
        (a.seat-g.firstDealer+4)%4-(b.seat-g.firstDealer+4)%4).map(p=>p.seat)
      if(observe)track={out,seen:users.map(()=>new Set())}
      g.total=4*initialPoints-cost
      for(let k=0;g.phase!=='end';k++){
        assert(k<360,'循环 '+seed)
        assert(E.maybeAutoAct(g),'停滞 '+seed+' '+g.phase)
        if(g.autoDeadline)g.autoDeadline=1
        if(n<=2 || g.phase==='end')verify(g,prior)
      }
      hand++
      const r=g.result, draw=Number(r.type==='ryuukyoku')
      add(out,'match',{hands:1,draws:draw,kans:g.kanCount,contracts:g.players.reduce((a,p)=>a+p.magic.swaps,0),
        bonus:Number(!!r.yaku?.some(y=>y.name==='岭上契约')),buried:g.buried.length})
      for(const p of g.players){
        const i=p.seat,m=p.magic
        if(economy==='B')cost+=m.spent
        const row={hands:1,win:+(i===r.winnerSeat),dealIn:+(i===r.fromSeat),net:p.score-before[i],
          draw,spent:m.spent,restricted:m.restricted,used:Object.values(m.uses).reduce((a,b)=>a+b,0)}
        if(observe){
          add(out.tail,'all',{loss8000:+(row.net<=-8000),bottom:+(before[i]<=Math.max(...before)-12000),repeat:+(m.victim>1)})
          if(m.victim)add(out.tail,'victim',{loss8000:+(row.net<=-8000),bottom:+(before[i]<=Math.max(...before)-12000),
            saved:m.saved||0,instant:m.released||0,three:+(m.restricted>=3),zero:+(!m.restricted)})
        }
        add(out.seats,i,row)
        add(out,'totals',row)
        if(i===seat)add(out,'focus',row)
        for(const id of ids)if(m.uses[id])add(out.skill,id,{...row,uses:m.uses[id]})
        for(const id of ['victim','lock','rescue']){
          if(id==='victim'?m.victim:m.uses[id]){
            const stats={...row,uses:id==='victim'?m.victim:m.uses[id]}
            add(out.byRank,id+(ranks.indexOf(i)+1),stats)
            add(out.bySeat,id+i,stats)
          }
        }
        if(m.victim)add(out.skill,'victim',{...row,uses:m.victim})
        for(const id of Object.keys(m.uses)){
          users[i].add(id)
          add(out.seats[i],'uses',{[id]:m.uses[id]})
        }
        if(m.victim)users[i].add('victim')
      }
    }while(true)
  }finally{Math.random=old;track=null}
  for(const {seat:i,rank,pool} of g.result.final){
    const row={matches:1,rank,first:+(rank===1),net:pool}
    for(const id of users[i])add(out.skill,id,{matches:1,rank,first:+(rank===1)})
    add(out.seats,i,row)
    add(out,'totals',row)
    if(i===seat)add(out,'focus',row)
  }
  assert.equal(out.totals.net+cost,0)
  if(scout || cross)for(const p of g.players)assert.equal(out.seats[p.seat].net,p.score-initialPoints)
  return out
}
const metrics=x=>({net:x.net,rank:x.rank,dealIn:x.dealIn,hands:x.hands,win:x.win})
const hashes=checks=>checks.map(row=>require('node:crypto').createHash('sha256').update(row).digest('hex'))
function sample(seed){
  const checks=[], results={}
  if(cross){
    const baseline=play(seed,'A','full',-1,checks)
    const pairs=[]
    let hands=baseline.match.hands
    try{
      for(replaced=0;replaced<4;replaced++){
        const trial=play(seed,'A','full',-1,checks)
        pairs.push([metrics(trial.seats[replaced]),metrics(baseline.seats[replaced])])
        hands+=trial.match.hands
      }
    }finally{replaced=-1}
    return {pairs,hands,orders:hashes(checks)}
  }
  const focus=suite.startsWith('focus')
  const economies=scout?[suite==='scoutB'?'B':'A']:suite==='focus'||suite==='counter'?['A']:suite==='standard'?['A','B']:['B']
  for(const economy of economies){
    const detailed=economy==='A'||suite==='cash'||focus
    const tables=scout?['full']:detailed?['off','full','rescue']:['off','full']
    for(const variant of tables)results[economy+variant]=play(seed,economy,variant,-1,checks)
    // 专项沿用原配对裁定，仅跳过与本次估计无关的对照桌。
    const omissions=scout?[suite==='scoutInfo'?'blind':'scout']:
      suite==='counter'?['lock','counterlock']:focus?['scout','blind','unassisted']:['all']
    if(!scout && detailed && !focus && suite!=='counter'){
      omissions.push(...ids.slice(0,5),'unassisted')
      if(profile!=='previous')omissions.push('blind')
    }
    for(const variant of omissions){
      const key=economy+'-'+variant
      results[key]=[]
      for(let seat=0;seat<4;seat++){
        const r=play(seed,economy,variant,seat,checks)
        const base=results[economy+(rescueOn(variant)?'rescue':'full')].seats[seat]
        const f=r.focus
        const net=base.net-f.net
        r.paired={net,rank:f.rank-base.rank,first:base.first-f.first,last:+(base.rank===4)-Number(f.rank===4),
          restricted:base.restricted-f.restricted,dealIn:base.dealIn-f.dealIn,win:base.win-f.win,
          loss12000:+(net<=-12000),gain12000:+(net>=12000)}
        r.perSeat={[seat]:r.paired}
        results[key].push(r)
      }
    }
  }
  return {results,orders:hashes(checks)}
}
function combine(to,from){
  for(const [k,v] of Object.entries(from)){
    if(typeof v==='object')combine(to[k]||={},v)
    else to[k]=(to[k]||0)+v
  }
}
function summarize(samples){
  const report={start:+start,n,profile,difficulty,suite,hands:0,matches:0,runs:{}}
  const deltas={}
  report.orders=samples.map(x=>x.orders)
  if(cross){
    report.matches=5*n
    report.hands=samples.reduce((acc,r)=>acc+r.hands,0)
    report.pairs=samples.map(r=>r.pairs)
    fs.writeFileSync(file,JSON.stringify(report)+'\n')
    console.log(file,report.matches,'matches',report.hands,'hands')
    return
  }
  report.samples={}
  for(const {results:sample} of samples)for(const [key,group] of Object.entries(sample)){
    const run=report.runs[key]||={}
    for(const r of [].concat(group)){
      combine(run,r)
      report.hands+=r.match.hands
      report.matches++
    }
    if(Array.isArray(group)){
      const avg=group.reduce((a,x)=>a+x.paired.net/4,0)
      ;(deltas[key]||=[]).push(avg)
      ;(report.samples[key]||=[]).push(group.map(x=>x.paired.net))
    }
  }
  for(const [key,values] of Object.entries(deltas)){
    const mean=report.runs[key].paired.net/(4*n)
    report.runs[key].paired.seedSE=Math.sqrt(values.reduce((s,x)=>s+(x-mean)**2,0)/(n*Math.max(1,n-1)))
  }
  if(scout){
    // 每个种子四对，保留实际净点和同座对照，避免将大额配对负差误读成终局净亏。
    const eco=suite==='scoutB'?'B':'A', key=eco+(suite==='scoutInfo'?'-blind':'-scout')
    report.pairs=samples.map(({results:r})=>r[key].map(({focus},i)=>[
      metrics(r[eco+'full'].seats[i]),metrics(focus)
    ]))
  }
  fs.writeFileSync(file,JSON.stringify(report,null,scout?0:2)+'\n')
  console.log(file,report.matches,'matches',report.hands,'hands')
}
if(process.send){
  process.on('message',seed=>process.send({seed,result:sample(seed)}))
}else{
  const samples=[],workers=Math.min(n,Number(concurrency)||6)
  let next=0,done=0
  for(let i=0;i<workers;i++){
    const child=require('node:child_process').fork(__filename,process.argv.slice(2))
    const dispatch=()=>next<n?child.send(+start+next++):child.disconnect()
    child.on('message',({seed,result})=>{
      samples[seed-start]=result
      dispatch()
      if(++done===n)summarize(samples)
    })
    child.on('exit',code=>{if(code)process.exitCode=1})
    dispatch()
  }
}
