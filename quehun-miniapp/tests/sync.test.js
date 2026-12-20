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
