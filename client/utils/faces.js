// 以 70 × 100 为绘图坐标。所有图案由基础几何与书写字符构成。
const ink = '#162036', green = '#08714f', red = '#ce202b'
function face(c, t, aka) {
  function dot(x,y,r,color) {
    c.fillStyle = color
    c.beginPath(); c.arc(x,y,r,0,Math.PI*2); c.fill()
  }
  function line(x,y,u,v,w,color) {
    c.strokeStyle = color; c.lineWidth = w
    c.beginPath(); c.moveTo(x,y); c.lineTo(u,v); c.stroke()
  }
  function glyph(s,x,y,size,color) {
    c.fillStyle = color
    c.font = 'bold ' + size + 'px "Kaiti SC",KaiTi,STKaiti,serif'
    c.textAlign = 'center'; c.textBaseline = 'middle'
    c.fillText(s,x,y)
  }
  if (t >= 27) {
    if (t === 31) {
      c.strokeStyle = '#d8cfb9'; c.lineWidth = 1.6
      c.strokeRect(9,12,52,73)
    } else glyph(['東','南','西','北','','發','中'][t-27],35,52,58,t===32?green:t===33?red:ink)
    return
  }
  const n = t % 9 + 1
  if (t < 9) {
    glyph('一二三四五六七八九'[n-1],35,26,44,aka?red:ink)
    glyph('萬',35,70,47,red)
    if (aka) dot(60,13,4,red)
    return
  }
  if (t === 18) {
    // 一条，孔雀与尾羽
    for (let i=-2;i<=2;i++) {
      const x=35+i*12, y=86-Math.abs(i)*5
      line(34,42,x,y,8,green); dot(x,y,5,ink); dot(x,y,2.6,'#e8b34e')
    }
    line(35,50,35,25,16,green); dot(34,23,12,green)
    line(23,24,13,26,5,red); dot(29,20,3,'white'); dot(29,20,1.8,ink)
    line(35,13,40,7,4,red); dot(36,45,12,ink); dot(36,45,7,red)
    return
  }
  const layouts = ['', '4','17','246','0268','02468','023568','0123568','02356789','012345678']
  let points = layouts[n].split('').map(Number).map(i=>[15+i%3*20,19+Math.floor(i/3)*30])
  if (n===2) points=[[35,28],[35,70]]
  if (n===3) points=[[52,19],[35,49],[18,79]]
  if (n===4) points=[[20,28],[50,28],[20,70],[50,70]]
  if (n===7) points=[[14,11],[35,21],[56,31],[21,53],[49,53],[21,80],[49,80]]
  if (n===8) points=t<18 ? [13,37,61,85].flatMap(y=>[[21,y],[49,y]]) :
    [[14,20],[35,20],[56,20],[25,49],[45,49],[14,78],[35,78],[56,78]]
  points.forEach(([x,y],i)=>{
    if (t<18) {
      const r=n===1?27:n===2?17:n<=4?13:n===8?10.5:9.3
      const color=aka?red:n===1?green:n===5&&i===2?red:n===9&&i>=3&&i<6?red:
        n===6&&i<2?green:n===7&&i<3?red:n===3?[green,red,ink][i]:ink
      dot(x,y,r,color); dot(x,y,r*.72,'#fff7dc'); dot(x,y,r*.55,color)
      dot(x,y,r*.23,n===1?red:'#fff7dc')
      if(n===1) for(let k=0;k<8;k++) dot(x+18*Math.cos(k*Math.PI/4),y+18*Math.sin(k*Math.PI/4),3,ink)
    } else {
      const color=aka || (n===5&&i===2) || (n===7&&i===0) || (n===9&&i%3===1)?red:green
      const h=n<=4?15:10
      c.save(); c.translate(x,y)
      if(n===8) c.rotate((i===3||i===4?1:-1)*(x<35?1:-1)*.44)
      line(0,-h,0,h,9,color)
      for (const v of [-h,0,h]) line(-6,v,6,v,4,color)
      line(-1,-h+3,-1,-3,2,'#ffe9b7'); line(-1,3,-1,h-3,2,'#ffe9b7')
      c.restore()
    }
  })
}

const cache = new Map()
function drawFace(ctx, t, aka, w, h) {
  const key = t + (aka ? 34 : 0)
  if (!cache.has(key)) {
    let cv = null
    try {
      if (typeof wx.createOffscreenCanvas === 'function') cv = wx.createOffscreenCanvas({type:'2d',width:140,height:200})
      else if (typeof document !== 'undefined') cv = document.createElement('canvas')
      if (cv) {
        cv.width=140; cv.height=200
        const c = cv.getContext('2d')
        c.scale(2,2); face(c,t,aka)
      }
    } catch (_) { cv = null }
    cache.set(key, cv)
  }
  if (cache.get(key)) ctx.drawImage(cache.get(key),0,0,w,h)
  else { ctx.save(); ctx.scale(w/70,h/100); face(ctx,t,aka); ctx.restore() }
}
module.exports = { drawFace }
