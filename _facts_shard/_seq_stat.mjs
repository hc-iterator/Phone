import { readdirSync, readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join } from "node:path";
const MAGIC=Buffer.from([0x28,0xb5,0x2f,0xfd]);
function frames(b){const c=[];let i=b.indexOf(MAGIC,0);while(i!==-1){c.push(i);i=b.indexOf(MAGIC,i+4)}if(!c.length)return[b];const r=[];for(let k=0;k<c.length;k++)r.push(b.subarray(c[k],k+1<c.length?c[k+1]:b.length));return r}
function dec(b){let s="";for(const f of frames(b)){try{s+=zstdDecompressSync(f).toString("utf8")}catch{}}return s}
function walk(d,dep=0){let o=[];let e;try{e=readdirSync(d,{withFileTypes:true})}catch{return o}for(const x of e){const p=join(d,x.name);if(x.isDirectory()&&dep<4)o=o.concat(walk(p,dep+1));else if(x.isFile()&&x.name.endsWith(".zstd"))o.push(p)}return o}
const ts=[];
for(const p of walk("C:/固态盘秘钥/.dsh/trash")){
  let t;try{t=dec(readFileSync(p))}catch{continue}
  let h=null,msg=0;
  for(const l of t.split("\n")){if(!l.trim())continue;let o;try{o=JSON.parse(l)}catch{continue}if(!h&&o.type==="session")h=o;if(o.type==="user/message"||o.type==="assistant/message")msg++}
  if(msg>0||!h?.createdAt)continue;
  ts.push(h.createdAt);
}
ts.sort((a,b)=>a-b);
const d=new Date(ts[0]);
const fmt=t=>new Date(t).toISOString().slice(5,19).replace("T"," ");
const target="2026-11-01";
const day=ts.filter(t=>new Date(t).toISOString().startsWith(target));
console.log(target+" 空草稿="+day.length);
let prev=null;
for(const t of day.slice(0,40)){ const gap=prev?((t-prev)/1000).toFixed(1):"-"; console.log("  "+new Date(t).toLocaleString("zh-CN",{hour12:false})+"  +"+gap+"s"); prev=t }
