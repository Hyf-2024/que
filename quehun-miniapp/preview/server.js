// 本地预览用的静态服务器：node preview/server.js  →  http://localhost:8787/
const http = require('http')
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const {createCloudMock}=require('../tests/helpers/mock-cloud')
// 本机标签页的 session 是私有值。房主、座位和重连只使用本进程内稳定的公开编号。
const {randomBytes,createHmac}=require('node:crypto')
const localKey=randomBytes(32)
const local=createCloudMock()
local.restore()
let port=Number(process.env.PORT||8787)
const types = { '.mp3':'audio/mpeg', '.wav':'audio/wav', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' }
// 只在本地练习桌跳过开局几手。每家摸切、放弃响应，上家第二摸实际发动强锁。
function startRescuePractice(g,id){
  const E=local.simulation
  if(!g?.settings.skill || !g.settings.rescue || g.players[0].openid!==id ||
    !g.players.slice(1).every(p=>p.isBot) || g.version!==0 || g.discardCount)return
  for(let i=0;i<8;i++){
    const p=g.players[g.turn]
    const lock=p.seat===3 && p.magic.draws===2
    if(lock && !E.useSkill(g,p,{id:'lock',target:0}))return
    if(E.applyDiscard(g,p.seat,p.drawnId,false) || g.phase==='end')return
    if(g.phase==='call'){
      if(g.callWindow.abortReason)return
      E.advanceTurn(g)
    }
    if(lock){
      E.maybeAutoAct(g)
      return E.publicView(g,id)
    }
  }
}
// 本机单人试玩，身份由独立标签页隔离，拒绝跨站请求。云函数只返回本人视图。
async function play(req,res){
  if(req.method!=='POST' || req.headers.origin!=='http://'+req.headers.host ||
     !['localhost:'+port,'127.0.0.1:'+port].includes(req.headers.host)){
    res.writeHead(403).end();return
  }
  let raw=''
  req.setEncoding('utf8')
  for await(const chunk of req){
    raw+=chunk
    if(raw.length>16384){res.writeHead(413).end();return}
  }
  const {name,data,session,practice}=JSON.parse(raw)
  if(!/^[a-f0-9-]{36}$/.test(session) || !['room','game'].includes(name))throw Error()
  const id='local_'+createHmac('sha256',localKey).update(session).digest('hex')
  const fresh=!!practice && name==='game' && data.action==='init' && !local.docs.has('g_'+data.roomId)
  const result=await (name==='game'?local.callAs:local.callRoomAs)(id,data)
  if(fresh && !result.code){
    const key='g_'+data.roomId
    const g=structuredClone(local.docs.get(key))
    const view=practice==='rescue'?startRescuePractice(g,id):require('./practice').prepare(local.simulation,g,id,practice)
    if(view){
      local.docs.set(key,g)
      result.data=view
    }
  }
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
  res.end(JSON.stringify({result,openid:id}))
}
const server=http.createServer((req, res) => {
  if(req.url==='/play')return play(req,res).catch(()=>res.writeHead(400).end())
  let p
  try{ p=decodeURIComponent(req.url.split('?')[0]) }catch(_){return res.writeHead(400).end()}
  if (p === '/') p = '/preview/index.html'
  const file=path.join(root,p)
  if (p.includes('\0') || !file.startsWith(root+path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
  fs.createReadStream(file).pipe(res)
})
server.listen(port,'127.0.0.1',()=>{
  port=server.address().port
  const url='http://127.0.0.1:'+port+'/#skill'
  console.log('试玩 '+url+'   Ctrl+C 关闭本地服务')
  if(process.argv.includes('--open-skill') && process.platform==='win32'){
    require('node:child_process').execFile('explorer.exe',[url])
  }
})
