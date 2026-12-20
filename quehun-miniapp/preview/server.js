// 本地预览用的静态服务器：node preview/server.js  →  http://localhost:8787/
const http = require('http')
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' }
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0])
  if (p === '/') p = '/preview/index.html'
  const file = path.join(root, p)
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
  fs.createReadStream(file).pipe(res)
}).listen(8787, () => console.log('preview: http://localhost:8787/  （#home #create #room #game-4 #game-3 #game-2-build #game-2 #end）'))
