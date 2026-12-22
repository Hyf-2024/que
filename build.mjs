import {readFileSync as read,writeFileSync,mkdirSync,cpSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const src=p=>read(p,'utf8')
const wrap=(path,name)=>JSON.stringify('./'+name)+':(module,exports,require)=>{\n'+src(path)+'\n}'
const loader=items=>'const factories={'+items.join(',\n')+'}, modules={}\nfunction require(k){k=k.replace("./utils/","./");if(!modules[k]){let m=modules[k]={exports:{}};factories[k](m,m.exports,require)}return modules[k].exports}\n'
const shared=loader(['idle','mahjong','suggest','bot'].map(n=>wrap('server/game/'+n+'.js',n)).concat(wrap('client/utils/settings.js','settings')))
function factory(key,dir){
 return 'function make'+key+'(db,OPENID){const exports={},measure=(name,fn)=>fn();\n'+src('server/'+dir+'/index.js')+'\nreturn exports.main}\n'
}
const front=loader(['faces','yaku','feedback','analyzer','controls','examples','game-cloud','mahjong','settings','suggest','table'].map(n=>wrap('client/utils/'+n+'.js',n)))
const js='(()=>{\n'+front+src('client/browser.js')+'\n;(()=>{\n'+src('client/game.js')+'\n})()})()'
const server='const html='+JSON.stringify(src('client/index.html'))+', bundle='+JSON.stringify(js)+'\n'+shared+factory('Room','room')+factory('Game','game')+src('server/router.js')
mkdirSync('dist/server',{recursive:true})
mkdirSync('dist/.openai',{recursive:true})
cpSync('drizzle','dist/.openai/drizzle',{recursive:true})
if(existsSync('.openai/hosting.json'))cpSync('.openai/hosting.json','dist/.openai/hosting.json')
writeFileSync('dist/server/index.js',server)
execFileSync(process.execPath,['--check','dist/server/index.js'])
execFileSync(process.execPath,['--check'],{input:js})
console.log('Game ready',server.length)
