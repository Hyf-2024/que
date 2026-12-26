// node scripts/scout-report.js 结果目录 候选名 组名 ...（各组须有 组名-old.json、组名-候选名.json）
const fs=require('node:fs')
const path=require('node:path')
const assert=require('node:assert/strict')
const sum=a=>a.reduce((x,y)=>x+y,0)
const mean=a=>sum(a)/a.length
const pct=n=>(100*n).toFixed(2)+'%'
const signed=(x,n=0)=>Number(x.toFixed(n))===0?'0':(x>0?'+':'')+x.toFixed(n)
const loss=x=>Number(x<=-12000)
const diff=([on,off])=>on.net-off.net

function validate(old,now){
  for(const k of ['start','n','suite','difficulty','profile'])assert.equal(old[k],now[k],k)
  assert(['scoutA','scoutB','scoutInfo'].includes(old.suite))
  assert(Number.isSafeInteger(old.n) && old.n>0 && Number.isSafeInteger(old.start))
  const key=old.suite==='scoutInfo'?'A-blind':old.suite==='scoutB'?'B-scout':'A-scout'
  for(const z of [old,now]){
    assert.equal(z.matches,z.n*5)
    assert.equal(z.pairs.length,z.n)
    assert.equal(z.orders.length,z.n)
    for(const seats of z.pairs){
      assert.equal(seats.length,4)
      assert.deepEqual(seats.map(([x])=>x.rank).sort(),[1,2,3,4])
      for(const pair of seats){
        assert.equal(pair.length,2)
        for(const m of pair){
          assert(Number.isFinite(m.net) && m.hands>0 && m.rank>=1 && m.rank<=4)
          assert(m.dealIn>=0 && m.dealIn<=m.hands)
        }
      }
    }
    assert.deepEqual(z.pairs.map(rows=>rows.map(diff)),z.samples[key])
    const data=z.pairs.flat().map(diff)
    assert.equal(sum(data),z.runs[key].paired.net)
    assert.equal(sum(data.map(loss)),z.runs[key].paired.loss12000)
  }
  let same=0
  for(let i=0;i<old.n;i++){
    const a=old.orders[i],b=now.orders[i],n=Math.min(a.length,b.length)
    assert(n>0)
    assert.deepEqual(a.slice(0,n),b.slice(0,n))
    same+=n
  }
  return same
}

