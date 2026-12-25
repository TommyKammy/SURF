import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { server } from '../local/policy-ocr/fixture-server.mjs';
import { chromeAvailable, describePage, launchChrome, stopChrome, sleep } from './chrome.mjs';

const installed = existsSync(new URL('../local/policy-ocr/node_modules/pdfjs-dist/build/pdf.min.mjs', import.meta.url));
test('OCR assets expose only the browser files and scope WebAssembly to the two workers', async t => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const get = (path, method='GET') => fetch(new URL(path, app.url), {method});
  for (const file of ['package.json', 'ocr/package.json', 'pdf/build/pdf.mjs', 'pdf/wasm/quickjs-eval.wasm',
    'lang/rus.traineddata.gz', 'core/tesseract-core.js','pdf/build/pdf.min.mjs.map']) {
    assert.equal((await get('/policy-ocr/'+file)).status,404,file);
  }
  assert.equal((await get('/policy-ocr/ocr/worker.min.js','POST')).status,404);
  assert.doesNotMatch((await get('/')).headers.get('content-security-policy'),/wasm-unsafe-eval/);
  if (!installed) return;
  for (const file of ['pdf/build/pdf.worker.min.mjs','ocr/worker.min.js','pdf/build/pdf.min.mjs','lang/jpn.traineddata.gz']) {
    const response = await get('/policy-ocr/'+file,'HEAD');
    assert.equal(response.status,200,file);
    assert.equal(response.headers.get('content-security-policy').includes('wasm-unsafe-eval'),file.includes('worker.'));
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
  }
});

