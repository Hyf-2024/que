// 客户端只提出操作，最终仍由服务端根据座位、版本和动作窗口裁决。
function automatic(g, me, flags) {
  if (!g || g.status!=='playing' || !me) return null
  if (g.phase==='call' && me.options) {
    if (me.options.ron) return flags.win ? {action:'call',type:'ron'} : null
    if (flags.skip) return {action:'pass'}
  }
  if (g.phase==='play' && g.turn===me.seat && g.mode!==2) {
    if(me.tsumo) return flags.win ? {action:'tsumo'} : null
    if(flags.cut && !g.skills?.items.some(it=>!it.reason) && me.riichi && me.drawnId!=null && !(me.ankan||[]).length &&
      me.hand.some(t=>t.id===me.drawnId)) return {action:'discard',tileId:me.drawnId}
  }
  return null
}

// 只把系统安全区用于布局。右上角胶囊仅限制顶部工具栏，不裁切整列。
function viewport(sys,menu,zoom=1) {
  const w=Number(sys.windowWidth)||568, h=Number(sys.windowHeight)||320
  const safe=sys.safeArea||{}
  // 部分设备旋转或进入分屏后仍会返回旧屏幕的安全区坐标。
  const inset=(distance,extent)=>distance>0 && distance<=extent*.2 ? distance : 0
  const left=inset(safe.left,w), top=inset(safe.top,h)
  const right=w-inset(w-safe.right,w), bottom=h-inset(h-safe.bottom,h)
  const usableW=right-left, usableH=bottom-top
  const scale=Math.min(usableW/568,usableH/320,Math.max(1,Math.min(usableW/656,usableH/356))*zoom)
  const width=usableW/scale, height=usableH/scale
  const covered=menu && menu.height>0 && menu.top>=0 && menu.top<h*.25 &&
    menu.left>w*.65 && menu.left<w && menu.top+menu.height>top
  const barEnd=covered?Math.min(width,(menu.left-left-5)/scale):width
  const barBottom=covered?Math.max(0,(menu.top+menu.height-top)/scale):0
  return {left,top,width,height,scale,barEnd,barBottom,windowWidth:w,windowHeight:h}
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