// 一整个种子是一个统计单位。先在四座内平均，再取同种子新减旧。
function estimate(values){
  const avg=mean(values)
  const se=values.length>1?Math.sqrt(sum(values.map(v=>(v-avg)**2))/(values.length*(values.length-1))):null
  return {avg,se}
}
function paired(a,b,f){
  const means=rows=>rows.map(xs=>mean(xs.map(f)))
  const u=means(a),v=means(b)
  return [estimate(u),estimate(v),estimate(v.map((x,i)=>x-u[i]))]
}
function stats(groups){
  const rows=groups.flatMap(z=>z.pairs).flat(),n=rows.length
  const tables=groups.map(z=>{
    const full=z.runs[z.suite==='scoutB'?'Bfull':'Afull']
    // 配对差正确也不能保证全开列正确，逐座与全开桌的独立累计值复核。
    for(let seat=0;seat<4;seat++){
      for(const field of ['net','rank','hands','dealIn','win']){
        assert.equal(sum(z.pairs.map(row=>row[seat][0][field])),full.seats[seat][field],field)
      }
    }
    assert.equal(full.totals.matches,4*z.n)
    return full
  })
  const total=fn=>sum(tables.map(fn))
  const hands=total(x=>x.totals.hands)
  const quantiles=vs=>{
    const sorted=vs.slice().sort((a,b)=>a-b)
    return [sorted[0],sorted[Math.floor(n*.05)],Math.round(mean(sorted.slice(0,Math.ceil(n*.05))))].join(' / ')
  }
  const counts=fn=>{const count=sum(rows.map(fn));return count+' / '+n+' · '+pct(count/n)}
  const onOff=fn=>[0,1].map(i=>fn(rows.map(pair=>pair[i]))).join(' / ')
  const used=total(x=>x.skill.scout?.hands||0)
  return [
    counts(x=>loss(diff(x))),counts(x=>Number(diff(x)>=12000)),
    counts(x=>Number(diff(x)!==0)),quantiles(rows.map(diff)),counts(([x])=>loss(x.net)),
    counts(([,y])=>loss(y.net)),counts(([x,y])=>loss(x.net)*(1-loss(y.net))),
    counts(([x,y])=>(1-loss(x.net))*loss(y.net)),counts(p=>loss(diff(p))*loss(p[0].net)),
    quantiles(rows.map(([x])=>x.net)),
    onOff(xs=>pct(sum(xs.map(x=>x.dealIn))/sum(xs.map(x=>x.hands)))),
    onOff(xs=>pct(sum(xs.map(x=>x.win))/sum(xs.map(x=>x.hands)))),
    onOff(xs=>pct(mean(xs.map(x=>Number(x.rank===4))))),
    total(x=>x.opportunity.scout?.hands||0)+' / '+hands,
    used+' / '+hands+' · '+pct(used/hands),total(x=>x.skill.scout?.uses||0)
  ]
}
// 交叉检验一桌仅一个座位换新版，其余三家仍是基线。与同种子的全旧桌逐座比较。
function crossReport(z,baseline){
  assert.equal(z.suite,'scoutCross')
  assert.equal(baseline.suite,'scoutA')
  for(const k of ['start','profile','difficulty'])assert.equal(z[k],baseline[k])
  assert(z.n>0 && z.n<=baseline.n && z.matches===z.n*5 && z.pairs.length===z.n)
  for(let i=0;i<z.n;i++){
    const n=Math.min(z.orders[i].length,baseline.orders[i].length)
    assert(n>0)
    assert.deepEqual(z.orders[i].slice(0,n),baseline.orders[i].slice(0,n))
    assert.equal(z.pairs[i].length,4)
    for(let j=0;j<4;j++){
      const [trial,old]=z.pairs[i][j]
      assert.deepEqual(old,baseline.pairs[i][j][0])
      assert(Number.isFinite(trial.net) && trial.hands>0 && trial.rank>=1 && trial.rank<=4 &&
        trial.dealIn>=0 && trial.dealIn<=trial.hands)
    }
  }
  const seats=z.pairs.flat()
  const result={seeds:z.n,pairs:seats.length,matches:z.matches,hands:z.hands,
    oldLoss:sum(seats.map(([,b])=>loss(b.net))),newLoss:sum(seats.map(([a])=>loss(a.net)))}
  for(const [k,f] of Object.entries({
    lossPoints:([a,b])=>100*(loss(a.net)-loss(b.net)),net:diff,rank:([a,b])=>b.rank-a.rank,
    dealIn:([a,b])=>a.dealIn-b.dealIn
  })){
    const {avg,se}=estimate(z.pairs.map(row=>mean(row.map(f))))
    result[k]={avg,se,interval:se==null?null:[avg-1.96*se,avg+1.96*se]}
  }
  return result
}
function report(dir,version,groups){
  assert(groups.length && /^[a-zA-Z0-9_-]+$/.test(version))
  const combined=new Map(),seeds=new Set(),out=['# 侦察风险配对复核','',
    '同版本内全开减同座禁用侦察，按座位半庄计，包含恰好 −12000 的配对。实际净点为供托分配后点数减起点。scoutInfo 对照付费后忽略牌面。放铳与和牌按玩家小局计，末位按半庄计。全开桌的四座末位率固定为 25%，还需看同座对照。','',
    '均值 ± 种子标准误。每种子先平均四座，再算同种子新减旧的标准误。近似 95% 区间取变化量 ± 1.96 倍标准误。极少事件需结合计数解读。','']
  function section(title,sets){
    const [a,b]=[0,1].map(i=>sets.map(x=>x[i]))
    const [x,y]=[a,b].map(t=>t.flatMap(z=>z.pairs))
    const n=sum(a.concat(b).map(z=>z.matches)),hands=sum(a.concat(b).map(z=>z.hands))
    const sums=[x,y].map(rows=>sum(rows.flat().map(diff)))
    out.push('## '+title+' · '+x.length+' 种子 · '+n+' 半庄 · '+hands+' 小局','',
      '同座配对净差总点（旧 → 新）为 '+sums.join(' → ')+'，各除以 '+(x.length*4)+' 个座位半庄。','',
      '| 指标 | 旧 | 新 | 变化 | 变化区间 |','|---|---:|---:|---:|---:|')
    for(const [name,f,digits] of [
      ['实际净亏 ≥ 12000（%）',([a])=>100*loss(a.net),2],
      ['每座净差',diff,0],
      ['配对净差 ≤ −12000（%）',p=>100*loss(diff(p)),2],
      ['净亏 ≥ 12000 发生率差（百分点）',([a,b])=>100*(loss(a.net)-loss(b.net)),2],
      ['顺位改善',([a,b])=>b.rank-a.rank,3],
      ['末位差（百分点）',([a,b])=>100*((a.rank===4)-(b.rank===4)),2],
      ['放铳次数差 / 半庄',([a,b])=>a.dealIn-b.dealIn,3],
      ['全开每半庄放铳率均值（%）',([a])=>100*a.dealIn/a.hands,2]
    ]){
      const es=paired(x,y,f),{avg,se}=es[2]
      const cells=es.map(e=>signed(e.avg,digits)+(e.se==null?'':' ± '+e.se.toFixed(digits)))
      out.push('| '+[name,...cells,se==null?'—':signed(avg-1.96*se,digits)+' 至 '+signed(avg+1.96*se,digits)].join(' | ')+' |')
    }
    const labels=['配对净差 ≤ −12000','配对净差 ≥ 12000','净差非零','净差最低 / P5 / 最差 5% 均值',
      '全开实际净亏 ≥ 12000','同座对照实际净亏 ≥ 12000','仅全开实际净亏 ≥ 12000','仅对照实际净亏 ≥ 12000',
      '全开实际净亏和配对负差均 ≥ 12000','全开净点最低 / P5 / 最差 5% 均值',
      '放铳率，全开 / 同座对照','和牌率，全开 / 同座对照','末位率，全开 / 同座对照','有机会 / 玩家小局','发动过 / 玩家小局','实际发动次数']
    const [s,t]=[stats(a),stats(b)]
    out.push('','| 计数和分布 | 旧 | 新 |','|---|---:|---:|',...labels.map((k,i)=>'| '+k+' | '+s[i]+' | '+t[i]+' |'),'')
  }
  for(const group of groups){
    assert(/^[a-zA-Z0-9_-]+$/.test(group))
    const pair=['old',version].map(v=>JSON.parse(fs.readFileSync(path.join(dir,group+'-'+v+'.json'),'utf8')))
    const same=validate(...pair)
    const {suite,start,n}=pair[0]
    for(let i=start;i<start+n;i++){
      assert(!seeds.has(i),'种子重复 '+i)
      seeds.add(i)
    }
    console.log(group,suite,start,n,same,'matching orders')
    if(!combined.has(suite))combined.set(suite,[])
    combined.get(suite).push(pair)
    section(group+' · '+suite+' · '+start+'–'+(start+n-1),[pair])
  }
  for(const [suite,sets] of combined)if(sets.length>1)section(suite+' 合计',sets)
  fs.writeFileSync(path.join(dir,'risk-'+version+'.md'),out.join('\n')+'\n')
}
if(require.main===module){
  if(process.argv[2]==='--cross'){
    const read=f=>JSON.parse(fs.readFileSync(f,'utf8'))
    console.log(JSON.stringify(crossReport(read(process.argv[3]),read(process.argv[4])),null,2))
  }else report(process.argv[2],process.argv[3],process.argv.slice(4))
}
module.exports={validate,estimate,paired,loss,diff,crossReport}
