import { readdirSync, readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join } from "node:path";
const MAGIC=Buffer.from([0x28,0xb5,0x2f,0xfd]);
function frames(b){const c=[];let i=b.indexOf(MAGIC,0);while(i!==-1){c.push(i);i=b.indexOf(MAGIC,i+4)}if(!c.length)return[b];const r=[];for(let k=0;k<c.length;k++)r.push(b.subarray(c[k],k+1<c.length?c[k+1]:b.length));return r}
function dec(b){let s="";for(const f of frames(b)){try{s+=zstdDecompressSync(f).toString("utf8")}catch{}}return s}
const root="C:/固态盘秘钥/.dsh/sessions";
const sid="session-b1774d91-62e0-47e0-aa6a-b98c406ad7f1";
let file="";
for(const ws of readdirSync(root,{withFileTypes:true})){ if(!ws.isDirectory())continue; const p=join(root,ws.name,sid,"session.v4.jsonl.zstd"); try{ readFileSync(p); file=p; break }catch{} }
if(!file){ console.log("NO LOG"); process.exit(0) }
const text=dec(readFileSync(file));
for(const line of text.split("\n")){ if(!line.trim())continue; let o; try{o=JSON.parse(line)}catch{continue} if(o.type==="user/message"&&o.seq===41268){ const body=(o.data?.content||[]).filter(c=>c.type==="text").map(c=>c.text).join("\n"); console.log("seq="+o.seq+"  source.kind="+(o.data?.source?.kind)+"  time="+new Date(o.time).toLocaleString("zh-CN",{hour12:false})); console.log("---- 全文 ----"); console.log(body); break } }
