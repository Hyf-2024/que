// 各页面的模拟数据（仅本地预览用）
function makeGame(mode, phase, washizu=false) {
  const MJ = require('miniprogram/utils/mahjong.js')
  const n = mode === 2 ? 2 : mode === 3 ? 3 : 4
  let seed = 5381
  const wall = MJ.buildWall(mode, true, () => (seed = seed * 16807 % 2147483647) / 2147483647)
  const names = ['我', '右家', '对家', '左家']
  const players = []
  for (let s = 0; s < n; s++) {
    const hand = wall.splice(0, mode === 2 ? 13 : (s === 0 ? 14 : 13)).map(t => ({ id: t.id, t: t.t, red: t.red }))
    const discards = []
    for (let i = 0; i < (s === 0 ? 5 : s === 1 ? 3 : 7); i++) { const t = wall.shift(); discards.push({ t: t.t, red: t.red, riichi: i === 0 && s === 2 }) }
    players.push({
      seat: s, nickname: names[s] + (s ? s : ''), score: 25000 - s * 1200, handCount: hand.length,
      melds: mode === 2 ? [] : s === 1 ? [{ type: 'pon', tiles: [{ t: 5 }, { t: 5 }, { t: 5 }], from: 0 }, { type: 'chi', tiles: [{ t: 20 }, { t: 21 }, { t: 22 }], from: 3 }]
        : (s === 3 ? [{ type: 'kan', tiles: [{ t: 30 }, { t: 30 }, { t: 30 }, { t: 30 }], from: 2 }] : []),
      discards, riichi: s === 2, buildDone: true, furiten: false,
      hand, pool: [], queue: mode === 2 ? wall.splice(0, 21).map(t => ({ id: t.id, t: t.t, red: t.red })) : [],
      jikaze: s, canRiichi: mode !== 2 && s === 0, tsumo: null, ankan: [], kakan: [], options: null, passed: false,
      drawnId: mode === 2 ? null : hand[hand.length - 1].id
    })
  }
  const g = {
    roomId: 'r1', mode, status: 'playing', phase, round: { bakaze: 0, kyoku: 1, honba: 0, riichiSticks: 1 },
    dealer: 0, turn: 0, wallCount: 50, autoDeadline: Date.now() + 5000, doraIndicators: [12], minHan: 1, settings: {}, meSeat: 0,
    lastDiscard: { seat: 1, tile: { t: 9, id: 999 } }, discardCount: 3, result: null,
    log: [], players
  }
  if (phase === 'call') {
    g.callDiscard = g.lastDiscard
    g.players[0].options = { ron: true, pon: true, chi: [[9, 10, 11]] }
    g.players[0].hand[0].t = 10; g.players[0].hand[1].t = 11
  }
  if (phase === 'build') {
    g.players[1].buildDone = false
    g.minHan=5
    g.players.forEach(p=>{p.discards=[];p.hand=[]})
    g.players[0].pool = MJ.buildWall(2, true, () => (seed = seed * 16807 % 2147483647) / 2147483647).slice(0, 34).map(t => ({ id: t.id, t: t.t, red: t.red }))
    g.players[0].buildDone = false
    g.buildDeadline = Date.now() + 170000
  }
  if (phase === 'end') {
    g.result = { type: 'ron', winnerSeat: 1, fromSeat: 0, tile: 9, han: 3, fu: 40, label: '', yaku: [{ name: '立直', han: 1 }, { name: '一发', han: 1 }, { name: '宝牌', han: 1 }], deltas: { 0: -5200, 1: 5200, 2: 0, 3: 0 } }
    g.result.reveal = {
      hand:[0,1,2,3,4,5,11,12,13,23,24,25,9].map(t=>({t,red:t===4})),
      win:{t:9},melds:[],dora:[19],ura:[26]
    }
    g.result.hands=g.players.map((p,i)=>({seat:i,hand:i===1?g.result.reveal.hand:Array.from({length:13},(_,j)=>({t:(j+6*i)%34})),melds:[]}))
    g.players[1].score = 30200; g.players[0].score = 19800
  }
  if (mode === 4 && phase === 'play') {
    const p=players[0]
    p.hand=[0,1,2,3,4,5,10,11,12,21,22,31,31,33].map((t,id)=>({id,t,red:t===4}))
    p.drawnId=13
    players[1].discards[1]={t:33}
    players[1].discards[2]={t:9}
    g.recentSeat=1
  }
  for (const p of players) {
    p.handCount -= 3 * p.melds.length
    p.hand.sort((a, b) => Number(a.id === p.drawnId) - Number(b.id === p.drawnId) || a.t - b.t)
  }
  if(washizu && mode===4) {
    g.settings.washizu=true
    g.version=0
    g.moveVersion=0
    const bag=MJ.buildWall(4,true,()=> (seed=seed*16807%2147483647)/2147483647)
    for(const p of players) {
      const tiles=bag.splice(0,p.handCount).map(t=>({...t,hidden:t.id%4===1}))
      if(p.seat===0){
        p.hand=tiles
        p.drawnId=tiles[tiles.length-1].id
        p.canRiichi=false
      } else {
        p.visibleHand=tiles.map(t=>t.hidden?null:{t:t.t,red:t.red})
        delete p.hand
        delete p.drawnId
      }
    }
  }
  return g
}

function makeRoom(mode, playing) {
  const players = []
  for (let s = 0; s < (playing ? mode : Math.min(2, mode)); s++) players.push({ openid: s ? 'u' + s : 'u0', nickname: ['我', '小野', '阿福', '雀圣'][s], seat: s, ready: s !== 0 })
  return {
    roomId: 'r1', roomNo: '385721', mode, status: playing ? 'playing' : 'waiting', ownerOpenid: 'u0',
    settings: { rounds: 'east', initialPoints: 25000, returnPoints: 30000, uma: '5-10', fantaan: true, redFives: true, thinkTime: 5, minHan: 1, buildTime: 180 }, players
  }
}

module.exports = { makeGame, makeRoom }