test('browser PDF import keeps the original, edits the transcript and requires independent approval', {
  timeout:150000, skip:!installed ? 'Run npm run setup:policy-ocr' : !chromeAvailable && 'Set SURF_CHROME_BIN',
}, async () => {
  const profile = await mkdtemp(join(tmpdir(),'surf-ocr-import-'));
  const unexpected=[], requests=[], errors=[];
  let chrome, cdp, app;
  try {
    await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
    ({ chrome, cdp } = await launchChrome(profile));
    async function read(expression) {
      const r = await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    }
    async function wait(expression) {
      const deadline=Date.now()+30000;
      while (!await read(expression).catch(()=>false)) {
        if (Date.now()>deadline) assert.fail(expression+' '+await read('document.body.innerText.slice(-700)')+' '+errors.join(' ')+'\n'+await describePage(read));
        await sleep(60);
      }
    }
    const click = selector => read(`document.querySelector('${selector}').click()`);
    await cdp.send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port});
    await wait("!!document.querySelector('link[rel=stylesheet]')?.sheet");
    await read("import('/fixtures.mjs').then(m=>m.prepare())");
    const print = async pageRanges => (await cdp.send('Page.printToPDF',{preferCSSPageSize:true,printBackground:true,pageRanges})).data;
    const direct=await print('1'), mixed=await print('1-3,7');
    app=await start({outboundService:()=>{unexpected.push('outbound');return new Response(null,{status:403});}});
    const {origin}=app.url;
    cdp.on('Network.requestWillBeSent',({request})=>{
      if (!request.url.startsWith(origin+'/') && !request.url.startsWith('data:')) unexpected.push(request.url.slice(0,90));
      requests.push([request.method,new URL(request.url).pathname]);
    });
    cdp.on('Log.entryAdded',({entry})=>{
      if (entry.url===origin+'/api/v1/me' && entry.text.includes('401')) return; // login screen
      if (entry.level==='error' && !entry.text.startsWith('Warning: Parameter not found:')) errors.push(entry.text.slice(0,120));
    });
    cdp.on('Runtime.exceptionThrown',({exceptionDetails})=>errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text));
    await cdp.send('Page.navigate',{url:origin});
    await wait("!!document.querySelector('[data-action=login][data-id=admin]')");
    await click('[data-action=login][data-id=admin]');
    await wait("!!document.querySelector('#nav a')");
    await read("location.hash='#policies/new'");
    await wait("!!document.querySelector('#policy-import')");
    assert.ok(!requests.some(([,p])=>p.startsWith('/policy-ocr/')));
    await read(`window.choose=(field,name,base64)=>{
      const dt=new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],name));
      const input=document.querySelector('#policy-import').elements[field];
      input.files=dt.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    };`);
    const choose=(name,data,field='original')=>read(`choose('${field}','${name}','${data}')`);
    const bind=()=>read(`window.f=document.querySelector('#policy-import').elements;
      window.panel=document.querySelector('.policy-extract');window.ready=()=>!f.preview.readOnly && !f.transcript.required;true`);
    await bind();
    await choose('text.pdf',direct);
    await wait('ready()');
    assert.ok(await read("f.preview.value.includes('適用範囲') && panel.innerText.includes('OCR 0')"));
    assert.ok(!requests.some(([,p])=>/^\/policy-ocr\/(ocr|lang|core)\//.test(p)));
    await click('[data-retry]');
    await choose('manual.txt',Buffer.from('アナウンス').toString('base64'));
    await wait("f.preview.value==='アナウンス' && !document.querySelector('.pdf-review') && f.preview.readOnly");
    await choose('cancel.pdf',mixed);
    await wait("panel.innerText.includes('OCR') && !f.stopPdf.hidden");
    await click('[name=stopPdf]');
    assert.ok(await read("f.preview.value==='' && f.transcript.required && panel.innerText.includes('中止')"));
    await choose('attach.pdf',mixed);
    await choose('override.txt',Buffer.from('手動で確認した本文').toString('base64'),'transcript');
    await wait("f.preview.value==='手動で確認した本文' && f.preview.readOnly");
    await choose('retry.pdf',mixed);
    await wait("panel.innerText.includes('OCR') && !f.stopPdf.hidden");
    await choose('replacement.txt',Buffer.from('差し替え用本文').toString('base64'),'transcript');
    await wait("f.preview.value==='差し替え用本文' && f.preview.readOnly");
    await choose('bad.pdf',Buffer.from('%PDF-1.7').toString('base64'));
    await wait("panel.innerText.includes('自動抽出できません') && f.transcript.required && !f.preview.value");
    await choose('note.docx',Buffer.from('PK').toString('base64'));
    assert.ok(await read("f.transcript.required && panel.hidden && f.preview.readOnly"));
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await read("location.hash='#policies/new?lang=en'");
    await wait("document.querySelector('#main h1')?.innerText==='Import policy'");
    await bind();
    await choose('policy.pdf',mixed);
    await wait("panel.innerText.includes('Running OCR') && panel.querySelector('progress').max===4");
    await wait('ready()');
    assert.ok(await read("panel.innerText.includes('OCR 3') && panel.innerText.includes('Pages without readable text 4')"));
    const page = async n => {
      await read(`{const select=document.querySelector('[data-page]');select.value='${n}';select.dispatchEvent(new Event('change',{bubbles:true}));} true`);
      await wait("!!document.querySelector('.pdf-frame canvas')");
    };
    await read("window.edit=text=>{f.preview.value=text;f.preview.dispatchEvent(new Event('input',{bubbles:true}));};true");
    await wait("!!document.querySelector('.pdf-frame canvas')");
    assert.ok(await read("f.preview.value.includes('適用範囲')"));
    await read("edit(f.preview.value+'\\n追加の確認事項')");
    await click('[data-forward]');
    await wait("!!document.querySelector('.pdf-frame canvas')");
    assert.ok(await read("f.preview.value.includes('保存してはならない') && !f.preview.value.includes('VPN')"));
    await click('[data-zoom]');
    assert.ok(await read("document.querySelector('[data-sheet]').classList.contains('pdf-large')"));
    await click('[data-zoom]');
    await read("[...document.querySelectorAll('.pdf-terms button')].find(el=>el.textContent==='30日').click()");
    assert.equal(await read("f.preview.value.slice(f.preview.selectionStart,f.preview.selectionEnd)"),'30日');
    await read("window.unedited=f.preview.value;edit(unedited.replace('30日','60日'))");
    await click('[name=pdfChecked]');
    await click('[data-retry]');
    assert.ok(await read("f.preview.readOnly && document.querySelector('#policy-import [type=submit]').disabled"));
    await click('[data-dismiss]');
    assert.ok(await read("!f.preview.readOnly && f.preview.value.includes('60日')"));
    await click('[data-retry]');
    await wait("!document.querySelector('[data-apply]').hidden");
    assert.ok(await read("document.querySelector('.pdf-proposal pre').textContent.includes('30日') && f.preview.value.includes('60日')"));
    await click('[data-dismiss]');
    assert.ok(await read("f.pdfChecked.checked && f.preview.value.includes('60日')"));
    await click('[data-retry]');
    await wait("!document.querySelector('[data-apply]').hidden");
    await click('[data-apply]');
    assert.ok(await read("!f.pdfChecked.checked && f.preview.value.includes('30日') && document.querySelector('[data-method]').textContent.includes('300 dpi')"));
    await page(3);
    assert.ok(await read("f.preview.value.includes('VPN')"));
    assert.ok(await read("document.querySelectorAll('[data-sheet] rect').length>0 && document.querySelector('[data-confidence]').textContent.includes('80')"));
    await page(4);
    await click('[data-retry]');
    await wait("document.querySelector('.pdf-proposal strong').innerText.includes('No text detected')");
    assert.ok(await read("!f.preview.value && document.querySelector('[data-apply]').hidden"));
    await click('[data-dismiss]');
    await page(1);
    assert.ok(await read("f.preview.value.includes('追加の確認事項')"));
    await page(2);
    assert.ok(await read("document.querySelector('[data-pdf-raw] pre').textContent.includes('し て')"));
    await read("document.querySelector('.policy-extract').scrollIntoView({block:'center'})");
    await click('[data-pdf-raw] summary');
    for (const width of [1440,768,375,320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
      assert.ok(await read("['#main','.policy-sheet','.policy-extract','.pdf-review','.pdf-panes','[data-pdf-raw]'].every(s=>{const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1})"),'overflow '+width);
    }
    await read(`for (const [key,value] of Object.entries({code:'OCR-26',title:'OCR検証',edition:'1',owner:'IT',reviewer:'agent',audience:'company'})) f[key].value=value;`);
    await click('[name=pdfChecked]');
    await read("window.body=f.preview.value;edit('規'.repeat(140000))");
    assert.ok(await read("!f.pdfChecked.checked && !f.pdfChecked.checkValidity()"));
    await click('[name=pdfChecked]');
    await click('#policy-import [type=submit]');
    await wait("!document.querySelector('#policy-import .form-error').hidden");
    await read("edit(body.replace('30日','45日'))");
    assert.equal(requests.filter(([method,path])=>method==='POST' && path==='/api/v1/policies').length,0);
    await click('[data-combined] summary');
    await wait("document.querySelector('[data-combined] pre').textContent.includes('45日')");
    const text=await read("document.querySelector('[data-combined] pre').textContent");
    assert.ok(text.includes('追加の確認事項') && text.includes('45日') && text.includes('VPN') && !text.includes('60日'));
    await click('[name=pdfChecked]');
    await click('#policy-import [type=submit]');
    await wait("document.querySelector('.policy-sheet h1')?.innerText==='OCR検証'");
    const row=await app.db.prepare("SELECT id,body,sha256,allow_ai FROM policy_versions WHERE code='OCR-26'").first();
    assert.equal(row.body,text);
    assert.equal(row.sha256,createHash('sha256').update(Buffer.from(mixed,'base64')).digest('hex'));
    assert.equal(row.allow_ai,0);
    const count=async()=> (await app.db.prepare('SELECT count(*) AS n FROM policy_clauses WHERE version_id=?').bind(row.id).first()).n;
    assert.equal(await count(),0);
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({persona:'agent'})}).then(r=>r.ok)`);
    await cdp.send('Page.navigate',{url:origin+'/?agent#policies/'+row.id+'?view=review'});
    await wait("!!document.querySelector('button[value=approved]')");
    assert.ok(await read("document.querySelector('.body-text').innerText.includes('45日')"));
    await click('.policy-decision input[type=checkbox]');
    await click('button[value=approved]');
    await wait("!document.querySelector('button[value=approved]') && !!document.querySelector('#main .empty')");
    assert.equal(await count(),3);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    server.close();
    await rm(profile,{recursive:true,force:true});
  }
});
