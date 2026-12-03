import { readdirSync, readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join, basename } from "node:path";
const MAGIC=Buffer.from([0x28,0xb5,0x2f,0xfd]);
function frames(b){const c=[];let i=b.indexOf(MAGIC,0);while(i!==-1){c.push(i);i=b.indexOf(MAGIC,i+4)}if(!c.length)return[b];const r=[];for(let k=0;k<c.length;k++)r.push(b.subarray(c[k],k+1<c.length?c[k+1]:b.length));return r}
function dec(b){let s="";for(const f of frames(b)){try{s+=zstdDecompressSync(f).toString("utf8")}catch{}}return s}
function walk(d,dep=0){let o=[];let e;try{e=readdirSync(d,{withFileTypes:true})}catch{return o}for(const x of e){const p=join(d,x.name);if(x.isDirectory()&&dep<4)o=o.concat(walk(p,dep+1));else if(x.isFile()&&x.name.endsWith(".zstd"))o.push(p)}return o}
const days={},hours={};let n=0;
for(const p of walk("C:/固态盘秘钥/.dsh/trash")){
  let t;try{t=dec(readFileSync(p))}catch{continue}
  let h=null,msg=0;
  for(const l of t.split("\n")){if(!l.trim())continue;let o;try{o=JSON.parse(l)}catch{continue}if(!h&&o.type==="session")h=o;if(o.type==="user/message"||o.type==="assistant/message")msg++}
  if(msg>0||!h?.createdAt)continue;
  n++;
  const d=new Date(h.createdAt);
  const k=d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  days[k]=(days[k]??0)+1;
  hours[d.getHours()]=(hours[d.getHours()]??0)+1;
}
const dayArr=Object.entries(days).sort();
console.log("空草稿总数="+n);
console.log("覆盖天数="+dayArr.length+" 首日="+dayArr[0][0]+" 末日="+dayArr[dayArr.length-1][0]);
console.log("按天:"); for(const [k,v] of dayArr) console.log("  "+k+"  "+v);
console.log("按小时:"); for(const [k,v] of Object.entries(hours).sort((a,b)=>a[0]-b[0])) console.log("  "+String(k).padStart(2,"0")+"时  "+v);
