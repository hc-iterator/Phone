import { readdirSync, readFileSync, statSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join } from "node:path";
const MAGIC=Buffer.from([0x28,0xb5,0x2f,0xfd]);
function frames(b){const c=[];let i=b.indexOf(MAGIC,0);while(i!==-1){c.push(i);i=b.indexOf(MAGIC,i+4)}if(!c.length)return[b];const r=[];for(let k=0;k<c.length;k++)r.push(b.subarray(c[k],k+1<c.length?c[k+1]:b.length));return r}
function dec(b){let s="";for(const f of frames(b)){try{s+=zstdDecompressSync(f).toString("utf8")}catch{}}return s}
const ws = "C:/固态盘秘钥/.dsh/sessions/--C-Users-Chen-Desktop-Pico-PicoPhone--";
const dirs = readdirSync(ws, {withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>join(ws,d.name));
let newest=null, nt=0;
for(const d of dirs){ try{ const f=join(d,"session.v4.jsonl.zstd"); const t=statSync(f).mtimeMs; if(t>nt){nt=t;newest=f} }catch{} }
console.log("会话文件："+newest);
const text = dec(readFileSync(newest));
const users=[];
for(const line of text.split("\n")){ if(!line.trim())continue; let o; try{o=JSON.parse(line)}catch{continue} if(o.type==="user/message") users.push(o) }
console.log("user/message 条数="+users.length);
const tail = users.slice(-3);
for(const [i,u] of tail.entries()){ console.log("---- 倒数第"+(tail.length-i)+"条 ----"); console.log(JSON.stringify(u).slice(0,600)) }
