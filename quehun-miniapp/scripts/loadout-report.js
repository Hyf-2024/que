// node scripts/loadout-report.js 牌局.json [同经济其他牌局.json ...]
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {names,pool}=require('../cloudfunctions/game/skills')
const modes={classic:'经典',free:'自由',arena:'随机'}
const sum=(a,f)=>a.reduce((s,x)=>s+f(x),0)
const avg=(a,f)=>sum(a,f)/a.length
const pct=(x,y)=>y?(x*100/y).toFixed(2)+'%':'—'
const signed=(x,d=0)=>{
  const value=Number(x.toFixed(d))
  return (value>0?'+':'')+value.toFixed(d)
}
const d=x=>x.on.net-x.net
const rank=x=>x.rank-x.on.rank
const extreme=x=>Number(x.net<=-12000)
// 对一个种子内的所有观测一起求残差。同种子的座位、模式与禁用桌不独立。
function interval(xs,f,digits=0){
  if(!xs.length)return '—'
  const mu=avg(xs,f),sums=new Map()
  for(const row of xs)sums.set(row.seed,(sums.get(row.seed)||0)+f(row)-mu)
  const n=sums.size
  if(n<2)return signed(mu,digits)
  const se=Math.sqrt(sum([...sums.values()],x=>x*x)*n/(n-1))/xs.length
  return signed(mu,digits)+' ['+signed(mu-1.96*se,digits)+', '+signed(mu+1.96*se,digits)+']'
}
function report(paths){
  const sets=paths.map(f=>JSON.parse(fs.readFileSync(f,'utf8')))
  const {economy}=sets[0],data=sets.flatMap(z=>z.data)
  const suite=[...new Set(sets.map(x=>x.suite))].join(' + ')
  assert(sets.every(z=>z.economy===economy))
  const seeds=new Set(data.map(z=>z.seed)).size
  assert(!suite.includes('cycle') || suite==='cycle','轮座复核单列')
  assert.equal(new Set(data.map(z=>[z.seed,z.rotation].join('/'))).size,data.length)
  assert.equal(seeds*(suite==='cycle'?4:1),data.length)
  const seats=[],pairs=[]
  for(const {seed,modes:tables,matches,hands} of data){
    let m=0,h=0
    for(const [format,{seats:xs,comparisons}] of Object.entries(tables)){
      m+=1+comparisons.length
      h+=xs[0].hands+sum(comparisons,x=>x.hands)
      assert.deepEqual(xs.map(x=>x.rank).sort(),[1,2,3,4])
      assert.equal(sum(xs,x=>x.net+(economy==='B'?x.spent:0)),0)
      assert(xs.every(x=>x.ids.length===5 && new Set(x.ids).size===5 && x.hands===xs[0].hands))
      for(const [i,x] of xs.entries()){
        for(const item of Object.values(x.skills))assert(item.chance<=x.hands && item.used<=item.chance && item.success<=item.used)
        seats.push({...x,format,seed,i})
      }
      const seen=new Set()
      for(const x of comparisons){
        assert(xs[x.i].ids.includes(x.id) && !seen.has(x.id+':'+x.i))
        seen.add(x.id+':'+x.i)
        pairs.push({...x,on:xs[x.i],format,seed,carriers:xs.filter(y=>y.ids.includes(x.id)).length,tableOn:xs})
      }
    }
    assert.equal(m,matches)
    assert.equal(h,hands)
  }
  const out=['## '+economy+' · '+suite+' · '+seeds+' 种子，'+sum(data,z=>z.matches)+' 半庄，'+sum(data,z=>z.hands)+' 小局','']
  const table=(head,rows)=>{
    out.push('| '+head.join(' | ')+' |','|'+head.map(()=>'---').join('|')+'|')
    for(const r of rows)out.push('| '+r.join(' | ')+' |')
    out.push('')
  }
  const distribution=a=>{
    const hands=sum(a,x=>x.hands),n=a.length
    const sorted=a.map(x=>x.net).sort((x,y)=>x-y)
    return [n,avg(a,x=>x.net).toFixed(0),avg(a,x=>x.rank).toFixed(3),
      pct(sum(a,x=>x.rank===1),n),pct(sum(a,x=>x.rank===4),n),
      pct(sum(a,x=>x.deal),hands),pct(sum(a,x=>x.win),hands),sum(a,extreme)+' / '+pct(sum(a,extreme),n),
      Math.round(avg(sorted.slice(0,Math.ceil(n*.05)),x=>x))]
  }
  const columns=['座半庄','净点','顺位','头名','末位','放铳','和牌','实际大亏数 / 率','最差5%均值']
  table(['玩法',...columns],Object.entries(modes).map(([f,title])=>[title,...distribution(seats.filter(x=>x.format===f))]))
  const modeDiff=(a,b,f)=>interval(data,z=>100*(avg(z.modes[a].seats,f)-avg(z.modes[b].seats,f)),2)
  table(['同牌序模式差','实际大亏百分点 [95%]','放铳率百分点¹ [95%]'],
    [['free','classic'],['arena','classic'],['arena','free']].map(([a,b])=>[modes[a]+' − '+modes[b],
      modeDiff(a,b,extreme),modeDiff(a,b,x=>x.deal/x.hands)]))
  out.push('¹ 每种子先算各桌每座每小局的放铳率，再比较。分布表按小局加权。','')
  const ids=pool.slice(6)
  const users=id=>seats.filter(x=>x.format!=='classic' && x.ids.includes(id))
  const count=(id,k)=>sum(users(id),x=>x.skills[id][k]||0)
  table(['技能',...columns],ids.map(id=>[names[id],...distribution(users(id))]))
  table(['技能','携带小局','有机会','发动次数','用过 / 机会','命中','命中 / 发动'],ids.map(id=>{
    const chance=count(id,'chance'),times=count(id,'uses'),ok=count(id,'success')
    return [names[id],sum(users(id),x=>x.hands),chance,times,pct(count(id,'used'),chance),ok,pct(ok,times)]
  }))
  const wind=['uses','targetDiscard','eligible','sealed','intercepted','pass','success'].map(k=>count('wind',k))
  const windows=['targetDiscard','eligible','sealed','intercepted','pass','success'].map(k=>count('wind',k+'Events'))
  out.push('借东风的发动、见到目标打牌、出现可吃形、遇封鸣、优先响应、放弃、吃成的技能次数依次为 '+wind.join(' / ')+'。鸣牌会改序，同一发动可涉及多个窗口。','',
    windows[0]?'按实际窗口计，目标打牌、可吃形、封鸣、优先响应、放弃、吃成依次为 '+windows.join(' / ')+'。':'早期记录未按窗口计。','',
    '听潮改变当巡舍牌 '+count('tide','changed')+' 次。暗市自愿提交 '+count('market','submit')+' 次。金蝉主备都可被荣和 '+count('cicada','both')+' 次。','')
  if(windows[0]){
    assert.equal(windows[1],windows.slice(2).reduce((a,b)=>a+b))
    assert.equal(windows[5],wind[6])
  }
  if(!pairs.length)return out.join('\n')
  const marginal=a=>a.length?[a.length,interval(a,d),interval(a,rank,3),
    sum(a,x=>d(x)<=-12000)+' / '+pct(sum(a,x=>d(x)<=-12000),a.length),
    pct(sum(a,x=>d(x)>=12000),a.length),pct(sum(a,x=>d(x)!==0),a.length),
    pct(sum(a,x=>extreme(x.on)),a.length)+' / '+pct(sum(a,extreme),a.length)]:['—','—','—','—','—','—','—']
  const cols=['对数','净差 [95%]','顺位改善 [95%]','大额负差数 / 率','大额正差','净差非零','大亏 开 / 禁']
  const select=id=>pairs.filter(x=>x.id===id && x.format!=='classic')
  table(['同座禁用',...cols],[['经典侦察',...marginal(pairs.filter(x=>x.format==='classic'))],
    ...['scout',...ids].map(k=>[(k==='scout'?'搭配与竞技':'')+names[k],...marginal(select(k))])])
  table(['配对风险变化（开 − 禁）','对数','实际大亏百分点 [95%]','末位百分点 [95%]','每座放铳率百分点 [95%]','对局净差最差 5% 均值'],
    ['scout',...ids].map(id=>{
      const a=select(id)
      const tail=a.map(d).sort((x,y)=>x-y).slice(0,Math.ceil(a.length*.05))
      return [names[id],a.length,interval(a,x=>100*(extreme(x.on)-extreme(x)),2),
        interval(a,x=>100*(Number(x.on.rank===4)-Number(x.rank===4)),2),
        interval(a,x=>100*(x.on.deal/x.on.hands-x.deal/x.hands),2),
        tail.length?Math.round(avg(tail,x=>x)):'—']
    }))
  const market=select('market').filter(x=>x.table)
  if(market.length){
    // 仅对保存了整桌禁用结果的样本统计。人数不足时应与未启用完全一致。
    for(const x of market)if(x.carriers<3)assert.deepEqual(x.tableOn.map(s=>s.net),x.table)
    table(['暗市禁用一席前','对数','其他三家人均净差 [95%]','全桌大亏百分点差 [95%]','影响任何座位'],
      [2,3,4].map(n=>{
        const a=market.filter(x=>n===2?x.carriers<3:x.carriers===n)
        return [n===2?'不足三家':n+' 家',a.length,
          interval(a,x=>sum(x.tableOn.map((s,i)=>i===x.i?0:s.net-x.table[i]),y=>y)/3),
          interval(a,x=>100*(avg(x.tableOn,extreme)-avg(x.table,y=>Number(y<=-12000))),2),
          pct(sum(a,x=>x.table.some((v,i)=>v!==x.tableOn[i].net)),a.length)]
      }))
  }
  table(['分场',...cols],['free','arena'].flatMap(f=>ids.map(id=>[modes[f]+names[id],...marginal(select(id).filter(x=>x.format===f))])))
  table(['搭配分组',...cols],[['tide','swallow'],['market','reforge'],['cicada','scout'],['wind','seal']].flatMap(([id,k])=>
    [true,false].map(yes=>[names[id]+(yes?'携带':'未带')+names[k],...marginal(select(id).filter(x=>x.on.ids.includes(k)===yes))]))
    .concat([2,3,4].map(n=>['暗市'+(n===2?'不足三':n)+'家',...marginal(select('market').filter(x=>n===2?x.carriers<3:x.carriers===n))])))
  return out.join('\n')
}
if(require.main===module)console.log(report(process.argv.slice(2)))
module.exports={interval,report}
