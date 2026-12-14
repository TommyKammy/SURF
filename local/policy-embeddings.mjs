import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const script=fileURLToPath(new URL('./policy-embeddings.swift',import.meta.url));
const fingerprint=s=>createHash('sha256').update(s).digest('hex');

function normalized(row) {
  if (!Array.isArray(row) || row.length!==512 || row.some(x=>!Number.isInteger(x) || Math.abs(x)>127)) throw Error();
  const norm=Math.hypot(...row) || 1;
  return Float32Array.from(row,x=>x/norm);
}

// One private service binding per local instance. No listener, API key,
// filesystem index or model download. Only clause vectors are cached.
export function localEmbeddings() {
  const cache=new Map();
  let child, pending, idle, retryAt=0;
  function close() {
    clearTimeout(idle);
    const processHandle=child;
    child=undefined;
    processHandle?.kill();
    pending?.reject(Error());
    pending=undefined;
  }
  function fail() {
    retryAt=Date.now()+60_000;
    close();
  }
  async function encode(texts) {
    clearTimeout(idle);
    if (!child) {
      const worker=spawn('/usr/bin/swift',[script],{
        stdio:['pipe','pipe','ignore'],env:{HOME:process.env.HOME,PATH:'/usr/bin:/bin',TMPDIR:process.env.TMPDIR},
      });
      child=worker;
      const failed=()=>{if(child===worker) fail();};
      worker.once('error',failed);
      worker.once('exit',failed);
      worker.stdin.on('error',failed);
      createInterface({input:worker.stdout}).on('line',line=>{
        if (child!==worker || !pending) return;
        try { pending.resolve(JSON.parse(line)); } catch { pending.reject(Error()); }
        pending=undefined;
      });
    }
    const rows=await new Promise((resolve,reject)=>{
      pending={resolve,reject};
      idle=setTimeout(fail,4000);
      child.stdin.write(JSON.stringify(texts)+'\n');
    });
    clearTimeout(idle);
    idle=setTimeout(close,60_000);
    idle.unref();
    if (!Array.isArray(rows) || rows.length!==texts.length) throw Error();
    return rows.map(normalized);
  }
  async function service(request) {
    // If the local encoder is busy or unavailable, use the portable scorer.
    if (pending || Date.now()<retryAt) return new Response(null,{status:503});
    try {
      const {query,documents}=await request.json();
      if (typeof query!=='string' || !Array.isArray(documents) || documents.length>96 ||
          [query,...documents].some(s=>typeof s!=='string' || s.length>512)) return new Response(null,{status:400});
      if (pending) return new Response(null,{status:503});
      const keys=documents.map(fingerprint);
      const missing=new Map();
      keys.forEach((key,i)=>{if(!cache.has(key)) missing.set(key,documents[i]);});
      const [q,...vectors]=await encode([query,...missing.values()]);
      let i=0;
      for(const key of missing.keys()) cache.set(key,vectors[i++]);
      const scores=keys.map(key=>{
        const v=cache.get(key);
        cache.delete(key); cache.set(key,v);
        return Math.min(1,Math.max(-1,v.reduce((sum,x,j)=>sum+x*q[j],0)));
      });
      while(cache.size>4096) cache.delete(cache.keys().next().value);
      return Response.json(scores);
    } catch {
      fail();
      return new Response(null,{status:503});
    }
  }
  return {service,close};
}
