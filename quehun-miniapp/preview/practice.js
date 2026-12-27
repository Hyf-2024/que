// 仅在本机练习房使用固定首局。后续摸牌、响应、花费和结算仍经过原裁决。
// 不提供自定义牌山、指定他家手牌或查看候选的请求参数。
const seeds={tide:107063,market:1,wind:57,cicada:14582,swallow:57}
function prepare(E,g,id,kind){
  if(!Object.hasOwn(seeds,kind) || g?.phase!=='draft' || g.settings.format!=='free' ||
    g.players[0].openid!==id || !g.players.slice(1).every(p=>p.isBot) || g.version!==0)return
  if(kind==='tide' && g.settings.economy!=='B')return
  let n=seeds[kind]
  g.dealer=g.firstDealer=0
  for(const p of g.players)p.loadout=['wind','tide','seal','swallow',kind==='market'?'market':'cicada']
  E.dealRound(g,()=>((n=(Math.imul(n,1664525)+1013904223)>>>0)/4294967296))
  if(g.phase==='market')g.setupVersion=0
  if(kind==='swallow'){
    // 四家各摸切一次、跳过响应，玩家在再次摸牌前选择。
    for(let i=0;i<4;i++){
      const p=g.players[g.turn]
      if(E.applyDiscard(g,p.seat,p.drawnId,false) || g.phase==='end')return
      if(g.phase==='call')E.advanceTurn(g)
    }
    if(g.phase!=='before' || g.turn!==0)return
  }
  E.maybeAutoAct(g)
  return E.publicView(g,id)
}
module.exports={prepare}
