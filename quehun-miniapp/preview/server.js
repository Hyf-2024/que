// 本地预览用的静态服务器：node preview/server.js  →  http://localhost:8787/
const http = require('http')
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const {createCloudMock}=require('../tests/helpers/mock-cloud')
const local=createCloudMock()
local.restore()
let port=Number(process.env.PORT||8787)
const types = { '.mp3':'audio/mpeg', '.wav':'audio/wav', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' }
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
  const {name,data,session}=JSON.parse(raw)
  if(!/^[a-f0-9-]{36}$/.test(session) || !['room','game'].includes(name))throw Error()
  const id='local_'+session
  const result=await (name==='game'?local.callAs:local.callRoomAs)(id,data)
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
  res.end(JSON.stringify({result}))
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
