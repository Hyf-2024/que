// 每段末尾 m/p/s/z 对应万、筒、条、字。空格保留面子分组。
const common = '123m 456m 345p 678s 55p'
const examples = {
  riichi: common, tsumo: common, ippatsu: common, doubleRiichi: common,
  pinfu: '123m 345p 678s 55p 45m 6m', tanyao: '234m 345p 678s 456s 66p',
  ipeiko: '234m 234m 567s 789p 11z', yakuhai: '555z 123m 345p 678s 22p',
  rinshan: '1111m 345p 678s 22p 45m 6m', chankan: '123m 234p 456s 55s 67m 8m',
  houtei: common, houteiRon: common, chiitoi: '11m 33m 44p 66p 22s 99s 55z',
  toitoi: '222m 666p 777s 555z 11p', sanankou: '333m 666p 888s 456s 11z',
  sangantsu: '2222m 4444p 6666s 345p 11z', sanshokuKouko: '333m 333p 333s 456s 22z',
  sanshoku: '345m 345p 345s 678s 44z', ittatsu: '123m 456m 789m 234s 99p',
  chantai: '123m 789p 111s 555z 11z', shousangen: '555z 666z 77z 123m 345p',
  honroutou: '111m 999p 111s 555z 22z', honitsu: '123p 456p 789p 555z 66z',
  junchan: '123m 789p 111s 789s 99m', ryanpeiko: '234m 234m 678s 678s 55p',
  chinitsu: '123m 234m 567m 789m 55m', kokushi: '19m 19p 19s 1234567z 1z',
  suuankou: '222m 444p 666s 777z 1z 1z', daisangen: '555z 666z 777z 456s 22p',
  tsuuiisou: '111z 222z 555z 666z 77z', ryuuiisou: '234s 234s 666s 888s 66z',
  chinroutou: '111m 999m 111s 999p 11p', suukantsu: '1111m 3333p 6666s 7777z 22p',
  chuuren: '111m 2345678m 999m 5m', tenhou: common, chihou: common, renhou: common,
  ryuukyokuMangan: '19m 91p 19s 1234567z'
}
const scores = {
  mangan: '5 番', haneman: '6–7 番', baiman: '8–10 番', sanbaiman: '11–12 番',
  yakumanScore: '役满', doubleYakuman: '13 番以上'
}
function groups(id) {
  return (examples[id] || '').split(' ').filter(Boolean).map(s => {
    const start = 'mpsz'.indexOf(s.slice(-1)) * 9
    return s.slice(0, -1).split('').map(n => start + Number(n) - 1)
  })
}
module.exports = { groups, scores }
