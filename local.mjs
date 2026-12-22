import http from 'node:http'
import app from './dist/server/index.js'
import {local} from './db-local.mjs'
const DB=local('test.sqlite')
const listeners=new Map()
DB.watch=(id,fn)=>{
 if(!listeners.has(id))listeners.set(id,new Set())
 listeners.get(id).add(fn)
}
DB.unwatch=(id,fn)=>{
 const list=listeners.get(id)
 if(list && (list.delete(fn),!list.size))listeners.delete(id)
}
DB.notify=id=>listeners.get(id)?.forEach(fn=>fn())
const server=http.createServer(async(req,res)=>{
 try{
 const parts=[]
 for await(const chunk of req)parts.push(chunk)
 const data=await app.fetch(new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,body:parts.length?Buffer.concat(parts):undefined}),{DB})
 res.writeHead(data.status,Object.fromEntries(data.headers))
 if(req.url==='/api/live' && data.body){
   const reader=data.body.getReader()
   res.on('close',()=>reader.cancel().catch(()=>{}))
   for(;;){
     const {done,value}=await reader.read()
     if(done)break
     res.write(value)
   }
   res.end()
 }else res.end(Buffer.from(await data.arrayBuffer()))
 }catch(_){res.destroy()}
})
const {WebSocketServer}=await import('ws')
const wss=new WebSocketServer({noServer:true,maxPayload:512})
server.on('upgrade',(req,socket,head)=>{
 if(req.url!=='/api/live'||req.headers.origin!=='http://'+req.headers.host)return socket.destroy()
 wss.handleUpgrade(req,socket,head,ws=>{
   const r=new Request('http://'+req.headers.host+req.url,{headers:req.headers})
   app.fetch(r,{DB,socket:ws}).then(reply=>{if(reply.status!==204)ws.close()}).catch(()=>ws.close())
 })
})
server.listen(8795,'127.0.0.1',()=>console.log('http://127.0.0.1:8795'))
