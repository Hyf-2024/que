// 极简 CommonJS 加载器：让 miniprogram 下的源码原样在浏览器里运行
(function () {
  const cache = {}
  const modules = {}
  window.require = function (name) {
    if (cache[name]) return cache[name].exports
    if (modules[name]) {
      const m = { exports: {} }
      cache[name] = m
      modules[name](m.exports, localRequire(name), m)
      return m.exports
    }
    const xhr = new XMLHttpRequest()
    xhr.open('GET', '/' + name, false)
    xhr.send()
    if (xhr.status !== 200) throw new Error('无法加载 ' + name)
    let src = xhr.responseText
    if (name === 'miniprogram/game.js') {
      // 暴露少量内部状态，便于预览各页面
      src += '\n;module.exports = { setScreen, setRoom: r => { room = r }, setGameState: g => { gameState = g }, enterGame, refreshGame, previewBuild: auto => recommend(gameState,meOf(gameState),auto), openPanel: key => { overlay = key }, selectDraw: ()=>{selectedTileId=meOf(gameState).drawnId} }'
    }
    const m = { exports: {} }
    cache[name] = m
    new Function('exports', 'require', 'module', src)(m.exports, localRequire(name), m)
    return m.exports
  }
  function localRequire(name) {
    return function (p) {
      if (p.startsWith('.')) {
        const parts = name.split('/')
        parts.pop()
        p.split('/').forEach(seg => { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg) })
        let resolved = parts.join('/')
        if (!resolved.endsWith('.js')) resolved += '.js'
        return window.require(resolved)
      }
      return window.require(p)
    }
  }
})()
