import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

async function visit(t,s,role,hash,run) {
  await browser(t,async({cdp,evaluate,until})=>{
    const el=selector=>`document.querySelector(${JSON.stringify(selector)})`;
    const click=async selector=>{
      const node=el(selector);
      await until(`!!${node}?.offsetWidth && !${node}.disabled`);
      await evaluate(node+'.click()');
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+role+']');
    await until("location.hash==='#home'");
    await evaluate('location.hash='+JSON.stringify(hash));
    await run({cdp,evaluate,until,click,el});
  });
}

test('Nobita edits a personal draft and saves the reflected Markdown through SURF',
  {skip:!chromeAvailable},async t=>{
  const s=await site(t,'alpha');
  const agent=await s.login('agent');
  const path='desk/article-drafts';
  const {draft}=await ok(await s.call(path,agent,{
    title:'保存確認',category:'IT/保存',body:'本文です。',visibility:'company',
  }));
  await visit(t,s,'agent','#knowledge?mode=drafts&draft='+draft.id,async({cdp,evaluate,until,click,el})=>{
    await click('#draft-save [data-action=rich-draft]');
    const editor=el('[data-nobita-editor]')+"?.shadowRoot?.querySelector('[role=textbox][aria-multiline=true]')";
    await until('!!'+editor+'?.offsetWidth');
    await evaluate(`(()=>{const body=${editor};body.focus();
      const text=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
      while(text.nextNode()) if(text.currentNode.data==='本文です。'){
        window.getSelection().collapse(text.currentNode,0); return;
      }
      throw Error('Missing draft text');
    })()`);
    await cdp.send('Input.insertText',{text:'追記した'});
    await click('[data-nobita-action=apply]');
    const textarea=el('#draft-save [name=body]');
    assert.equal(await evaluate(textarea+'.value'),'追記した本文です。');
    await click('[data-nobita-mode=markdown]');
    await click('#draft-save .form-actions .primary');
    await until('!!'+textarea+'?.offsetWidth && !document.querySelector("#draft-save[aria-busy]")');
    const saved=await ok(await s.call(path+'/'+draft.id,agent));
    assert.equal(saved.draft.body,'追記した本文です。');
    assert.equal(saved.draft.version,draft.version+1);
  });
});

test('Draflow renders an approval canvas and returns its layout to the service form',
  {skip:!chromeAvailable},async t=>{
  const s=await site(t,'alpha');
  await visit(t,s,'admin','#workflows',async({click,el,evaluate,until})=>{
    await click('[data-designer=new]');
    await click('[data-designer=open-canvas]');
    const root=el('[data-canvas-host]')+'?.shadowRoot';
    await until('!!'+root+'?.querySelector(".editor")?.offsetWidth');
    assert.ok(await evaluate(root+'.adoptedStyleSheets.length>0 || !!'+root+'.querySelector("style")?.sheet'));
    await click('[data-canvas-action=apply]');
    await until('!'+el('[data-canvas-host]'));
    const layout=JSON.parse(await evaluate(el('[data-prop=canvas]')+'.value'));
    assert.ok(Object.keys(layout.positions).length);
  });
});
