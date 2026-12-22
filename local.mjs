import http from 'node:http'
import app from './dist/server/index.js'
import {local} from './db-local.mjs'
const DB=local('test.sqlite')
http.createServer(async(req,res)=>{
 const parts=[]
 for await(const chunk of req)parts.push(chunk)
 const data=await app.fetch(new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,body:parts.length?Buffer.concat(parts):undefined}),{DB})
 res.writeHead(data.status,Object.fromEntries(data.headers))
 res.end(Buffer.from(await data.arrayBuffer()))
}).listen(8795,'127.0.0.1',()=>console.log('http://127.0.0.1:8795'))
