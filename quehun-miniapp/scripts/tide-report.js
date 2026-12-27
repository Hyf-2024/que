// node scripts/tide-report.js old1.json new1.json [old2.json new2.json ...] > compare.md
// quick 原口径和全携带口径同时列出。比率按实际分母加权，先取同座差，再按种子聚类。
const fs=require('node:fs')
const assert=require('node:assert/strict')
const args=process.argv.slice(2)
assert(args.length && args.length%2===0,'依次传入每批旧版、新版文件')
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'))
const rows=[],seen=new Set(),batches=[]
const sum=(a,fn)=>a.reduce((n,x)=>n+fn(x),0)
function measure(on,off){
  const {chance,uses,success,changed=0}=on.skills.tide
  const gain=on.net-off.net
  assert(success<=uses && changed<=uses && uses<=chance && chance<=on.hands)
  assert(!uses?gain===0:true,'未购买却产生了分差')
  return {chance,uses,success,changed,gain,net:on.net,off:off.net,rank:on.rank,improve:off.rank-on.rank,
    hands:on.hands,deal:on.deal,offDeal:off.deal,offHands:off.hands,paid:Number(uses>0),last:Number(on.rank===4),
    actual:Number(on.net<=-12000),relative:Number(gain<=-12000),high:Number(gain>=12000)}
}
for(let j=0;j<args.length;j+=2){
  const a=read(args[j]),b=read(args[j+1])
  assert(a.suite==='tide' && b.suite==='tide' && a.economy==='B' && b.economy==='B')
  assert.equal(a.data.length,b.data.length)
  const group=j/2+1
  for(const [k,x] of a.data.entries()){
    const y=b.data[k],seed=x.seed
    assert.equal(seed,a.first+k)
    assert(seed===y.seed && !seen.has(seed))
    seen.add(seed)
    for(const mode of ['free','arena']){
      const t=x.modes[mode],u=y.modes[mode]
      assert.deepEqual(t.seats.map(s=>s.ids),u.seats.map(s=>s.ids))
      const owners=t.seats.flatMap((s,i)=>s.ids.includes('tide')?[i]:[])
      for(const z of [t,u]){
        assert.equal(sum(z.seats,s=>s.net+s.spent),0)
        assert.deepEqual(z.comparisons.map(c=>c.i),owners)
      }
      for(const [idx,i] of owners.entries()){
        const pick=idx===(seed>>>2)%owners.length
        const one=z=>{
          const c=z.comparisons[idx]
          assert(c.id==='tide' && c.first===pick)
          return measure(z.seats[i],c)
        }
        rows.push({seed,group,mode,pick,i,a:one(t),b:one(u)})
      }
    }
  }
  batches.push({group,start:a.first,n:a.data.length,matches:sum(a.data,x=>x.matches),hands:sum(a.data,x=>x.hands),after:sum(b.data,x=>x.hands)})
}
function estimate(a,field,den,unit=1){
  const terms=['a','b'].map(k=>{
    const weight=r=>den?r[k][den]:1
    const n=sum(a,weight),total=sum(a,r=>r[k][field]),mean=total/n
    return {n,total,value:mean*unit,residual:r=>(r[k][field]-mean*weight(r))*unit/n}
  })
  const [old,next]=terms
  if(!old.n||!next.n)return {old,next}
  function width(residual){
    const clusters=new Map()
    for(const r of a)clusters.set(r.seed,(clusters.get(r.seed)||0)+residual(r))
    const g=clusters.size
    return g>1?1.96*Math.sqrt(sum([...clusters.values()],v=>v*v)*g/(g-1)):NaN
  }
  if(field==='gain')for(const t of terms)t.half=width(t.residual)
  return {old,next,d:next.value-old.value,half:width(r=>next.residual(r)-old.residual(r))}
}
const fmt=(n,p=0)=>Number.isFinite(n)?n.toFixed(p):'—'
const delta=({d,half},p=0)=>Number.isFinite(half)?fmt(d,p)+' ['+fmt(d-half,p)+', '+fmt(d+half,p)+']':'—'
const cell=(...xs)=>console.log('| '+xs.join(' | ')+' |')
function head(...xs){console.log('');cell(...xs);cell(...xs.map(()=>'---'))}
console.log('# 扣点听潮 · 同座禁用配对')
console.log('\n自由、随机场普通难度。均差为全开减同版禁用，含扣费。表内变化均为新版减旧版，括号为按种子聚类的近似 95% 区间。机会与放铳按座小局，购买按有机会的座小局，命中及改舍按购买次数，其余百分比以座半庄为分母。百分比变化单位为百分点。')
head('批次','起始种子','种子数','每版半庄','旧小局','新小局')
for(const b of batches)cell(...Object.values(b))
const metrics=[
  ['收益点','gain'],['全开终局净点','net'],['禁用终局净点','off'],
  ['有机会 %','chance','hands',2],['购买 %','uses','chance',2],['半庄买过 %','paid',null,2],
  ['命中 %','success','uses',2],['改舍 %','changed','uses',2],
  ['放铳 %','deal','hands',3],['禁用放铳 %','offDeal','offHands',3],
  ['全开顺位','rank',null,4],['相对禁用顺位改善','improve',null,4],
  ['末位 %','last',null,2],['实际大亏 %','actual',null,2],['大额负差 %','relative',null,2],['大额正差 %','high',null,2]
]
for(const first of [true,false]){
  const a=rows.filter(r=>!first||r.pick)
  console.log('\n## '+(first?'原轮选口径':'全部携带座'))
  head('分批','种子簇','配对','旧收益','新收益','变化 [95%]')
  for(const i of [...batches.map(b=>b.group),0]){
    const part=a.filter(x=>!i||x.group===i)
    const s=estimate(part,'gain')
    cell(i||'全部',new Set(part.map(x=>x.seed)).size,part.length,fmt(s.old.value,1),fmt(s.next.value,1),delta(s,1))
  }
  for(const [m,name] of [['','合计'],['free','自由'],['arena','随机']]){
    const part=a.filter(x=>!m||x.mode===m)
    console.log('\n### '+name+' · '+part.length+' 对 / '+new Set(part.map(x=>x.seed)).size+' 种子簇')
    head('指标','旧','新','变化 [95%]')
    for(const [label,field,den,precision=1] of metrics){
      const rate=label.endsWith('%'),s=estimate(part,field,den,rate?100:1)
      const val=t=>field==='gain'?delta({d:t.value,half:t.half},precision):
        (rate?t.total+'/'+t.n+' · ':'')+fmt(t.value,precision)
      cell(label,val(s.old),val(s.next),delta(s,precision))
    }
  }
}
