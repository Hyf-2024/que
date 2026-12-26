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
  f.chooseVoice('classic')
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

test('两套新报牌各含 41 条单声道录音，试听不会修改全局开关',t=>{
  const heard=[],storage={}
  const file=require.resolve('../miniprogram/utils/feedback')
  delete require.cache[file]
  global.wx={getStorageSync:()=>({voice:false}),setStorageSync:(k,v)=>Object.assign(storage,v),
    createInnerAudioContext:()=>({onEnded(fn){this.done=fn},onError(){},play(){heard.push(this.src);this.done()},destroy(){}})}
  const f=require(file)
  t.after(()=>{f.stopVoice();delete global.wx;delete require.cache[file]})
  for(const id of ['soft','deep']){
    for(let i=0;i<41;i++){
      const d=fs.readFileSync(path.join(__dirname,'../miniprogram/voice',id,i+'.wav'))
      assert.equal(d.readUInt16LE(22),1)
      assert.equal(d.readUInt32LE(24),16000)
      assert.equal(d.readUInt32LE(40),d.length-44)
      assert.ok(d.length>7000 && d.length<40000 && d.subarray(44).some(x=>x!==0))
    }
    f.audition(id)
    assert.deepEqual(heard.slice(-3),[6,35,39].map(i=>'voice/'+id+'/'+i+'.wav'))
    assert.equal(f.prefs.voice,false)
  }
  f.chooseVoice('deep')
  assert.equal(storage.speaker,'deep')
  assert.equal(storage.voice,false)
  f.toggle('voice')
  f.report({roomId:'a',log:[]},{roomId:'a',log:[{type:'north',seq:1}]})
  assert.equal(heard.at(-1),'voice/deep/40.wav')
})
