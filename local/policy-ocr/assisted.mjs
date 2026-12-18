// Synthetic, disposable SURF runtime only. No live model credentials or documents.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromeAvailable, launchChrome, sleep, stopChrome } from '../../test/chrome.mjs';
import { client } from '../assist-shadow-fixture.mjs';
import { openCase } from '../assist-regulations-fixture.mjs';
import { server, unexpected } from './fixture-server.mjs';
import { score } from './metrics.mjs';

const loan = ['第12条 貸出期間','モバイルルーターの貸出は最長7日間です。','第三者への転貸は禁止する。'];
const sha = value => createHash('sha256').update(value).digest('hex');
export const searchPath = 'policies/search?' + new URLSearchParams({q:'モバイルルーター 貸出',mode:'hybrid'});

// Keep the external-review sample separate from the staff-only loan demo.
export const buildLines=['第12条 ビルドログの保存期間','ビルドログの保存期間は最長7日間です。',
  'ビルドログの社外公開は禁止する。','第13条 テスト結果','テスト結果は開発部で管理する。'];
export const seedOCR = app => approveScan(app,false);
export const seedBuildScan = app => approveScan(app,true);

async function approveScan(app,coding) {
  const lines=coding ? buildLines : loan;
  const fields=coding ? {code:'OCR-029',title:'開発環境運用規程'} : {code:'OCR-028',title:'貸与端末運用規程'};
  const search=coding ? 'policies/search?'+new URLSearchParams({q:'ビルドログ 保存期間',mode:'hybrid'}) : searchPath;
  if (!chromeAvailable) throw Error('SURF_CHROME_BIN に Chrome の実行ファイルを指定してください。');
  const profile = await mkdtemp(join(tmpdir(), 'surf-ocr-assist-'));
  const { api,request } = await client(app);
  const { origin } = app.url;
  let chrome, cdp;
  try {
    await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
    ({ chrome, cdp } = await launchChrome(profile));
    const fixture = 'http://127.0.0.1:' + server.address().port;
    const errors=[];
    cdp.on('Network.requestWillBeSent', ({request:r})=>{
      if (!r.url.startsWith('data:') && ![origin,fixture].includes(new URL(r.url).origin)) errors.push('external request');
    });
    cdp.on('Runtime.exceptionThrown', ({exceptionDetails})=>errors.push(exceptionDetails.text));
    async function read(expression) {
      const r = await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    }
    async function wait(expression) {
      const deadline = Date.now()+30000;
      while (!await read(expression).catch(()=>false)) {
        if (Date.now()>deadline) assert.fail(expression+' '+await read('document.body.innerText.slice(-450)'));
        await sleep(60);
      }
    }
    const click = selector => read(`document.querySelector('${selector}').click()`);
    await cdp.send('Page.navigate',{url:fixture});
    await wait("!!document.querySelector('link[rel=stylesheet]')?.sheet");
    await read(`import('/fixtures.mjs').then(m=>m.prepare(${JSON.stringify([{lines,resolution:300}])}))`);
    const {data:bytes} = await cdp.send('Page.printToPDF',{preferCSSPageSize:true,printBackground:true});
    const pdf = Buffer.from(bytes,'base64');
    await cdp.send('Page.navigate',{url:origin});
    await wait("!!document.querySelector('[data-action=login][data-id=admin]')");
    await click('[data-action=login][data-id=admin]');
    await wait("!!document.querySelector('#nav a')");
    await read("location.hash='#policies/new'");
    await wait("!!document.querySelector('#policy-import')");
    await read(`{
      window.f=document.querySelector('#policy-import').elements;
      for(const [k,v] of Object.entries({...${JSON.stringify(fields)},edition:'1.0',owner:'IT',reviewer:'agent',audience:'company'})) f[k].value=v;
      f.ai.click();
      if(${coding}) f.external.click();
      const dt=new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob('${bytes}'),c=>c.charCodeAt(0))],'${coding?'build':'loan'}.pdf',{type:'application/pdf'}));
      f.original.files=dt.files;
      f.original.dispatchEvent(new Event('change',{bubbles:true}));
    } true`);
    await wait("!!document.querySelector('.pdf-frame canvas') && !f.preview.readOnly");
    assert.match(await read("document.querySelector('[data-method]').innerText"),/OCR/);
    const extracted=await read('f.preview.value');
    const keyTerms=coding ? ['第12条','ビルドログ','7日間','禁止する','第13条'] : ['第12条','モバイルルーター','7日間','禁止する'];
    const ocrScore=score({lines,terms:keyTerms},extracted);
    assert.deepEqual(ocrScore.missing,[],`OCR missed key terms: ${JSON.stringify(ocrScore)}`);
    assert.ok(ocrScore.errors<=3,`OCR error count too high (${ocrScore.errors}/${ocrScore.chars}): ${extracted}`);
    // Inject a repeatable transcription error after real OCR, then correct
    // against the source (including any platform rasterizer OCR drift).
    // Never present the injected value as a measured error.
    await read(`window.edit=text=>{f.preview.value=text;f.preview.dispatchEvent(new Event('input',{bubbles:true}));}; edit(f.preview.value.replace('7日間','70日間'))`);
    assert.ok(await read("[...document.querySelectorAll('.pdf-terms button')].some(b=>b.textContent==='70日間')"));
    await click('[name=pdfChecked]');
    await read(`edit(${JSON.stringify(lines.join('\n'))})`);
    assert.ok(await read('!f.pdfChecked.checked && !f.pdfChecked.checkValidity()'));
    const body=await read('f.preview.value');
    assert.equal(body.replace(/\s/gu,''),lines.join('').replace(/\s/gu,''));
    await click('[name=pdfChecked]');
    await click('#policy-import [type=submit]');
    await wait("document.querySelector('.policy-sheet h1')?.innerText==="+JSON.stringify(fields.title));
    const row=await app.db.prepare('SELECT id,sha256,body_sha256,allow_ai,allow_external FROM policy_versions WHERE code=?').bind(fields.code).first();
    const id=row.id;
    assert.equal(row.sha256,sha(pdf));
    assert.equal(row.body_sha256,sha(body));
    assert.equal(row.allow_ai,1);
    assert.equal(row.allow_external,Number(coding));
    assert.equal((await api('requester',search)).items.length,0);
    if(!coding) assert.equal((await openCase(api)).suggestion.policy,undefined);
    assert.equal((await request('requester','policies/'+id)).status,404);
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({persona:'agent'})}).then(r=>r.ok)`);
    await cdp.send('Page.navigate',{url:origin+'/?agent#policies/'+id+'?view=review'});
    await wait("!!document.querySelector('button[value=approved]')");
    assert.ok(await read("document.querySelector('.body-text').textContent.includes('7日間')"));
    await click('.policy-decision input[type=checkbox]');
    await click('button[value=approved]');
    await wait("!!document.querySelector('#main .empty')");
    const hits=await api('requester',search);
    assert.equal(hits.items.length,1);
    const hit=hits.items[0];
    assert.deepEqual([hit.id,hit.clause.ordinal,hit.clause.article,hit.body_sha256],[id,1,'第12条',sha(body)]);
    assert.equal((await api('requester','policies/search?q='+encodeURIComponent('70日間'))).items.length,0);
    if(coding) {
      assert.deepEqual([...errors,...unexpected],[]);
      return {api,request,id,body,bytes,sha:sha(body)};
    }
    const ticket=await openCase(api);
    assert.equal(ticket.provider,'local');
    const s=ticket.suggestion;
    assert.equal(s.action,'answer');
    assert.deepEqual([s.policy.id,s.policy.sha,s.policy.ordinal,s.policy.article,s.policy.quote],[id,sha(body),1,'第12条',body]);
    assert.equal(s.draft,body+'\n【貸与端末運用規程 / OCR-028 / 1.0 (#1) / 第12条】');
    assert.deepEqual((await api('requester',ticket.path)).replies,[]);
    await read(`location.hash='#tickets?id=${ticket.id}'`);
    await wait("!!document.querySelector('[data-policy-source]')");
    assert.equal(await read("document.querySelector('[data-policy-source]').getAttribute('href')"),'#policies/'+id+'?view=search&clause=1');
    await click('[data-assist-insert]');
    assert.equal(await read("document.querySelector('#reply textarea[name=body]').value"),s.draft);
    assert.deepEqual([...errors,...unexpected],[]);
    return {api,request,id,body,bytes,ticket};
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    server.close();
    await rm(profile,{recursive:true,force:true});
  }
}
