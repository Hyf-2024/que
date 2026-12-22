// 日麻番型数据（含番数、成立条件与鸣牌限制）
// han: 门清番数；hanOpen: 副露时的番数（0 表示鸣牌后不成立）

const YAKU = [
  // ---------- 一番 ----------
  { id: 'riichi', name: '立直', type: 'yaku', han: 1, hanOpen: 0,
    cond: '门前清状态下支付 1000 点立直棒后宣告，和牌时成立',
    desc: '宣告后不能换牌，只能摸切或和牌；立直后可叠加一发、里宝牌等加成。' },
  { id: 'tsumo', name: '门前清自摸和', type: 'yaku', han: 1, hanOpen: 0,
    cond: '门清状态下自摸和牌',
    desc: '区别于他人放铳的荣和，自摸必须保持门前清。' },
  { id: 'ippatsu', name: '一发', type: 'yaku', han: 1, hanOpen: 0,
    cond: '立直后第一次摸牌即自摸，或立直后一圈内荣和',
    desc: '立直后若有人吃、碰、杠（含自己），一发即消失。' },
  { id: 'pinfu', name: '平和', type: 'yaku', han: 1, hanOpen: 0,
    cond: '四组顺子、雀头非役牌、听牌形为两面',
    desc: '常见于速攻型牌型，注意雀头不能是役牌。' },
  { id: 'tanyao', name: '断幺九', type: 'yaku', han: 1, hanOpen: 1,
    cond: '手牌中没有一、九及字牌',
    desc: '食断规则下可鸣牌成立；无食断规则时需门清。' },
  { id: 'ipeiko', name: '一盃口', type: 'yaku', han: 1, hanOpen: 0,
    cond: '两组同花色且数字相同的顺子',
    desc: '例：123 万 + 123 万。两组以上可升级为二杯口。' },
  { id: 'yakuhai', name: '役牌', type: 'yaku', han: 1, hanOpen: 1,
    cond: '场风、自风或三元牌（白、发、中）的刻子或杠',
    desc: '场风牌、自风牌、三元牌各计 1 番，可同时叠加。' },
  { id: 'rinshan', name: '岭上开花', type: 'yaku', han: 1, hanOpen: 1,
    cond: '杠后以岭上牌和牌',
    desc: '补杠后摸到的岭上牌直接和牌即成立，可与抢杠、海底等复合。' },
  { id: 'chankan', name: '抢杠', type: 'yaku', han: 1, hanOpen: 1,
    cond: '他人加杠时，和那张被加杠的牌',
    desc: '仅针对加杠；大明杠不可抢。' },
  { id: 'houtei', name: '海底摸月', type: 'yaku', han: 1, hanOpen: 1,
    cond: '牌山最后一张牌自摸和牌' },
  { id: 'houteiRon', name: '河底捞鱼', type: 'yaku', han: 1, hanOpen: 1,
    cond: '牌山最后一张牌被打出时荣和' },

  // ---------- 二番 ----------
  { id: 'doubleRiichi', name: '两立直', type: 'yaku', han: 2, hanOpen: 0,
    cond: '未经过任何鸣牌，第一次摸牌即立直',
    desc: '又称双立直，实质是立直的加强版，可与一发、里宝牌复合。' },
  { id: 'chiitoi', name: '七对子', type: 'yaku', han: 2, hanOpen: 0,
    cond: '七组对子',
    desc: '不能与一盃口复合；四张相同牌如何处理需按具体规则确认。' },
  { id: 'toitoi', name: '对对和', type: 'yaku', han: 2, hanOpen: 2,
    cond: '四组刻子或杠，加一对雀头',
    desc: '全部由刻子/杠组成，与三暗刻、役牌等极易复合。' },
  { id: 'sanankou', name: '三暗刻', type: 'yaku', han: 2, hanOpen: 2,
    cond: '三组暗刻',
    desc: '暗刻指未经鸣牌获得的刻子。' },
  { id: 'sangantsu', name: '三杠子', type: 'yaku', han: 2, hanOpen: 2,
    cond: '三组杠子' },
  { id: 'sanshokuKouko', name: '三色同刻', type: 'yaku', han: 2, hanOpen: 2,
    cond: '万、筒、条三种花色中相同数字的刻子',
    desc: '例：111 万 + 111 筒 + 111 条。' },
  { id: 'sanshoku', name: '三色同顺', type: 'yaku', han: 2, hanOpen: 1,
    cond: '万、筒、条三种花色中相同数字的顺子',
    desc: '例：123 万 + 123 筒 + 123 条。' },
  { id: 'ittatsu', name: '一气通贯', type: 'yaku', han: 2, hanOpen: 1,
    cond: '同一花色集齐 123、456、789 三组顺子' },
  { id: 'chantai', name: '混全带幺九', type: 'yaku', han: 2, hanOpen: 1,
    cond: '每组面子与雀头都含幺九或字牌，且手中含字牌',
    desc: '与纯全带幺九的区别在于是否含字牌。' },
  { id: 'shousangen', name: '小三元', type: 'yaku', han: 2, hanOpen: 2,
    cond: '白、发、中中两组刻子加一组雀头' },
  { id: 'honroutou', name: '混老头', type: 'yaku', han: 2, hanOpen: 2,
    cond: '全部由幺九数牌刻子与字牌刻子组成',
    desc: '必然复合对对和与混一色，实际结算番数更高。' },

  // ---------- 三番 ----------
  { id: 'honitsu', name: '混一色', type: 'yaku', han: 3, hanOpen: 2,
    cond: '手牌只含一种花色数牌加字牌' },
  { id: 'junchan', name: '纯全带幺九', type: 'yaku', han: 3, hanOpen: 2,
    cond: '每组面子与雀头都含幺九数牌，且不含字牌' },
  { id: 'ryanpeiko', name: '二杯口', type: 'yaku', han: 3, hanOpen: 0,
    cond: '两组一盃口，即四组顺子两两相同',
    desc: '门清限定，例：123 万 123 万 456 筒 456 筒。' },

  // ---------- 六番 ----------
  { id: 'chinitsu', name: '清一色', type: 'yaku', han: 6, hanOpen: 5,
    cond: '手牌只含一种花色数牌，不含字牌' },

  // ---------- 役满 ----------
  { id: 'kokushi', name: '国士无双', type: 'yakuman', han: 13, hanOpen: 0,
    cond: '全部幺九牌各一张，加其中任意一对' },
  { id: 'suuankou', name: '四暗刻', type: 'yakuman', han: 13, hanOpen: 0,
    cond: '四组暗刻' },
  { id: 'daisangen', name: '大三元', type: 'yakuman', han: 13, hanOpen: 13,
    cond: '白、发、中三组刻子' },
  { id: 'tsuuiisou', name: '字一色', type: 'yakuman', han: 13, hanOpen: 13,
    cond: '手牌全部由字牌组成' },
  { id: 'ryuuiisou', name: '绿一色', type: 'yakuman', han: 13, hanOpen: 13,
    cond: '手牌全部由绿牌组成（23468 条 + 发）' },
  { id: 'chinroutou', name: '清老头', type: 'yakuman', han: 13, hanOpen: 13,
    cond: '全部由幺九数牌刻子组成，不含字牌' },
  { id: 'suukantsu', name: '四杠子', type: 'yakuman', han: 13, hanOpen: 13,
    cond: '四组杠子' },
  { id: 'chuuren', name: '九莲宝灯', type: 'yakuman', han: 13, hanOpen: 0,
    cond: '同一花色的 1112345678999 加其中任意一张' },
  { id: 'tenhou', name: '天和', type: 'yakuman', han: 13, hanOpen: 0,
    cond: '庄家起手配牌即和牌' },
  { id: 'chihou', name: '地和', type: 'yakuman', han: 13, hanOpen: 0,
    cond: '子家第一次摸牌即和牌' },
  { id: 'renhou', name: '人和', type: 'yakuman', han: 13, hanOpen: 13,
    cond: '子家在第一次摸牌前荣和',
    desc: '并非所有规则都采用，部分规则计为满贯，开局前需确认。' },

  // ---------- 计分体系 ----------
  { id: 'mangan', name: '满贯', type: 'score', hanText: '满贯',
    cond: '非役满牌型中，累计番数与符数达到满贯线（常见为 4 番 40 符或 5 番以上）',
    desc: '点数：亲家 12000 点；子家荣和 8000 点，自摸 2000/4000 点。' },
  { id: 'haneman', name: '跳满', type: 'score', hanText: '跳满（6-7 番）',
    cond: '6-7 番',
    desc: '点数：亲家 18000 点；子家 12000 点。' },
  { id: 'baiman', name: '倍满', type: 'score', hanText: '倍满（8-10 番）',
    cond: '8-10 番',
    desc: '点数：亲家 24000 点；子家 16000 点。' },
  { id: 'sanbaiman', name: '三倍满', type: 'score', hanText: '三倍满（11-12 番）',
    cond: '11-12 番',
    desc: '点数：亲家 36000 点；子家 24000 点。' },
  { id: 'yakumanScore', name: '役满', type: 'score', hanText: '役满',
    cond: '达成任一役满牌型',
    desc: '点数：亲家 48000 点；子家 32000 点。' },
  { id: 'doubleYakuman', name: '累计役满', type: 'score', hanText: '累计役满（数倍满）',
    cond: '非役满牌型累计达 13 番以上，按规则可计为双倍役满',
    desc: '是否采用累计役满、以及倍数如何计算，各平台规则不同，需在对局设置中确认。' },
  { id: 'ryuukyokuMangan', name: '流局满贯', type: 'score', hanText: '流局满贯',
    cond: '荒牌流局时自己的弃牌全部为幺九或字牌，且未被鸣走',
    desc: '图中为弃牌示例。此特殊规则仅供查询，当前好友房未启用。' }
]

function hanText(y) {
  if (y.type === 'yakuman') return '役满'
  if (y.type === 'score') return y.hanText || ''
  if (y.hanOpen === 0) return y.han + '番（门清）'
  if (y.hanOpen === y.han) return y.han + '番'
  return y.han + '番（副露' + y.hanOpen + '番）'
}

// 按番数筛选：'all' | '1' | '2' | '3' | '6' | 'yakuman' | 'score'
function matchesFilter(y, filter) {
  if (filter === 'all') return true
  if (filter === 'yakuman') return y.type === 'yakuman'
  if (filter === 'score') return y.type === 'score'
  if (y.type !== 'yaku') return false
  return String(y.han) === filter
}

module.exports = { YAKU, hanText, matchesFilter }
