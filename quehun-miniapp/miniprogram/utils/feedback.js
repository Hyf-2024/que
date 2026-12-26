// 短音直接合成，首次触摸后启用。设备不支持时保留视觉反馈。
const key = 'que_table_v1'
const prefs = { speaker:'solo', voice:true, sound: true, buzz: true, motion: true, sort: true, theme: 0 }
try { Object.assign(prefs, wx.getStorageSync(key) || {}) } catch (_) {}
let audio = null
const sounds = {}
function toggle(name) {
  prefs[name] = name === 'theme' ? (prefs.theme+1)%3 : !prefs[name]
  try { wx.setStorageSync(key, prefs) } catch (_) {}
  if (name === 'sound' && prefs.sound) unlock()
  if(name==='voice' && !prefs.voice)stopVoice()
}
function unlock() {
  if (!prefs.sound) return
  try {
    if (!audio) {
      if (wx.createWebAudioContext) audio = wx.createWebAudioContext()
      else if (typeof AudioContext !== 'undefined') audio = new AudioContext()
    }
    if (audio && audio.state === 'suspended') Promise.resolve(audio.resume()).catch(()=>{})
  } catch (_) {}
}
function cue(name, buzz = false) {
  if (buzz && prefs.buzz) {
    try { if (wx.vibrateShort) wx.vibrateShort({ type: 'light' }) } catch (_) {}
  }
  if (!prefs.sound || !audio) return
  try {
    if (!sounds[name]) {
      const notes = { draw:[690], drop:[490], call:[580,870], riichi:[440,660,880],
        chi:[587,784], pon:[392,523], kan:[330,494,659],
        ron:[392,523,659,784], tsumo:[523,659,784,1046], tick:[920], end:[490,330] }[name] || [440]
      const hit = name === 'draw' || name === 'drop'
      const rate = audio.sampleRate || 44100
      const length = Math.floor(rate * (hit ? .075 : .11))
      const buffer = audio.createBuffer(1, length*notes.length, rate)
      const out = buffer.getChannelData(0)
      notes.forEach((hz,i) => {
        for (let j=0;j<length;j++) {
          const phase = 2*Math.PI*hz*j/rate
          const body = hit ? Math.sin(phase)+.45*Math.sin(2.84*phase)+.25*(Math.random()-.5) : Math.sin(phase)
          out[i*length+j] = .16*body*Math.min(1,j/32)*Math.exp(-7*j/length)
        }
      })
      sounds[name] = buffer
    }
    const source = audio.createBufferSource()
    source.buffer = sounds[name]
    source.connect(audio.destination)
    source.start(0)
  } catch (_) {}
}
// 报牌按云端已确认的动作顺序播放，快速连续鸣牌只保留最近几条。
const voices={lark:'晴声 · 清亮女声',jade:'晚晴 · 柔和女声',pine:'松声 · 醇厚男声',solo:'牌友 · 清朗男声',table:'牌友 · 轻快合报',soft:'温柔女声',deep:'沉稳男声',classic:'原版报牌'}
if(!Object.hasOwnProperty.call(voices,prefs.speaker))prefs.speaker='solo'
function chooseVoice(id){
  if(!Object.hasOwnProperty.call(voices,id))return
  stopVoice()
  prefs.speaker=id
  try{wx.setStorageSync(key,prefs)}catch(_){}
}
function audition(id){
  if(!Object.hasOwnProperty.call(voices,id))return
  stopVoice()
  for(const index of [6,35,39])queue.push({id,index,preview:true})
  playNext()
}
const alternatives={35:45,36:46,38:47,39:48}
const variants={}
const words={chi:34,pon:35,kan:36,riichi:37,ron:38,tsumo:39,north:40}
let player=null, timeout=null
const queue=[]
function stopVoice(){
  queue.length=0
  clearTimeout(timeout)
  const old=player
  player=null
  try{if(old)old.destroy()}catch(_){}
}
function voicePath(id,index){
  const suffix=['classic','soft','deep'].includes(id)?'.wav':'.mp3'
  return 'voice/'+(id==='classic'?'':id+'/')+index+suffix
}
function playNext(){
  if(player || !queue.length)return
  const {id,index,preview,original}=queue.shift()
  if(!preview && !prefs.voice)return stopVoice()
  if(typeof wx==='undefined'||typeof wx.createInnerAudioContext!=='function'){queue.length=0;return}
  let ctx
  const done=()=>{
    if(player!==ctx)return
    clearTimeout(timeout)
    player=null
    try{ctx.destroy()}catch(_){}
    playNext()
  }
  try{
    ctx=player=wx.createInnerAudioContext()
    ctx.onEnded(done)
    ctx.onError(()=>{
      if(player===ctx && id!=='classic'){
        const fallback=original??index
        if(id==='table' && index!==fallback)queue.unshift({id,index:fallback,preview})
        else if(fallback<40 || fallback===40 && id!=='soft')queue.unshift({id:fallback===40?'soft':'classic',index:fallback,preview})
      }
      done()
    })
    ctx.src=voicePath(id,index)
    timeout=setTimeout(done,1600)
    ctx.play()
  }catch(_){stopVoice()}
}
function report(before,g){
  if(!prefs.voice || !before || !g.log || before.roomId!==g.roomId)return
  const old=before.log||[]
  const previous=old.length?old[old.length-1].seq||0:0
  for(const e of g.log){
    if(!e.seq || e.seq<=previous)continue
    if(e.type==='deal'){
      // 快速确认下一局时让正在播的短句自然收尾，只保留尚未播出的和牌。
      for(let i=queue.length-1;i>=0;i--){
        if(![38,39].includes(queue[i].original))queue.splice(i,1)
      }
      continue
    }
    if(e.type==='skill')continue
    const id=e.type==='discard'?e.tile:words[e.type==='call'?e.kind:e.type]
    if(!Number.isInteger(id) || id<0 || id>=(prefs.speaker==='classic'?40:41))continue
    if(id===38 || id===39)queue.length=0
    let index=id
    if(prefs.speaker==='table' && alternatives[id]){
      if(variants[id])index=alternatives[id]
      variants[id]=!variants[id]
    }
    queue.push({id:prefs.speaker,index,original:id})
  }
  if(queue.length>3)queue.splice(0,queue.length-3)
  playNext()
}
module.exports = { prefs, toggle, unlock, cue, report, stopVoice, voices, voicePath, chooseVoice, audition }
