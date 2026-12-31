// Opt-in, one installation per company and reporting client. No proxying.
import { X509Certificate, randomUUID } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, createServer } from 'node:https';
import { checkServerIdentity } from 'node:tls';

const endpoint = '/v1/surf-summary';
const timeout = 5000;
const minInterval = 15000;
const freshFor = 150000;
const maxBytes = 2048;
const validId = s => typeof s === 'string' && /^[a-z][a-z0-9-]{1,31}$/.test(s);
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const port = n => Number.isInteger(n) && n >= 1024 && n <= 65535;
const exact = (obj, names) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj,name));
function check(value) {
  if (!value) throw new Error('Invalid summary transfer');
}
function privateAddress(ip) {
  return typeof ip === 'string' && isIPv4(ip) &&
    (ip === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
}

export function settings(dir) {
  const st = lstatSync(dir);
  check(st.isDirectory() && st.uid === process.getuid() && !(st.mode & 0o077));
  const cfg = JSON.parse(readFileSync(join(dir,'transfer.json'),'utf8'));
  const names = ['role','company','client','address','port','peerSha256'];
  if (cfg.role === 'send') names.push('surfPort');
  check(exact(cfg,names) && (cfg.role === 'receive' || (cfg.role === 'send' && port(cfg.surfPort)))
    && validId(cfg.company) && validId(cfg.client) && privateAddress(cfg.address) && port(cfg.port)
    && typeof cfg.peerSha256 === 'string' && /^[a-f0-9]{64}$/.test(cfg.peerSha256));
  return cfg;
}

function secret(dir,file) {
  const path = join(dir,file);
  const st = lstatSync(path);
  check(st.isFile() && st.uid === process.getuid() && !(st.mode & 0o077));
  return readFileSync(path,'utf8');
}

// Read and checked once before the transfer starts, because later errors are
// reported only as a result code. The TLS key is a PEM file and is left to the
// TLS library.
async function readReportKey(dir) {
  const { WeakSecretError, weakSecret } = await import('../src/secrets.ts');
  let token;
  try {
    token = secret(dir,'report.key');
  } catch {
    return { ok: false, token: null };
  }
  if (process.env.SURF_ENVIRONMENT !== 'development' && weakSecret(token)) {
    throw new WeakSecretError(['report.key']);
  }
  if (!/^[0-9a-f]{64}$/.test(token)) return { ok: false, token: null };
  return { ok: true, token };
}

const identity = (cfg,role) => [role,cfg.client,cfg.company,'surf.internal'].join('.');
function credentials(dir,cfg) {
  const ca = readFileSync(join(dir,'ca.pem'));
  const cert = readFileSync(join(dir,'cert.pem'));
  const key = secret(dir,'tls.key');
  const own = new X509Certificate(cert);
  check(own.checkHost(identity(cfg,cfg.role),{subject:'never',wildcards:false}));
  return {ca,cert,key,minVersion:'TLSv1.3',rejectUnauthorized:true};
}
function matches(cfg,peer,role) {
  return peer?.fingerprint256?.replaceAll(':','').toLowerCase() === cfg.peerSha256 &&
    new X509Certificate(peer.raw).checkHost(identity(cfg,role),{subject:'never',wildcards:false});
}

function validCounts(rows) {
  return Array.isArray(rows) && rows.length <= 4 && rows.every(row =>
    exact(row,['status','count']) && ['open','pending','resolved','closed'].includes(row.status)
    && Number.isSafeInteger(row.count) && row.count > 0)
    && new Set(rows.map(row=>row.status)).size === rows.length;
}

// The same directory cannot be re-used to display another installation's data.
function history(dir,cfg) {
  const db = new DatabaseSync(join(dir,'history.sqlite'),{timeout:2000});
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS binding (id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY, started INTEGER NOT NULL, observed INTEGER, correlation TEXT UNIQUE,
        result TEXT NOT NULL, counts TEXT, next INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS latest ON attempts(started DESC);
      CREATE INDEX IF NOT EXISTS cooldown ON attempts(next);
      CREATE INDEX IF NOT EXISTS observed_at ON attempts(observed);
      CREATE INDEX IF NOT EXISTS successes ON attempts(observed) WHERE result='OK';`);
    const scope = [cfg.role,cfg.company,cfg.client].join('/');
    db.prepare('INSERT OR IGNORE INTO binding VALUES(1,?)').run(scope);
    check(db.prepare('SELECT scope FROM binding').get().scope === scope);
    return db;
  } catch (err) { db.close(); throw err; }
}

export function status(dir, now=Date.now()) {
  const cfg = settings(dir);
  const db = history(dir,cfg);
  try {
    const row = db.prepare(`SELECT id,started,observed,correlation,result,next,counts,
      (SELECT max(observed) FROM attempts WHERE result='OK') lastSuccess
      FROM attempts ORDER BY started DESC LIMIT 1`).get();
    const {counts,lastSuccess,...attempt} = row ?? {};
    const current = row?.result === 'OK' && now >= row.observed && now-row.observed < freshFor;
    return {company:cfg.company,client:cfg.client,latestAttempt:row ? attempt : null,
      lastSuccess:lastSuccess ?? null, counts:current ? JSON.parse(counts) : null};
  } finally { db.close(); }
}

// One absolute deadline covers connect, handshake, headers and body. Built-in
// requests with a fresh agent do not follow redirects or reuse TLS sessions.
function exchange(request,options,payload) {
  return new Promise((resolve,reject)=>{
    const req = request({...options,agent:false,signal:AbortSignal.timeout(timeout)},res=>{
      const chunks = [];
      let size = 0;
      res.on('data',chunk=>{
        size += chunk.length;
        if (size > maxBytes) res.destroy(new Error('Limit'));
        else chunks.push(chunk);
      });
      res.on('error',reject);
      res.on('end',()=>resolve({code:res.statusCode,body:Buffer.concat(chunks).toString()}));
    });
    req.on('error',reject);
    req.end(payload);
  });
}

async function collect(cfg,dir,token) {
  const {code,body} = await exchange(httpRequest,{
    hostname:'127.0.0.1',port:cfg.surfPort,method:'GET',path:'/api/v1/external/summary',
    headers:{authorization:'Bearer '+token,'x-surf-report-company':cfg.company,'x-surf-report-client':cfg.client},
  });
  const data = JSON.parse(body);
  if (code !== 200) {
    const result = ({401:'AUTH',403:'DENIED',404:'DISABLED',429:'LIMIT'})[code] ?? 'SOURCE';
    return {result,correlation:uuid(data?.correlationId) ? data.correlationId : null,counts:null};
  }
  check(exact(data,['schemaVersion','company','correlationId','counts']) && data.company === cfg.company
    && data.schemaVersion === 1 && uuid(data.correlationId) && validCounts(data.counts));
  return {result:'OK',correlation:data.correlationId,counts:data.counts};
}

async function deliver(cfg,dir,message) {
  const payload = JSON.stringify(message);
  const {code} = await exchange(httpsRequest,{
    ...credentials(dir,cfg),hostname:cfg.address,port:cfg.port,method:'POST',path:endpoint,
    servername:identity(cfg,'receive'),
    checkServerIdentity:(name,peer)=>checkServerIdentity(name,peer) ||
      (matches(cfg,peer,'receive') ? undefined : new Error('Unexpected receiver')),
    headers:{'content-type':'application/json','content-length':Buffer.byteLength(payload)},
  },payload);
  check(code === 204);
}

// Reserve before fetching, even across simultaneous CLI invocations or a crash.
export async function send(dir) {
  const cfg = settings(dir);
  check(cfg.role === 'send');
  const report = await readReportKey(dir);
  const db = history(dir,cfg);
  const id = randomUUID(), started = Date.now();
  try {
    const admitted = db.prepare(`INSERT INTO attempts(id,started,result,next)
      SELECT ?,?,'PENDING',? WHERE NOT EXISTS (SELECT 1 FROM attempts WHERE next>?)`)
      .run(id,started,started+60000,started);
    if (!admitted.changes) return 'WAIT';
    let read;
    try {
      read = report.ok ? await collect(cfg,dir,report.token) : {result:'SOURCE',correlation:null,counts:null};
    } catch { read = {result:'SOURCE',correlation:null,counts:null}; }
    const observed = Date.now();
    const {company,client} = cfg;
    let result = read.result;
    const next = observed + (result === 'LIMIT' ? 60000 : minInterval);
    db.prepare('UPDATE attempts SET observed=?,correlation=?,result=?,next=? WHERE id=?')
      .run(observed,read.correlation,result === 'OK' ? 'PENDING' : result,next,id);
    try {
      // Report a failed read as unavailable. No upstream body, key or error is forwarded.
      await deliver(cfg,dir,{company,client,id,observed,correlation:read.correlation,counts:read.counts});
    } catch { result = result === 'OK' ? 'DELIVERY' : result+'_DELIVERY'; }
    db.prepare('UPDATE attempts SET result=?,counts=? WHERE id=?')
      .run(result,result === 'OK' ? JSON.stringify(read.counts) : null,id);
    return result;
  } finally { db.close(); }
}

async function accept(req,cfg,db) {
  check(req.socket.authorized && matches(cfg,req.socket.getPeerCertificate(),'send'));
  check(req.method === 'POST' && req.url === endpoint && req.headers['content-type'] === 'application/json'
    && !req.headers.cookie && !req.headers.authorization && !req.headers['transfer-encoding']
    && Number(req.headers['content-length']) > 0 && Number(req.headers['content-length']) <= maxBytes);
  const chunks = [];
  for await (const part of req) chunks.push(part);
  const message = JSON.parse(Buffer.concat(chunks).toString());
  const now = Date.now();
  check(exact(message,['company','client','id','observed','correlation','counts'])
    && message.company === cfg.company && message.client === cfg.client && uuid(message.id)
    && Number.isSafeInteger(message.observed) && Math.abs(now-message.observed) <= 30000
    && (message.counts === null ? message.correlation === null || uuid(message.correlation)
      : uuid(message.correlation) && validCounts(message.counts)));
  const {id,observed,correlation,counts} = message;
  const saved = db.prepare(`INSERT INTO attempts(id,started,observed,correlation,result,counts,next)
    SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM attempts WHERE observed>=? OR next>?)`)
    .run(id,now,observed,correlation,counts === null ? 'SOURCE' : 'OK',counts && JSON.stringify(counts),
      now+10000,observed,now);
  check(saved.changes === 1);
}

export function receive(dir,log=console.log) {
  const cfg = settings(dir);
  check(cfg.role === 'receive');
  const db = history(dir,cfg);
  const report = result => log(JSON.stringify({company:cfg.company,client:cfg.client,time:Date.now(),result}));
  let server;
  try {
    server = createServer({...credentials(dir,cfg),requestCert:true,handshakeTimeout:timeout,
      requestTimeout:timeout,headersTimeout:timeout,maxHeaderSize:4096},async(req,res)=>{
      res.setHeader('cache-control','no-store');
      res.setHeader('connection','close');
      try {
        await accept(req,cfg,db);
        res.writeHead(204).end();
        report('STORED');
      } catch {
        res.writeHead(400).end();
        report('REJECTED');
      }
    });
    server.on('tlsClientError',()=>report('TLS_REJECTED'));
    server.on('secureConnection',socket=>{
      const timer = setTimeout(()=>socket.destroy(),timeout);
      socket.once('close',()=>clearTimeout(timer));
    });
    server.maxConnections = 16;
    server.maxRequestsPerSocket = 1;
    server.on('close',()=>db.close());
    server.listen(cfg.port,cfg.address);
    return server;
  } catch (err) { db.close(); throw err; }
}

if (import.meta.main) {
  process.umask(0o077);
  const fail = () => {
    console.error('Summary transfer unavailable. Check private configuration, certificate and history.');
    process.exitCode = 1;
  };
  try {
    const [operation,dir] = process.argv.slice(2);
    check(process.argv.length === 4 && dir);
    if (operation === 'receive') {
      const server = receive(dir);
      server.once('error',fail);
      server.once('listening',()=>console.log('Ready'));
      for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>server.close());
    } else {
      check(operation === 'send' || operation === 'status');
      if (operation === 'send') {
        const result = await send(dir);
        if (result !== 'OK') process.exitCode = result === 'WAIT' ? 2 : 1;
        console.log(result);
      }
      console.log(JSON.stringify(status(dir)));
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'WeakSecretError') {
      console.error(error.message);
      process.exitCode = 1;
    } else {
      fail();
    }
  }
}
