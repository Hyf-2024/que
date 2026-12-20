const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const fs = require('fs')

const S = require(path.join(__dirname, '..', 'miniprogram', 'utils', 'settings.js'))

test('默认设置：四人无番缚，十七步默认满贯缚', () => {
  assert.equal(S.defaultsFor(4).minHan, 0)
  assert.equal(S.defaultsFor(3).minHan, 0)
  assert.equal(S.defaultsFor(2).minHan, 5)
  assert.equal(S.defaultsFor(2).buildTime, 180)
})

test('番缚文案：普通模式 0-4，十七步含满贯/役满', () => {
  assert.equal(S.minHanLabel(0, 4), '无番缚')
  assert.equal(S.minHanLabel(3, 4), '3 番缚')
  assert.equal(S.minHanLabel(5, 2), '满贯缚')
  assert.equal(S.minHanLabel(13, 2), '役满缚')
  // 越界值回退到无番缚，不抛异常
  assert.equal(S.minHanLabel(99, 4), '无番缚')
})

test('房间规则摘要包含番缚与关键项', () => {
  const labels = S.settingsLabels(S.defaultsFor(4), 4).map(x => x.label)
  for (const key of ['对局长度', '起始点数', '返点', '顺位马点', '食断', '红宝牌', '思考时间', '番缚']) {
    assert.ok(labels.includes(key), '缺少设置项：' + key)
  }
  const labels2 = S.settingsLabels(S.defaultsFor(2), 2).map(x => x.label)
  assert.ok(labels2.includes('组牌时间'))
})

test('模式名称齐全', () => {
  assert.equal(S.MODE_LABEL[2], '双人 · 十七步')
  assert.ok(S.MODE_LABEL[3].includes('三'))
  assert.ok(S.MODE_LABEL[4].includes('四'))
})
