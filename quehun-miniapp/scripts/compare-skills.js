// node scripts/compare-skills.js <结果目录> [组名 ...]
// 读取 skill-arena 生成的同组 <组名>-old.json 和 <组名>-new.json，逐种子复核。
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const [dir,...groups]=process.argv.slice(2)
assert(dir && groups.length)
const labels={all:'全池',scout:'侦察',blind:'侦察信息',reforge:'重铸',rollback:'回溯',pact:'岭上契约',lock:'强锁',counterlock:'强锁（开解围）',unassisted:'解围'}
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const avg=xs=>sum(xs)/xs.length
const signed=(v,d=0)=>Number(v.toFixed(d))===0?'0':(v>0?'+':'')+v.toFixed(d)
const rate=(n,m)=>m?(100*n/m).toFixed(1)+'%':'—'
const line=[]
const write=(...x)=>line.push(...x)
const table=(cols,rows)=>write('| '+cols.join(' | ')+' |','|'+cols.map(()=> '---').join('|')+'|',...rows.map(r=>'| '+r.join(' | ')+' |'),'')
function estimate(v){
  const m=avg(v)
  const se=Math.sqrt(sum(v.map(x=>(x-m)**2))/(v.length*Math.max(1,v.length-1)))
  return signed(m)+' ± '+Math.round(se)
}
function check(a,b){
  for(const k of ['n','start','suite','profile','difficulty'])assert.equal(a[k],b[k],k)
  for(const k of ['Aoff','Boff'])assert.deepEqual(a.runs[k],b.runs[k])
  let same=0
  for(let i=0;i<a.n;i++){
    const n=Math.min(a.orders[i].length,b.orders[i].length)
    assert(n>0)
    assert.deepEqual(a.orders[i].slice(0,n),b.orders[i].slice(0,n))
    same+=n
  }
  return same
}
function describe(a,b,eco){
  const full=eco+'full', rescue=eco+'rescue'
  const pair=[a,b], counts=[]
  const ns=pair.map(z=>z.runs[full].totals.hands)
  write('### '+eco+' 桌','', '全开放桌分母为 '+ns.join(' → ')+' 个玩家小局。解围单列开关开启时的样本，机会和使用按玩家小局去重。','')
  for(const id of ['scout','reforge','rollback','pact','lock','rescue']){
    const rows=pair.map(z=>z.runs[id==='rescue'?rescue:full])
    if(!rows[0])continue
    const both=fn=>rows.map(fn).join(' → ')
    counts.push([labels[id]||'解围',both(r=>r.totals.hands),both(r=>r.opportunity[id]?.hands||0),
      both(r=>r.opportunity[id]?.windows||0),both(r=>r.skill[id]?.hands||0),both(r=>r.skill[id]?.uses||0),
      both(r=>rate(r.skill[id]?.hands||0,r.totals.hands)),
      both(r=>rate(r.skill[id]?.hands||0,r.opportunity[id]?.hands))])
  }
  table(['技能','分母','有机会','机会巡次','用过','次数','使用率','有机会时用过'],counts)
  const gains=[], extremes=[]
  for(const [id,label] of Object.entries(labels)){
    const key=eco+'-'+id
    if(!a.samples[key])continue
    const values=pair.map(z=>z.samples[key].map(avg))
    const N=4*a.n
    for(const z of pair){
      assert.equal(z.samples[key].flat().length,N)
      assert.equal(sum(z.samples[key].flat()),z.runs[key].paired.net)
    }
    const paired=pair.map(z=>z.runs[key].paired)
    const delta=values[1].map((x,i)=>x-values[0][i])
    gains.push([label,...values.map(estimate),estimate(delta),
      ...['rank','first','last'].map(k=>paired.map(p=>signed(p[k]/N*(k==='rank'?1:100),2)).join(' → '))])
    const both=fn=>pair.map(z=>fn(z.samples[key].flat().sort((a,b)=>a-b),z.runs[key])).join(' → ')
    extremes.push([label,both(v=>v[0]),both(v=>v[Math.floor(v.length*.10)]),
      both((v,r)=>rate(r.paired.loss12000,N)),both((v,r)=>rate(r.paired.gain12000,N)),
      both((v,r)=>Object.values(r.perSeat).map(p=>signed(p.net/a.n)).join(' / '))])
  }
  table(['禁用项','旧版净差','本版净差','净差变化','均顺改善','头名变化 pp','末位变化 pp'],gains)
  table(['禁用项','最小净差','第 10 百分位','≤ −12000','≥ +12000','分座均值，座 1 至 4'],extremes)
  const recovery=[]
  for(const z of pair)if(z.runs[rescue]){
    const r=z.runs[rescue], v=r.tail.victim||{}
    recovery.push([z===a?'旧':'新',r.skill.victim?.uses||0,r.timing.rescue?.atThree||0,
      v.saved||0,v.instant||0,r.totals.restricted,r.totals.restricted+(v.instant||0),v.three||0])
  }
  if(recovery.length)table(['解围桌','被锁','剩三巡时解围','保留摸牌','主动摸切解锁','被迫摸切','含主动摸切','三次均被迫'],recovery)
  const tails=[]
  for(const key of [full,rescue])for(const z of pair){
    const x=z.runs[key]
    if(!x)continue
    const m=x.match, r=x.totals, v=x.skill.victim
    const t=x.timing.reforge
    tails.push([key+(z===a?' 旧':' 新'),m.hands,rate(m.draws,m.hands),m.buried,
      (t?.first||0)+' / '+(t?.uses||0),m.contracts+' / '+m.bonus,Math.round(r.spent/r.matches),
      r.restricted,x.tail.all.repeat,rate(x.tail.all.loss8000,r.hands),v?v.hands+' / '+(x.tail.victim?.loss8000||0):'0 / 0'])
  }
  table(['场景','小局','流局率','暗弃张','首摸 / 全部重铸请求','改摸 / 加番','人均半庄消耗','被迫摸切','重复受锁','单局失 ≥8000','受锁局 / 其中失 ≥8000'],tails)
}
write('# 同牌序配对明细','',
  '箭头表示 old 对照 → new 候选。机会限定实际进入人机选技时菜单允许发动，和牌、先行杠等没有走到选技的巡次不计。重铸请求含旧策略可能提交的空数组，实际次数按成功扣费统计。','',
  '每种子轮换四座，净差为全开与该座禁用的终局净点之差。先平均四座，再按种子估计均值与标准误。净差变化也是同种子配对。侦察信息对照照付费但忽略已知牌。解围对照始终使用解围桌。pp 是百分点。尾部按单座配对展开，分位数按从零计的下取整索引取值。','')
