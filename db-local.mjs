import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
export function local(path=':memory:'){
 const sql=new DatabaseSync(path)
 if(!sql.prepare("SELECT name FROM sqlite_master WHERE name='tables_live'").get())
   sql.exec(readFileSync('drizzle/0000_tables.sql','utf8'))
 return {sql,prepare(q){return {bind(...args){
    const s=sql.prepare(q)
    return {first:()=>s.get(...args),run:()=>({meta:s.run(...args)})}
 }}},batch(list){
   sql.exec('BEGIN')
   try{const res=list.map(s=>s.run());sql.exec('COMMIT');return res}
   catch(e){sql.exec('ROLLBACK');throw e}
 }}
}
