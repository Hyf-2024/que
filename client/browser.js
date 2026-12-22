const $=id=>document.getElementById(id)
const board=$('board'), lobby=$('lobby'),modal=$('modal')
let toastTimer, pressed=null, turns=false
const events={}, mem={}
const width=860,height=404
function fit(){
 const W=innerWidth,H=innerHeight
 turns=H>W
 const s=Math.min((turns?H:W)/width,(turns?W:H)/height)
 board.style.width=width*s+'px'
 board.style.height=height*s+'px'
 board.style.transform='translate(-50%,-50%)'+(turns?' rotate(90deg)':'')
}
fit()
addEventListener('resize',fit)
function message(title){
 const el=$('toast')
 el.textContent=title;el.hidden=false
 clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,2600)
}
function promptBox(title,body,actions,url){
 if(modal.open)modal.close()
 modal.querySelector('h2').textContent=title
 modal.querySelector('p').textContent=body
 const input=modal.querySelector('input')
 input.hidden=!url;input.value=url||''
 $('opts').replaceChildren()
 for(const [i,[label,fn]] of actions.entries()){
   const button=document.createElement('button')
   button.textContent=label
   if(i===actions.length-1)button.className='primary'
   button.onclick=()=>{modal.close();fn?.()}
   $('opts').append(button)
 }
 modal.oncancel=()=>{actions[0][1]?.()}
 modal.showModal()
 if(url){input.focus();input.select();input.onclick=()=>input.select()}
}
async function copy(value,label){
 try{await navigator.clipboard.writeText(value);message(label)}
 catch{promptBox('分享给好友','长按或选中下方文字复制。',[['完成']],value)}
}
function invite(code){
 const link=location.origin+'/?room='+code
 const choices=[['关闭']]
 if(navigator.share)choices.push(['系统分享',()=>navigator.share({title:'同桌麻将',text:'来一起打麻将，房间号 '+code,url:link}).catch(()=>{})])
 choices.push(['复制链接',()=>copy(link,'邀请链接已复制')])
 promptBox('邀请好友 · '+code,'把链接发到群里，好友打开后点「加入房间」。',choices,link)
}
const wx={
 getSystemInfoSync:()=>({windowWidth:width,windowHeight:height,pixelRatio:2}),
 createCanvas:()=>board,
 getLaunchOptionsSync:()=>({query:{roomNo:new URLSearchParams(location.search).get('room')}}),
 setStorageSync(k,v){mem[k]=v;try{localStorage.setItem(k,JSON.stringify(v))}catch{}},
 getStorageSync(k){try{return JSON.parse(localStorage.getItem(k))??mem[k]}catch{return mem[k]}},
 removeStorageSync(k){delete mem[k];try{localStorage.removeItem(k)}catch{}},
 showToast:o=>message(o.title),vibrateShort:()=>navigator.vibrate?.(15),
 showRule:(title,content)=>promptBox(title,content,[['知道了']]),
 showModal:o=>promptBox(o.title,o.content,[[o.cancelText||'取消',()=>o.success({confirm:false})],[o.confirmText||'确定',()=>o.success({confirm:true})]]),
 showActionSheet:o=>promptBox('管理座位','',[['取消'],...o.itemList.map((x,i)=>[x,()=>o.success({tapIndex:i})])]),
 setClipboardData:o=>copy(o.data,'房间号已复制'),
 shareAppMessage:o=>invite(new URLSearchParams(o.query).get('roomNo')),
 page(name){
   if(modal.open)modal.close()
   const home=name==='home'
   lobby.hidden=!home
   board.hidden=home
   if(home) updateHome()
   if(!home && turns && !mem.tip){mem.tip=true;message('横放手机，操作更方便')}
 }
}
for(const key of ['TouchStart','TouchMove','TouchEnd','TouchCancel','Show','Hide','KeyboardInput','KeyboardConfirm','KeyboardComplete'])wx['on'+key]=fn=>events[key]=fn
for(const [key,event] of Object.entries({TouchStart:'pointerdown',TouchMove:'pointermove',TouchEnd:'pointerup',TouchCancel:'pointercancel'})){
 board.addEventListener(event,e=>{
   if(key==='TouchStart'&&pressed===null){pressed=e.pointerId;board.setPointerCapture(pressed)}
   if(e.pointerId!==pressed)return
   e.preventDefault()
   const r=board.getBoundingClientRect(),a=(e.clientX-r.left)/r.width,b=(e.clientY-r.top)/r.height
   if(key==='TouchEnd'||key==='TouchCancel')pressed=null
   events[key]?.({changedTouches:[{clientX:(turns?b:a)*width,clientY:(turns?1-a:b)*height}]})
 })
}
document.addEventListener('visibilitychange',()=>events[document.hidden?'Hide':'Show']?.())
addEventListener('pageshow',e=>{if(e.persisted)events.Show?.()})
board.addEventListener('contextmenu',e=>e.preventDefault())
const profile=require('./utils/game-cloud')
const nickname=$('nick')
nickname.value=wx.getStorageSync('profile')?.nickname||'雀友'+String(Math.floor(100+Math.random()*900))
function saveName(){
 const name=nickname.value.trim()
 if(!name){nickname.focus();message('请先填写昵称');return false}
 profile.setProfile({nickname:name.slice(0,12)})
 return true
}
nickname.onchange=saveName
const shared=new URLSearchParams(location.search).get('room')
if(/^\d{6}$/.test(shared||'')){
 $('code').value=shared
 $('invite').hidden=false
 $('invite').textContent='好友邀你入座 · '+shared
 $('join').querySelector('button').className='primary'
 $('create').hidden=true
 $('invite').style.marginBottom='14px'
 $('invite').append(Object.assign(document.createElement('button'),{textContent:'返回大厅',onclick:()=>{location.href='/'},style:'display:block;margin:10px auto 0;min-height:30px;font-size:14px;background:transparent;border:none;color:#b7d8ca'}))
}
function updateHome(){
 const previous=wx.getStorageSync('quehun_last_room_v1')
 $('back').hidden=!previous?.roomId
 $('back').textContent='回到上桌 · '+(previous?.roomNo||'')
}
updateHome()
$('help').onclick=()=>promptBox('怎么玩','创建好友房后，点「邀请好友」复制链接。好友入座并准备后，由房主开局。两人选十七步，三人选三人桌，四人可选普通日麻或瓦西子。横拖理牌，上滑或连点两次出牌。请使用原浏览器返回牌桌。',[['知道了']])
function paint(){
 const c=$('tiles').getContext('2d'),{drawFace}=require('./utils/faces')
 c.scale(2.1,2.1)
 for(const [i,t] of [0,12,33,18,32].entries()){
   const j=i-2
   c.save();c.translate(240+j*83,78+8*j*j);c.rotate(j*.136)
   function card(y,fill){c.fillStyle=fill;c.beginPath();c.roundRect(-39,y-56,78,112,8);c.fill()}
   c.shadowColor='#001e1ac0';c.shadowBlur=23;c.shadowOffsetY=18;card(13,'#043729')
   c.shadowColor='transparent';card(10,'#358566');card(6,'#b99760')
   const f=c.createLinearGradient(-39,-56,39,56)
   f.addColorStop(0,'#ffffff');f.addColorStop(1,'#f6eacc')
   card(0,f);c.translate(-37,-54);drawFace(c,t,false,74,108)
   c.restore()
 }
}
paint()
