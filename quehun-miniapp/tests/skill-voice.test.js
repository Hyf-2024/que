const test=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')

test('五个 MP3 包排除废弃技能句，逐文件检查 ID3、MPEG 2 Layer III 单声道和完整帧',()=>{
  for(const id of ['solo','table','lark','jade','pine']){
    const dir=path.join(__dirname,'../miniprogram/voice',id)
    const ids=Array.from({length:41},(_,i)=>i)
    if(id==='table')ids.push(45,46,47,48)
    assert.equal(fs.readdirSync(dir).length,ids.length)
    for(const index of ids){
      const b=fs.readFileSync(path.join(dir,index+'.mp3'))
      assert.equal(b.toString('ascii',0,3),'ID3')
      let pos=10+b.subarray(6,10).reduce((v,x)=>128*v+x,0), frames=0
      while(pos<b.length){
        assert.equal(b.readUInt16BE(pos)&0xfffe,0xfff2)
        assert.equal((b[pos+2]>>2)&3,2) // 16 kHz
        assert.equal(b[pos+3]>>6,3)
        const kbps=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160][b[pos+2]>>4]
        assert(kbps>0)
        pos+=Math.floor(72000*kbps/16000)+((b[pos+2]>>1)&1)
        frames++
      }
      assert.equal(pos,b.length)
      assert(frames>8 && frames<38)
    }
  }
})

test('新旧技能不触发旧语音，变化句轮替、失败回退、快速下一局和立即静音',t=>{
  const heard=[]
  let playing=null
  global.wx={getStorageSync:()=>null,setStorageSync(){},createInnerAudioContext:()=>({
    onEnded(fn){this.done=fn},onError(fn){this.fail=fn},
    play(){assert.equal(playing,null);playing=this;heard.push(this.src)},
    destroy(){playing=null}
  })}
  const file=require.resolve('../miniprogram/utils/feedback')
  const f=require(file)
  t.after(()=>{f.stopVoice();delete global.wx;delete require.cache[file]})
  let g={roomId:'room',log:[]}
  function say(e){
    const next={...g,log:g.log.concat({seq:g.log.length+1,...e})}
    f.report(g,next)
    f.report(next,next)
    g=next
  }
  assert.equal(f.prefs.speaker,'solo')
  say({type:'discard',tile:7})
  assert.equal(heard.pop(),'voice/solo/7.mp3')
  playing.done()
  f.chooseVoice('table')
  for(const skill of ['reach','wind','ambush','shield','scout','reforge','rollback','pact','lock','rescue']){
    say({type:'skill',skill})
  }
  assert.deepEqual(heard,[])
  say({type:'call',kind:'pon'})
  say({type:'call',kind:'pon'})
  assert.equal(heard.at(-1),'voice/table/35.mp3')
  playing.done()
  assert.equal(heard.at(-1),'voice/table/45.mp3')
  playing.fail()
  assert.equal(heard.at(-1),'voice/table/35.mp3')
  playing.fail()
  assert.equal(heard.at(-1),'voice/35.wav')
  playing.done()
  say({type:'ron'})
  say({type:'deal'})
  assert.equal(playing.src,'voice/table/38.mp3')
  playing.done()
  say({type:'ron'})
  assert.equal(playing.src,'voice/table/47.mp3')
  say({type:'discard',tile:9})
  f.toggle('voice')
  assert.equal(playing,null)
  say({type:'skill',skill:'wind'})
  assert.equal(playing,null)
  f.chooseVoice('classic')
  say({type:'skill',skill:'reach'})
  assert.equal(playing,null)
})

test('切换不改变静音偏好，试听被替换后迟到的事件不能影响新播放器，拔北缺失回退一次',t=>{
  let storage={voice:false,sound:false},player=null
  global.wx={getStorageSync:()=>storage,setStorageSync:(k,v)=>{storage={...v}},createInnerAudioContext:()=>({
    onEnded(fn){this.end=fn},onError(fn){this.fail=fn},
    play(){assert(!player);player=this},destroy(){if(player===this)player=null}
  })}
  const file=require.resolve('../miniprogram/utils/feedback')
  delete require.cache[file]
  const f=require(file)
  t.after(()=>{f.stopVoice();delete global.wx;delete require.cache[file]})
  for(const id of ['lark','jade','pine']){
    f.chooseVoice(id)
    assert.deepEqual([storage.speaker,storage.voice,storage.sound],[id,false,false])
    f.audition(id)
    const old=player
    assert.equal(player.src,'voice/'+id+'/6.mp3')
    f.audition('solo')
    old.fail();old.end()
    assert.equal(player.src,'voice/solo/6.mp3')
    f.stopVoice()
  }
  f.toggle('voice')
  f.report({roomId:'s',log:[]},{roomId:'s',log:[{type:'north',seq:1}]})
  assert.equal(player.src,'voice/pine/40.mp3')
  player.fail()
  assert.equal(player.src,'voice/soft/40.wav')
  player.fail()
  assert.equal(player,null)
})
