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
const sec={},min={};
for(const t of ts){const s=Math.floor(t/1000);const m=Math.floor(t/60000);sec[s]=(sec[s]??0)+1;min[m]=(min[m]??0)+1}
const sameSec=Object.values(sec).filter(v=>v>1).length;
const maxSec=Math.max(...Object.values(sec));
const sameMin=Object.values(min).filter(v=>v>1).length;
const maxMin=Math.max(...Object.values(min));
const gaps=[];for(let i=1;i<ts.length;i++)gaps.push((ts[i]-ts[i-1])/1000);
gaps.sort((a,b)=>a-b);
const pct=q=>gaps[Math.floor(gaps.length*q)];
console.log("空草稿="+ts.length);
console.log("同一秒内出现>=2 的秒数="+sameSec+"  单秒最多="+maxSec);
console.log("同一分钟>=2 的分钟数="+sameMin+"  单分钟最多="+maxMin);
console.log("间隔中位数="+pct(0.5)+"秒  p25="+pct(0.25)+"  p75="+pct(0.75));
console.log("间隔<2秒的相邻对="+gaps.filter(g=>g<2).length+" / "+gaps.length);
console.log("间隔<10秒="+gaps.filter(g=>g<10).length);
