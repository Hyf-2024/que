// 将已经跑完的半庄对局汇总为读者可核对的百分比和同座配对差。
const fs=require('node:fs'),path=require('node:path')
const [target,...files]=process.argv.slice(2)
if(!target || !files.length)throw Error('node scripts/skill-report.js 明细.md 结果1.json [结果2.json ...]')
let total=0, handsTotal=0
const output=['# 五技半庄对照明细','',
  '按种子轮换起庄座位。全池对照逐座禁用一项或全部技能，其他三座保持原策略。配对净点差为完整策略减去同座禁用策略。差值为正表示启用后获益。标准误先在一种子内平均四次座位差，再在种子间估算。解围按同座开启与放弃解围配对，侦察信息利用按同座正常与照付费用但忽略牌面配对。','',
  '按技能统计的和牌、放铳、净点和流局以当局用过该技能的玩家小局为分母。顺位和一位率以该半庄至少用过一次的玩家半庄为分母。同一小局可计入多行，受锁者按玩家小局去重。分组与局面有关，不能据此推断技能因果效应。','']
const pct=(a,n)=>n?(100*a/n).toFixed(2)+'%':'—'
const fixed=x=>x.toFixed(2)
const names={scout:'侦察',reforge:'重铸',rollback:'回溯',pact:'岭上契约',lock:'强锁',rescue:'解围',victim:'受锁者',all:'全池',unassisted:'解围',blind:'侦察信息利用'}
function table(header,rows){
  output.push('| '+header.join(' | ')+' |','|'+header.map(()=>'---').join('|')+'|',
    ...rows.map(r=>'| '+r.join(' | ')+' |'),'')
}
function rates(t){
  return [pct(t.win,t.hands),pct(t.dealIn,t.hands),Math.round(t.net/t.hands),
    pct(t.draw,t.hands),fixed(t.rank/t.matches),pct(t.first,t.matches)]
}
const stats=['和牌','放铳','净点/小局','流局','均顺','一位']
for(const file of files){
  const {start,n,profile,difficulty,hands,matches,runs}=JSON.parse(fs.readFileSync(file))
  total+=matches
  handsTotal+=hands
  output.push('## '+profile+' · '+difficulty+' · '+start,'','种子 '+start+'–'+(start+n-1)+'，'+matches+' 半庄、'+hands+' 小局。','','### 经济与全桌组合','')
  table(['桌型','小局','流局','真实杠','契约改摸','契约加番','重铸暗弃','人均半庄消耗'],
    Object.entries({Aoff:'A 全关',Afull:'A 五技',Arescue:'A 加解围',Boff:'B 全关',Bfull:'B 五技',Brescue:'B 加解围'}).filter(([key])=>runs[key]).map(([key,name])=>{
      const {match:m,totals:t}=runs[key]
      return [name,m.hands,pct(m.draws,m.hands),m.kans,m.contracts,m.bonus,m.buried,Math.round(t.spent/t.matches)]
    }))
  output.push('### 单座禁用对照','','和牌到一位列均指被禁用的座位，配对差按每半庄计。顺位改善为禁用名次减完整策略名次。','')
  table(['单座禁用','小局',...stats,'配对净点差','标准误','顺位改善'],
    Object.entries(runs).filter(([,r])=>r.paired).map(([k,r])=>[k[0]+' '+names[k.slice(2)],r.focus.hands,...rates(r.focus),
      Math.round(r.paired.net/(4*n)),Math.round(r.paired.seedSE),fixed(r.paired.rank/(4*n))]))
  output.push('### 分座配对净点（每半庄）','')
  table(['单座禁用','座 1','座 2','座 3','座 4','一位率差（百分点）'],
    Object.entries(runs).filter(([,r])=>r.paired).map(([k,r])=>[k[0]+' '+names[k.slice(2)],
      ...Object.values(r.perSeat).map(s=>Math.round(s.net/n)),fixed(100*r.paired.first/(4*n))]))
  for(const key of ['Afull','Bfull','Arescue','Brescue']){
    if(!runs[key])continue
    const {totals:t,skill,seats,byRank,bySeat}=runs[key]
    output.push('### '+({Afull:'A 五技',Bfull:'B 五技',Brescue:'B 加解围',Arescue:'A 加解围'})[key],'')
    table(['分组','次数','玩家小局','使用率',...stats,'受制切牌数'],
      Object.entries(names).filter(([id])=>skill[id]).map(([id,name])=>{
        const v=skill[id]
        return [name,v.uses,v.hands,pct(v.hands,t.hands),...rates(v),v.restricted]
      }))
    for(const [dim,data] of [['开局顺位',byRank],['座位',bySeat]]){
      table([dim,'身份','玩家小局','和牌','放铳','净点/局','受制切牌/局'],
        Object.entries(data).sort().map(([k,s])=>[Number(k.at(-1))+Number(dim==='座位'),
          names[k.slice(0,-1)],s.hands,...rates(s).slice(0,3),fixed(s.restricted/s.hands)]))
    }
    table(['座位','玩家小局',...stats,'技能总次数','侦察','重铸','回溯','契约','强锁','解围'],
      Object.entries(seats).map(([i,v])=>[+i+1,v.hands,...rates(v),v.used,...Object.keys(names).slice(0,6).map(id=>v.uses?.[id]||0)]))
  }
}
console.log(total,'半庄',handsTotal,'小局')
fs.writeFileSync(path.resolve(target),output.join('\n')+'\n')
