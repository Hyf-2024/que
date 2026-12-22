// 每次请求只读取目标房的快照。房间、牌局和投票共享一条带版本号的记录。
const newId=()=>crypto.randomUUID().replaceAll('-','')
function randomFloat(){return crypto.getRandomValues(new Uint32Array(1))[0]/4294967296}
function randomInt(n){
  const cap=Math.floor(4294967296/n)*n
  let v
  do {v=crypto.getRandomValues(new Uint32Array(1))[0]} while(v>=cap)
  return v%n
}
function snapshot(rows,stats){
  const docs={rooms:new Map(),games:new Map()}
  const dirty=new Set()
  for(const row of rows){
    const {room,game}=JSON.parse(row.payload)
    docs.rooms.set(row.id,room)
    if(game) docs.games.set(game._id,game)
  }
  const command={set:x=>x,in:list=>x=>list.includes(x),neq:v=>x=>x!==v}
  function collection(name){
    const m=docs[name]
    function doc(id){
      const put=data=>{
        m.set(id,{...data,_id:id})
        dirty.add(name==='rooms'?id:id.slice(2))
      }
      return {
        get:()=>({data:structuredClone(m.get(id)||null)}),
        set:({data})=>put(data),
        update:({data})=>{if(m.has(id))put({...m.get(id),...data})},
        remove:()=>{m.delete(id);dirty.add(id)}
      }
    }
    return {
      doc,add({data}){
        const id=data._id||newId()
        if(m.has(id)) throw Error('已经创建')
        doc(id).set({data})
        return {_id:id}
      },
      where(query){
        const list=()=>Array.from(m.values()).filter(row=>Object.entries(query).every(([k,v])=>
          typeof v==='function'?v(row[k]):row[k]===v))
        return {
          limit(){return this},
          count:()=>({total:list().length}),
          get:()=>({data:structuredClone(list())}),
          update({data}){
            const rows=list()
            for(const row of rows)doc(row._id).update({data})
            return {stats:{updated:rows.length}}
          }
        }
      }
    }
  }
  const db={command,collection,createCollection(){},runTransaction:fn=>fn(db)}
  async function save(DB){
    if(!dirty.size)return true
    const stmts=[]
    // 续局先以旧桌版本为条件插入新桌，再原子更新原桌指向。
    for(const id of dirty){
      const old=rows.find(r=>r.id===id), room=docs.rooms.get(id)
      if(!room){
        if(old) stmts.push(DB.prepare('DELETE FROM tables_live WHERE id=? AND revision=?').bind(id,old.revision))
        continue
      }
      const game=docs.games.get('g_'+id)
      const expiry=room.status==='ended'?room.updatedAt+86400000:Math.max(room.updatedAt,game?.lastHumanAt||0)+600000
      const args=[expiry,JSON.stringify({room,game})]
      if(old){
        stmts.push(DB.prepare('UPDATE tables_live SET expires=?,payload=?,revision=revision+1 WHERE id=? AND revision=?').bind(...args,id,old.revision))
      }else{
        const parent=rows[0]
        let sql='INSERT INTO tables_live(id,code,expires,payload) SELECT ?,?,?,?'
        const values=[id,room.roomNo,...args]
        if(parent){
          sql+=' WHERE EXISTS (SELECT 1 FROM tables_live WHERE id=? AND revision=?)'
          values.push(parent.id,parent.revision)
        }
        stmts.unshift(DB.prepare(sql).bind(...values))
      }
    }
    if(!stmts.length)return true
    const start=Date.now()
    try {
      const results=stmts.length===1?[await stmts[0].run()]:await DB.batch(stmts)
      const changed=results.every(r=>r.meta.changes===1)
      if(changed && DB.notify)for(const id of dirty)DB.notify(id)
      return changed
    } catch(e) {
      if(String(e.message).includes('UNIQUE constraint'))return false
      throw e
    } finally {stats.write+=Date.now()-start}
  }
  return {db,docs,save}
}
const json=o=>Response.json(o,{headers:{'Cache-Control':'no-store'}})
const fail=msg=>json({code:1,msg})
async function seatIdentity(key) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))
  return 'p'+Array.from(new Uint8Array(hash).slice(0,16),b=>b.toString(16).padStart(2,'0')).join('')
}
async function rpc(req,DB,kind){
  const start=Date.now()
  if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))return fail('无效请求')
  const origin=req.headers.get('origin')
  if(origin && new URL(origin).host!==new URL(req.url).host)return fail('请从游戏页面进入')
  const key=req.headers.get('x-seat')
  if(!/^[a-f0-9]{64}$/.test(key||''))return fail('请刷新页面')
  const openid=await seatIdentity(key)
  if(+req.headers.get('content-length')>8192)return fail('请求过长')
  const raw=await req.text()
  if(raw.length>8192)return fail('请求过长')
  const e=JSON.parse(raw)
  if(!e||typeof e.action!=='string')return fail('操作无效')
  if(kind==='room'&&e.action==='whoami')return json({code:0,data:{openid}})
  const create=kind==='room'&&e.action==='create'
  if(!create){
    if(e.roomId){
      if(typeof e.roomId!=='string'||!/^[a-f0-9]{32}$/.test(e.roomId))return fail('房间不存在')
    }else if(kind!=='room'||!/^\d{6}$/.test(String(e.roomNo)))return fail('请输入 6 位房间号')
  }
  if(kind==='game'&&!['init','get'].includes(e.action)&&!Number.isInteger(e.expectedVersion))return fail('牌局已更新')
  if(create)await DB.prepare('DELETE FROM tables_live WHERE expires < ?').bind(Date.now()-60000).run()
  const stats={read:0,write:0,publish:0}
  for(let trial=0;trial<6;trial++){
    const rows=[], t=Date.now()
    if(!create){
      const row=await DB.prepare('SELECT id,revision,payload FROM tables_live WHERE '+(e.roomId?'id':'code')+'=?').bind(e.roomId||String(e.roomNo)).first()
      if(!row)return fail('房间不存在或已结束')
      rows.push(row)
      if(e.action==='rematch'){
        const next=JSON.parse(row.payload).room.rematchId
        if(next){
          const target=await DB.prepare('SELECT id,revision,payload FROM tables_live WHERE id=?').bind(next).first()
          if(target)rows.push(target)
        }
      }
    }
    stats.read+=Date.now()-t
    const snap=snapshot(rows,stats)
    const roomApi=makeRoom(snap.db,openid)
    let roomView
    if(kind==='game'){
      const room=snap.docs.rooms.get(e.roomId)
      if(!room?.players.some(p=>p.openid===openid))return fail('你不在该对局中')
      roomView=await roomApi({action:'get',roomId:e.roomId,active:true})
    }
    const result=await (kind==='game'?makeGame(snap.db,openid):roomApi)(e)
    if(!await snap.save(DB))continue
    if(roomView?.code===0)result.room=roomView.data
    if(e.trace)result.timing={...stats,total:Date.now()-start,serverAt:Date.now()}
    return json(result)
  }
  return fail('房间有新操作，请重试')
}
// 长连接只下发已按座位过滤的快照。每次发送前重新确认成员，不接受长连接写牌局。
function subscribe(DB,auth,emit,finish){
  const {kind,roomId,key}=auth||{}
  let stopped=false,timer,revision=-1,heartbeat=0,reading=false,again=false,openid
  function stop(){
    if(stopped)return
    stopped=true
    clearTimeout(timer)
    DB.unwatch?.(roomId,check)
    finish()
  }
  async function check(){
    if(stopped)return
    if(reading){again=true;return}
    reading=true
    clearTimeout(timer)
    try{
      if(!openid){
        if(!['room','game'].includes(kind)||typeof roomId!=='string'||typeof key!=='string'||!/^[a-f0-9]{32}$/.test(roomId)||!/^[a-f0-9]{64}$/.test(key))return stop()
        openid=await seatIdentity(key)
        DB.watch?.(roomId,check)
      }
      const row=await DB.prepare('SELECT revision FROM tables_live WHERE id=?').bind(roomId).first()
      if(!row || stopped)return stop()
      if(row.revision!==revision){
        const req=new Request('https://game.internal/api/'+kind,{method:'POST',headers:{'content-type':'application/json','x-seat':key},
          body:JSON.stringify({action:'get',roomId,active:true})})
        const reply=await (await rpc(req,DB,kind)).json()
        const table=kind==='room'?reply.data:reply.room
        if(stopped || reply.code!==0 || !table?.players.some(p=>p.openid===openid))return stop()
        revision=row.revision
        emit(JSON.stringify(reply))
        heartbeat=Date.now()
        if(table.status==='ended'||kind==='room'&&table.status==='playing')return stop()
      }else if(Date.now()-heartbeat>=5000){
        emit('{"ping":true}')
        heartbeat=Date.now()
      }
    }catch(_){stop()}
    finally{
      reading=false
      if(!stopped)timer=setTimeout(check,again?0:DB.watch?5000:kind==='game'?350:500)
      again=false
    }
  }
  check()
  return stop
}

