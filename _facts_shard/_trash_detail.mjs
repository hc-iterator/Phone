import { readdirSync, statSync, readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join, basename } from "node:path";
const MAGIC = Buffer.from([0x28,0xb5,0x2f,0xfd]);
function frames(buf){const c=[];let i=buf.indexOf(MAGIC,0);while(i!==-1){c.push(i);i=buf.indexOf(MAGIC,i+4)}if(!c.length)return[buf];const r=[];for(let k=0;k<c.length;k++){r.push(buf.subarray(c[k],k+1<c.length?c[k+1]:buf.length))}return r}
function dec(buf){let s="";for(const f of frames(buf)){try{s+=zstdDecompressSync(f).toString("utf8")}catch{}}return s}
function walk(d,dep=0){let o=[];let e;try{e=readdirSync(d,{withFileTypes:true})}catch{return o}for(const x of e){const p=join(d,x.name);if(x.isDirectory()&&dep<4)o=o.concat(walk(p,dep+1));else if(x.isFile()&&x.name.endsWith(".zstd"))o.push(p)}return o}
const rows=[];
for(const p of walk("C:/固态盘秘钥/.dsh/trash")){
  let t;try{t=dec(readFileSync(p))}catch{continue}
  const lines=t.split("\n").filter(x=>x.trim());let h=null,msg=0;const types={};
  for(const l of lines){let o;try{o=JSON.parse(l)}catch{continue}const ty=o.type??"?";types[ty]=(types[ty]??0)+1;if(!h&&ty==="session")h=o;if(ty==="user/message"||ty==="assistant/message")msg++}
  if(msg>0)continue;
  rows.push({at:h?.createdAt??null,id:h?.id??basename(p),parent:h?.parentSession??null,cwd:h?.cwd??null,n:lines.length,types:Object.keys(types).join(",")})
}
const withParent=rows.filter(r=>r.parent).length;
const byMin={};for(const r of rows){const d=new Date(r.at);const k=d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")+"T"+String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");byMin[k]=(byMin[k]??0)+1}
const clusters=Object.entries(byMin).sort((a,b)=>b[1]-a[1]).slice(0,12);
console.log(JSON.stringify({emptyTotal:rows.length,withParent,noParent:rows.length-withParent,perCwd:rows.reduce((a,r)=>(a[r.cwd]=(a[r.cwd]??0)+1,a),{}),topClusters:clusters,sampleNoParent:rows.filter(r=>!r.parent).slice(0,6)},null,1));
