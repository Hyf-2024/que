const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const fs = require('fs')

// 云函数不能 require 小程序目录，mahjong.js 是手工拷贝；
// 两份不一致会导致线上裁决与客户端判定分叉，这里强制同步。
test('mahjong.js 云函数副本与小程序副本完全一致（忽略换行符）', () => {
  const a = fs.readFileSync(path.join(__dirname, '..', 'miniprogram', 'utils', 'mahjong.js'), 'utf8')
    .replace(/\r\n/g, '\n').trim()
  const b = fs.readFileSync(path.join(__dirname, '..', 'cloudfunctions', 'game', 'mahjong.js'), 'utf8')
    .replace(/\r\n/g, '\n').trim()
  assert.equal(b, a, '请把 miniprogram/utils/mahjong.js 同步复制到 cloudfunctions/game/mahjong.js')
})

test('room 和 game 共用相同的空闲解散规则', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '..', 'cloudfunctions', name, 'idle.js'), 'utf8')
  assert.equal(read('room'), read('game'))
})

test('推荐算法和请求计时在各端保持同步',()=>{
  const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8').replace(/\r\n/g,'\n')
  assert.equal(read('cloudfunctions/game/suggest.js'),read('miniprogram/utils/suggest.js'))
  assert.equal(read('cloudfunctions/game/perf.js'),read('cloudfunctions/room/perf.js'))
})
