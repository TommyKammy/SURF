import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Holds the background run after ticket creation until a row appears in
// test_release. Without that row the run never starts, so a slow test fails
// instead of passing in another order. It matches the shape of the call, not the minified names.
export async function heldWorker() {
  const path = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const built = await readFile(path, 'utf8');
  const hook = /\.afterCreate\(\(\)=>([\w$]+\([^()]*\.targetId,[^()]*\))\)/g;
  assert.equal([...built.matchAll(hook)].length, 1);
  const held = built.replace(hook, (_, run) => `.afterCreate(async()=>{for(let i=0;i<400;i++){
    if(await testEnv.DB.prepare("SELECT 1 FROM test_release").first())return ${run};
    await new Promise(r=>setTimeout(r,50));}console.error('test: the held run was never released')})`);
  return [{ type: 'ESModule', path, contents: `import { env as testEnv } from 'cloudflare:workers';${held}` }];
}
