// 短音直接合成，首次触摸后启用。设备不支持时保留视觉反馈。
const key = 'que_table_v1'
const prefs = { sound: true, buzz: true, motion: !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches, sort: true, theme: 0 }
try { Object.assign(prefs, wx.getStorageSync(key) || {}) } catch (_) {}
let audio = null
const sounds = {}
function toggle(name) {
  prefs[name] = name === 'theme' ? (prefs.theme+1)%3 : !prefs[name]
  try { wx.setStorageSync(key, prefs) } catch (_) {}
  if (name === 'sound' && prefs.sound) unlock()
}
function unlock() {
  if (!prefs.sound) return
  try {
    if (!audio) {
      if (wx.createWebAudioContext) audio = wx.createWebAudioContext()
      else if (typeof AudioContext !== 'undefined') audio = new AudioContext()
    }
    if (audio && audio.state === 'suspended') audio.resume()?.catch(()=>{})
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
module.exports = { prefs, toggle, unlock, cue }
