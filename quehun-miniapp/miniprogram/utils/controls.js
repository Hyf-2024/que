// 客户端只提出操作，最终仍由服务端根据座位、版本和动作窗口裁决。
function automatic(g, me, flags) {
  if (!g || g.status!=='playing' || !me) return null
  if (g.phase==='call' && me.options) {
    if (me.options.ron) return flags.win ? {action:'call',type:'ron'} : null
    if (flags.skip) return {action:'pass'}
  }
  if (g.phase==='play' && g.turn===me.seat && g.mode!==2) {
    if(me.tsumo) return flags.win ? {action:'tsumo'} : null
    if(flags.cut && me.riichi && me.drawnId!=null && !(me.ankan||[]).length &&
      me.hand.some(t=>t.id===me.drawnId)) return {action:'discard',tileId:me.drawnId}
  }
  return null
}

function viewport(sys,menu) {
  const w=sys.windowWidth, h=sys.windowHeight, safe=sys.safeArea||{}
  const left=Math.max(0,safe.left||0), top=Math.max(0,safe.top||0)
  let right=Math.min(w,safe.right||w)
  if(menu && menu.left>w*.65 && menu.top<h*.25 && menu.height>0) right=Math.min(right,menu.left-5)
  const width=right-left, height=Math.min(h,safe.bottom||h)-top
  const scale=Math.min(1,width/568,height/320)
  return {left,top,scale,width:width/scale,height:height/scale}
}

const samples={}
let skew=0, best=Infinity
function record(action,start,timing) {
  if(!timing) return
  const now=Date.now(), total=now-start
  const outside=Math.max(0,total-timing.total)
  if (outside<=best || outside<80) {
    skew=timing.serverAt+outside/2-now
    best=outside
  }
  if(!['ready','start','init','discard','build','get'].includes(action)) return
  samples[action]={total,outside,...{cloud:timing.total,read:timing.read,write:timing.write,publish:timing.publish},received:now}
}
function painted(now) {
  for(const row of Object.values(samples)) if(row.frame==null) row.frame=now-row.received
}
function clock() {return Date.now()+skew}
function validDraft(draft,pool,stamp) {
  if(!draft || draft.key!==stamp || !Array.isArray(draft.selection) || !Array.isArray(draft.order) || draft.selection.length>13) return false
  const ids=draft.order.concat(draft.selection)
  return ids.length===pool.length && new Set(ids).size===pool.length && pool.every(t=>ids.includes(t.id))
}
module.exports={automatic,viewport,record,painted,clock,samples,validDraft}
