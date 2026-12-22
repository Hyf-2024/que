const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')

test('34 种牌和 6 种动作均有非静音的单声道 WAV',()=>{
  for(let i=0;i<40;i++){
    const data=fs.readFileSync(path.join(__dirname,'../miniprogram/voice',i+'.wav'))
    assert.equal(data.toString('ascii',0,4),'RIFF')
    assert.equal(data.toString('ascii',8,12),'WAVE')
    assert.equal(data.readUInt16LE(22),1)
    assert.equal(data.readUInt32LE(24),16000)
    assert.equal(data.readUInt32LE(40),data.length-44)
    assert.ok(data.length>7000 && data.length<48000 && data.subarray(44).some(x=>x!==0))
  }
})

test('同一动作只播一次，连续出牌和吃碰顺序正确，关闭语音立即清空并持久化',t=>{
  const storage={},heard=[]
  let end,destroyed=0
  global.wx={
    setStorageSync(k,v){storage[k]={...v}}, getStorageSync(k){return storage[k]},
    createInnerAudioContext(){return {onEnded(f){end=f},onError(){},play(){heard.push(this.src)},destroy(){destroyed++}}}
  }
  const file=require.resolve('../miniprogram/utils/feedback')
  const f=require(file)
  t.after(()=>{f.stopVoice();delete global.wx;delete require.cache[file]})
  const before={roomId:'r',log:[]}
  const discard={...before,log:[{type:'discard',tile:7,seq:1}]}
  const call={...before,log:discard.log.concat({type:'call',kind:'chi',seq:2},{type:'call',kind:'pon',seq:3})}
  f.report(before,discard)
  f.report(discard,discard)
  f.report(discard,call)
  end();end()
  assert.deepEqual(heard,['voice/7.wav','voice/34.wav','voice/35.wav'])
  f.toggle('voice')
  assert.equal(destroyed,3)
  f.report(before,discard)
  assert.equal(heard.length,3)
  delete require.cache[file]
  assert.equal(require(file).prefs.voice,false)
})