const merged=[null,null]
function accumulate(target,from){
  for(const [k,v] of Object.entries(from)){
    if(Array.isArray(v))(target[k]||=[]).push(...v)
    else if(typeof v==='object')accumulate(target[k]||={},v)
    else if(typeof v==='number')target[k]=(target[k]||0)+v
  }
}
const seeds=new Set()
for(const group of groups){
  const [a,b]=['old','new'].map(v=>JSON.parse(fs.readFileSync(path.join(dir,group+'-'+v+'.json'),'utf8')))
  const same=check(a,b)
  if(['test','replicate','confirm'].includes(group)){
    assert.equal(a.difficulty,'normal')
    assert(['standard','focus'].includes(a.suite))
    for(let i=a.start;i<a.start+a.n;i++){
      assert(!seeds.has(i),'复测种子重复')
      seeds.add(i)
    }
    ;[a,b].forEach((z,i)=>accumulate(merged[i]||={},{n:z.n,runs:z.runs,samples:z.samples}))
  }
  const info=group+'，种子 '+a.start+'–'+(a.start+a.n-1)+'，'+(a.matches+b.matches)+' 半庄，'+(a.hands+b.hands)+' 小局'
  console.log(info,same,'orders')
  write('## '+info,'','两版有 '+same+' 个共同种子与小局序号组合，完整牌序摘要逐项一致，全禁用结果相同。','')
  for(const k of ['A','B'])if(a.runs[k+'full'])describe(a,b,k)
}
if(groups.includes('test') && groups.includes('replicate')){
  write('## 独立复测合计 '+seeds.size+' 种子','')
  for(const eco of ['A','B'])if(merged[0].runs[eco+'full'])describe(...merged,eco)
}
fs.writeFileSync(path.join(dir,'paired.md'),line.join('\n')+'\n')
