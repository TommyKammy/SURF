// Disposable test CA. Nothing here is installed in a system trust store.
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { issueClient } from '../local/company-client.mjs';

export async function freePort() {
  const server = createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port} = server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}

export function config(dir,changes) {
  const file = join(dir,'transfer.json');
  const value = {...JSON.parse(readFileSync(file,'utf8')),...changes};
  writeFileSync(file,JSON.stringify(value));
  return value;
}

export async function pair(root,company='alpha',client='metrics',perMinute=30) {
  const base = join(root,company+'-'+client);
  mkdirSync(base,{mode:0o700});
  const openssl = (...args)=>execFileSync('openssl',args,{cwd:base,stdio:'pipe'});
  writeFileSync(join(base,'ca.cnf'),`[req]
distinguished_name=dn
x509_extensions=ca
[dn]
[ca]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
`);
  const generate = ['-new','-sha256','-nodes','-newkey','rsa:2048'];
  openssl('req',...generate,'-x509','-subj','/CN=SURF Test CA','-days','1','-config','ca.cnf',
    '-keyout','ca.key','-out','ca.pem');
  const sendDir = join(base,'send'), receiveDir = join(base,'receive');
  const fingerprints = {};
  for (const role of ['send','receive']) {
    const dir = join(base,role);
    mkdirSync(dir,{mode:0o700});
    const name = [role,client,company,'surf.internal'].join('.');
    writeFileSync(join(dir,'ca.pem'),readFileSync(join(base,'ca.pem')));
    writeFileSync(join(base,'leaf.cnf'),`basicConstraints=critical,CA:FALSE
extendedKeyUsage=${role==='send'?'clientAuth':'serverAuth'}
subjectAltName=DNS:${name}
keyUsage=critical,digitalSignature
`);
    openssl('req',...generate,'-subj','/CN='+name,'-keyout',role+'/tls.key','-out','leaf.csr');
    openssl('x509','-sha256','-req','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key',
      '-set_serial',role==='send'?'11':'12','-days','1','-extfile','leaf.cnf','-out',role+'/cert.pem');
    chmodSync(join(dir,'tls.key'),0o600);
    fingerprints[role] = new X509Certificate(readFileSync(join(dir,'cert.pem'))).fingerprint256.replaceAll(':','').toLowerCase();
  }
  const common = {company,client,port:await freePort(),address:'127.0.0.1'};
  writeFileSync(join(sendDir,'transfer.json'),JSON.stringify({...common,role:'send',peerSha256:fingerprints.receive}));
  writeFileSync(join(receiveDir,'transfer.json'),JSON.stringify({...common,role:'receive',peerSha256:fingerprints.send}));
  const issued = await issueClient({company,id:client,perMinute,expiresAt:Date.now()+3600000,output:join(sendDir,'report.key')});
  return {sendDir,receiveDir,issued,port:common.port};
}
