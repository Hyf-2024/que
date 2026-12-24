// 随机机器人整局模拟：用内存数据库驱动 cloudfunctions/game，验证状态机不会卡死。
// 用法：
//   node scripts/sim-game.js [mode=4] [局数=3]
//   mode: 2 | 3 | 4 | washizu
//   AUTO_BUILD=1 时，十七步第二家走“超时自动组牌”分支
//
// 这是冒烟/回归脚本（含随机性，不计入 npm test 的确定性用例），
// 改完云函数裁决逻辑后建议四种模式各跑几局。

const path = require('path')
const { createCloudMock, findTenpaiIds } = require('../tests/helpers/mock-cloud')

const ROOT = path.join(__dirname, '..')
const MJ = require(path.join(ROOT, 'cloudfunctions', 'game', 'mahjong.js'))

const washizu = process.argv[2]==='washizu'
const mode = Number(process.argv[2]) || 4
const gamesRun = Number(process.argv[3]) || 3
const autoBuildTimeout = process.env.AUTO_BUILD === '1'
const pick = arr => arr[Math.floor(Math.random() * arr.length)]

async function playGame(mode) {
  const mock = createCloudMock()
  const { callAs, docs } = mock
  const roomId = 'sim' + Math.floor(Math.random() * 1e9)
  const n = mode === 2 ? 2 : mode === 3 ? 3 : 4
  const players = Array.from({ length: n }, (_, i) => ({ openid: 'u' + i, nickname: '玩家' + i }))
  mock.seedRoom(roomId, mode, players, {...require('../miniprogram/utils/settings').defaultsFor(mode),washizu,nuki:mode===3})
  let r = await callAs('u0', {
    action: 'init', roomId, mode, players, minHan: 0, settings: { redFives: true }
  })
  if (r.code !== 0) throw new Error('init 失败：' + r.msg)
  let g = r.data
  if (washizu && !g.settings.washizu) throw new Error('瓦西子未启用')
  let steps = 0
  const maxSteps = 8000

  const view = async seat => (await callAs('u' + seat, { action: 'get', roomId })).data
  const act = async (seat, data) => {
    const res = await callAs('u' + seat, Object.assign({ roomId }, data))
    if (res.code !== 0) {
      const cur = await view(seat)
      const mine = cur.players.find(p => p.seat === seat)
      console.error('DEBUG', JSON.stringify({
        seat, action: data.action, type: data.type,
        hand: mine.hand && mine.hand.map(t => t.t),
        queue: mine.queue && mine.queue.length,
        options: mine.options, last: cur.lastDiscard
      }))
      throw new Error(seat + ' ' + data.action + ' ' + (data.type || '') + ': ' + res.msg)
    }
    return res.data
  }

  while (g.status === 'playing' && steps++ < maxSteps) {
    if (g.phase === 'end') {
      if(g.result.hands?.length!==n || g.result.hands.some(p=>p.hand.some(t=>t.id!=null)))throw new Error('结算手牌错误')
      if(!g.replay || g.replay.filter(e=>['discard','riichi'].includes(e.kind)).length!==g.discardCount)throw new Error('牌谱弃牌数不一致')
      for (let seat = 0; seat < n; seat++) g = await act(seat, { action: 'next' })
      if (g.status === 'playing' && g.phase === 'end') throw new Error('全员确认后仍在结算')
      continue
    }

    // 仅加速模拟中的固定弃牌展示，不改变玩家决策和实际计时。
    const current=docs.get('g_'+roomId)
    if(current.callWindow?.showUntil){
      current.callWindow.showUntil=Date.now()-1
      g=await view(0)
      if(g.phase==='end')continue
    }
    let acted = false
    for (let seat = 0; seat < n && !acted; seat++) {
      g = await view(seat)
      if (g.phase === 'end') break
      const mine = g.players.find(p => p.seat === seat)

      if (g.phase === 'build') {
        if (mine.buildDone) continue
        if (seat === 1 && autoBuildTimeout) {
          const doc = [...docs.values()].find(x => x.roomId === roomId)
          doc.buildDeadline = Date.now() - 10000
          g = await view(seat)
          if (!g.players.find(p => p.seat === 1).buildDone) {
            throw new Error('超时自动组牌未生效')
          }
          acted = true
          break
        }
        const ids = findTenpaiIds(MJ, mine.pool)
        g = await act(seat, { action: 'build', tiles: ids })
        acted = true
        break
      }

      if (g.phase === 'call') {
        if (!mine.options || mine.passed) continue
        if (Math.random() < 0.35) {
          g = await act(seat, { action: 'pass' })
          acted = true
          break
        }
        const keys = Object.keys(mine.options).filter(k => k !== 'chi' || mine.options.chi.length)
        const type = pick(keys)
        const ld = g.callDiscard ? g.callDiscard.tile.t : g.lastDiscard.tile.t
        let extra = {}
        if (type === 'chi') {
          const pat = pick(mine.options.chi)
          const need = pat.filter(t => t !== ld)
          extra.ids = need.map(t => mine.hand.find(x => x.t === t).id)
        } else if (type === 'pon' || type === 'kan') {
          extra.ids = mine.hand.filter(x => x.t === ld)
            .slice(0, type === 'pon' ? 2 : 3).map(x => x.id)
        }
        g = await act(seat, Object.assign({ action: 'call', type }, extra))
        acted = true
        break
      }

      if (g.phase === 'play' && g.turn === seat) {
        if (mine.tsumo && Math.random() < 0.9) {
          g = await act(seat, { action: 'tsumo' })
          acted = true
          break
        }
        if (mine.ankan && mine.ankan.length && Math.random() < 0.3) {
          g = await act(seat, { action: 'ankan', tileType: pick(mine.ankan) })
          acted = true
          break
        }
        if (mine.kakan && mine.kakan.length && Math.random() < 0.3) {
          g = await act(seat, { action: 'kakan', meldIndex: pick(mine.kakan).meldIndex })
          acted = true
          break
        }
        if(mine.canNorth){g=await act(seat,{action:'north'});acted=true;break}
        const tile = g.mode === 2 ? pick(mine.queue) :
          mine.riichi && mine.drawnId != null ? mine.hand.find(t => t.id === mine.drawnId) : pick(mine.hand.filter(x=>!mine.forbidden?.includes(x.t)))
        const canRiichi = g.mode !== 2 && mine.canRiichi &&
          MJ.isTenpai(mine.hand.filter(x => x.id !== tile.id), mine.melds) && Math.random() < 0.7
        g = await act(seat, { action: 'discard', tileId: tile.id, riichi: !!canRiichi })
        acted = true
        break
      }
    }

    if (!acted && g.phase!=='end') {
      throw new Error('无人可行动 phase=' + g.phase + ' turn=' + g.turn + ' wall=' + g.wallCount)
    }
  }

  if (steps >= maxSteps) throw new Error('超过步数上限，可能状态机卡死')
  mock.restore()
  return g
}

;(async () => {
  const scores = []
  for (let i = 0; i < gamesRun; i++) {
    const g = await playGame(mode)
    scores.push(g.players.map(p => p.score).join('/'))
  }
  console.log(`MODE ${washizu?'washizu':mode} OK  ${gamesRun} 局最终分数：${scores.join('  |  ')}`)
})().catch(err => {
  console.error('SIM FAIL mode', mode, err)
  process.exit(1)
})