function bindSocket(socket, DB){
  let stop,closed=false
  const end=()=>{
    if(closed)return
    closed=true
    clearTimeout(expiry)
    stop?.()
    try{socket.close(1000,'reconnect')}catch(_){}
  }
  let expiry=setTimeout(end,5000)
  socket.addEventListener('message',e=>{
    if(stop||typeof e.data!=='string'||e.data.length>300)return end()
    try{
      clearTimeout(expiry)
      expiry=setTimeout(end,120000)
      stop=subscribe(DB,JSON.parse(e.data),data=>socket.send(data),end)
    }catch(_){end()}
  })
  socket.addEventListener('close',end)
  socket.addEventListener('error',end)
}
async function live(req, env){
  const origin=req.headers.get('origin')
  if(!origin || new URL(origin).host!==new URL(req.url).host)return new Response('Forbidden',{status:403})
  if(req.headers.get('upgrade')?.toLowerCase()==='websocket'){
    if(env.socket){bindSocket(env.socket,env.DB);return new Response(null,{status:204})}
    const [client,server]=Object.values(new WebSocketPair())
    server.accept()
    bindSocket(server,env.DB)
    return new Response(null,{status:101,webSocket:client})
  }
  if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json')||
     +req.headers.get('content-length')>300)return new Response('Bad request',{status:400})
  const {kind,roomId}=await req.json()
  const key=req.headers.get('x-seat')
  let stop
  const enc=new TextEncoder()
  const stream=new ReadableStream({
    start(ctrl){
      const expiry=setTimeout(()=>stop?.(),25000)
      stop=subscribe(env.DB,{kind,roomId,key},data=>ctrl.enqueue(enc.encode(data+'\n')),()=>{
        clearTimeout(expiry)
        try{ctrl.close()}catch(_){}
      })
      req.signal?.addEventListener('abort',stop,{once:true})
    },
    cancel(){stop?.()}
  })
  return new Response(stream,{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'}})
}

const headers={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-cache',
 'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'"}
export default {
 async fetch(request,env){
   try{
     const path=new URL(request.url).pathname
     if(path==='/api/live')return await live(request,env)
     if(path==='/api/game'||path==='/api/room')return await rpc(request,env.DB,path.slice(5))
     if(path==='/'||path==='/index.html')return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}})
     if(path==='/play.js')return new Response(bundle,{headers:{...headers,'Content-Type':'text/javascript; charset=utf-8'}})
     return new Response('Not found',{status:404})
   }catch(err){console.error('request error',err.message);return fail('连接失败，请稍后重试')}
 }
}
