const Controls=require('./controls')
const state={openid:'',localMode:false,profile:null}
function getProfile(){return state.profile||wx.getStorageSync('profile')||{nickname:'雀友'}}
function setProfile(p){state.profile=p;wx.setStorageSync('profile',p)}
const savedKey=wx.getStorageSync('que_seat')
const key=/^[0-9a-f]{64}$/.test(savedKey||'')?savedKey:Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')
wx.setStorageSync('que_seat',key)
const reads=new Set()
function cancelReads(){for(const c of reads)c.abort();reads.clear()}
async function send(kind,data,silent){
  const start=Date.now(), ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),9000)
  if(['get','whoami','init'].includes(data.action)&&data.active!==false)reads.add(ctrl)
  try{
    const res=await fetch('/api/'+kind,{method:'POST',headers:{'content-type':'application/json','x-seat':key},
       body:JSON.stringify({...data,trace:true}),signal:ctrl.signal,keepalive:data.active===false})
    if(!res.ok)throw Error('暂时无法连接，请稍后重试')
    const result=await res.json()
    Controls.record(data.action,start,result.timing)
    if(result.room && wx.roomChanged)wx.roomChanged(result.room)
    if(result.code!==0)throw Error(result.msg||'操作失败')
    return result.data
  }catch(e){
    const msg=e.name==='AbortError'?'连接超时，请重试':e.message
    if(!silent)wx.showToast({title:msg})
    throw Error(msg)
  }finally{reads.delete(ctrl);clearTimeout(timer)}
}
const callRoom=(data,silent)=>send('room',data,silent)
const callGame=(data,silent)=>send('game',data,silent)
async function ensureOpenid(){
  if(!state.openid)state.openid=(await callRoom({action:'whoami'},true)).openid
  return state.openid
}
// 首帧到达后才降低 HTTP 校准频率。对局写入始终走独立的、带版本的请求。
function subscribe(kind,roomId,receive,change) {
  let closed=false,attempt=0,socket,ctrl,timeout,retry,failures=0
  function reset(){
    ++attempt
    clearTimeout(timeout)
    clearTimeout(retry)
    ctrl?.abort()
    ctrl=null
    if(socket){try{socket.close()}catch(_){} socket=null}
    change('')
  }
  function connect(stream=false) {
    if(closed)return
    const token=++attempt
    let started=false
    const fail=()=>{
      if(closed || token!==attempt)return
      reset()
      if(!started)failures++
      const fallback=!stream && !started
      const delay=started?160:fallback?0:Math.min(30000,1500*2**Math.min(4,failures))
      retry=setTimeout(()=>connect(fallback || stream && started),delay)
    }
    const frame=raw=>{
      if(closed || token!==attempt)return
      const packet=JSON.parse(raw)
      if(!packet.ping && (packet.code!==0 || packet.data?.roomId!==roomId))return fail()
      clearTimeout(timeout)
      timeout=setTimeout(fail,9500)
      if(packet.ping)return
      started=true
      failures=0
      change(stream?'流式':'WebSocket')
      receive(packet)
    }
    timeout=setTimeout(fail,4000)
    if(!stream){
      try{
        const url=new URL('/api/live',location.href)
        url.protocol=location.protocol==='https:'?'wss:':'ws:'
        const ws=socket=new WebSocket(url)
        ws.onopen=()=>{if(token===attempt)ws.send(JSON.stringify({kind,roomId,key}))}
        ws.onmessage=e=>{try{frame(e.data)}catch(_){fail()}}
        ws.onclose=ws.onerror=fail
      }catch(_){fail()}
      return
    }
    ctrl=new AbortController()
    fetch('/api/live',{method:'POST',signal:ctrl.signal,headers:{'content-type':'application/json','x-seat':key},
      body:JSON.stringify({kind,roomId})}).then(async r=>{
      if(!r.ok || !r.body)throw Error('live unavailable')
      const reader=r.body.getReader(), decoder=new TextDecoder()
      let buf=''
      while(token===attempt){
        const {value,done}=await reader.read()
        if(done)break
        buf+=decoder.decode(value,{stream:true})
        const lines=buf.split('\n')
        buf=lines.pop()
        for(const line of lines)if(line)frame(line)
      }
    }).then(fail,fail)
  }
  connect()
  return {close(){closed=true;reset()}}
}
module.exports={subscribe,cancelReads,state,getProfile,setProfile,callRoom,callGame,ensureOpenid,initCloud:ensureOpenid}
