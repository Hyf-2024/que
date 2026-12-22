const Controls=require('./controls')
const state={openid:'',localMode:false,profile:null}
function getProfile(){return state.profile||wx.getStorageSync('profile')||{nickname:'雀友'}}
function setProfile(p){state.profile=p;wx.setStorageSync('profile',p)}
const key=wx.getStorageSync('que_seat')||Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')
wx.setStorageSync('que_seat',key)
async function send(kind,data,silent){
  const start=Date.now(), ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),9000)
  try{
    const res=await fetch('/api/'+kind,{method:'POST',headers:{'content-type':'application/json','x-seat':key},
       body:JSON.stringify({...data,trace:true}),signal:ctrl.signal})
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
  }finally{clearTimeout(timer)}
}
const callRoom=(data,silent)=>send('room',data,silent)
const callGame=(data,silent)=>send('game',data,silent)
async function ensureOpenid(){
  if(!state.openid)state.openid=(await callRoom({action:'whoami'},true)).openid
  return state.openid
}
module.exports={state,getProfile,setProfile,callRoom,callGame,ensureOpenid,initCloud:ensureOpenid,watchGameView:()=>null}
