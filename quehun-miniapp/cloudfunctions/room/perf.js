// 每个请求独立计时。并发写视图时记录整批等待时长。
const { AsyncLocalStorage } = require('async_hooks')
const scope = new AsyncLocalStorage()
async function measure(name, task) {
  const record = scope.getStore()
  if (!record) return task()
  const start = Date.now()
  try { return await task() }
  finally { record[name] += Date.now()-start }
}
function instrument(handler) {
  return event => {
    if (!event.trace || !event.action) return handler(event)
    const timing={ read:0, write:0, publish:0 }
    return scope.run(timing, async ()=>{
      const start=Date.now()
      const response=await handler(event)
      timing.total=Date.now()-start
      timing.serverAt=Date.now()
      return Object.assign({},response,{timing})
    })
  }
}
module.exports = { measure, instrument }
