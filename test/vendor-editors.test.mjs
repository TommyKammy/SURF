import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

async function visits(t,s,role,run) {
  await browser(t,async({cdp,evaluate,until,go,rerender,signIn})=>{
    const el=selector=>`document.querySelector(${JSON.stringify(selector)})`;
    const click=async selector=>{
      const node=el(selector);
      await until(`!!${node}?.offsetWidth && !${node}.disabled`);
      await evaluate(node+'.click()');
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await signIn(role);
    await run({cdp,evaluate,until,go,rerender,click,el});
  });
}

async function visit(t,s,role,hash,run) {
  await visits(t,s,role,async tools=>{
    await tools.go(hash);
    await run(tools);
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

test('Nobita code containing backticks survives saving, preview and publication',
  {skip:!chromeAvailable},async t=>{
  const s=await site(t,'alpha');
  const agent=await s.login('agent');
  const path='desk/article-drafts';
  const original=['```text','手順','ABC','# 確認用','```','','注意事項','`AXB`'].join('\n');
  const expected=['````text','手順','```','# 確認用','````','','注意事項','``A`B``'].join('\n');
  const html='<pre><code>手順\n```\n# 確認用</code></pre><p>注意事項</p><p><code>A`B</code></p>';
  const {draft}=await ok(await s.call(path,agent,{
    title:'コード例',category:'IT',body:original,visibility:'company',
  }));
  await visit(t,s,'agent','#knowledge?mode=drafts&draft='+draft.id,async({cdp,evaluate,until,click,el})=>{
    await click('#draft-save [data-action=rich-draft]');
    const editor=el('[data-nobita-editor]')+"?.shadowRoot?.querySelector('[role=textbox][aria-multiline=true]')";
    await until('!!'+editor+'?.offsetWidth');
    for(const [from,text] of [['ABC','```'],['X','`']]){
      await evaluate(`(()=>{
        const body=${editor};
        body.focus();
        const walk=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
        while(walk.nextNode()){
          const node=walk.currentNode;
          const i=node.data.indexOf(${JSON.stringify(from)});
          if(i<0) continue;
          window.getSelection().setBaseAndExtent(node,i,node,i+${from.length});
          return;
        }
        throw Error(body.innerText);
      })()`);
      await cdp.send('Input.insertText',{text});
    }
    await click('#draft-save .form-actions .primary');
    await until('!document.querySelector("#draft-save[aria-busy]") && !!document.querySelector("#draft-save [name=body]")?.offsetWidth');
    await click('#draft-save details summary');
    await until('!!'+el('#markdown-preview')+'?.offsetWidth');
    assert.equal(await evaluate(el('#markdown-preview')+'.innerHTML'),html);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#markdown-preview p code')).whiteSpace"),'pre-wrap');
  });
  const {draft:saved}=await ok(await s.call(path+'/'+draft.id,agent));
  assert.equal(saved.version,draft.version+1);
  assert.equal(saved.body,expected);
  const {targetId}=await ok(await s.call('articles',await s.login('admin'),{
    title:saved.title,category:saved.category,body:saved.body,visibility:'company',publication:'publish',
  }));
  await visit(t,s,'requester','#knowledge?id='+targetId,async({el,evaluate,until})=>{
    const article=el('.article-panel .markdown, .article .markdown');
    await until('!!'+article+'?.offsetWidth');
    assert.equal(await evaluate(article+'.innerHTML'),html);
  });
});

const rangeScenarios=[
  {
    id:'A',
    body:['- 開始','- 親','  - 子1','  - 子2','    - 孫','- 最後'].join('\n'),
    after:{
      backspace:['- 開1','  - 子2','    - 孫','- 最後'].join('\n'),
      input:['- 開入力1','  - 子2','    - 孫','- 最後'].join('\n'),
      paste:['- 開貼付1','  - 子2','    - 孫','- 最後'].join('\n'),
    },
  },
  {
    id:'B',
    body:['- 開始','  - 子1','    - 孫','  - 子2'].join('\n'),
    after:{
      backspace:['- 開1','  - 孫','  - 子2'].join('\n'),
      input:['- 開入力1','  - 孫','  - 子2'].join('\n'),
      paste:['- 開貼付1','  - 孫','  - 子2'].join('\n'),
    },
  },
];
const rangeOperations=[{name:'backspace'},{name:'input',text:'入力'},{name:'paste',text:'貼付'}];

test('Nobita nested range deletion keeps unselected rows in order',
  {skip:!chromeAvailable},async t=>{
  const s=await site(t,'alpha');
  const agent=await s.login('agent');
  const path='desk/article-drafts';
  const cases=[];
  for(const scenario of rangeScenarios){
    for(const operation of rangeOperations){
      const {draft}=await ok(await s.call(path,agent,{
        title:`範囲削除${scenario.id}-${operation.name}`,category:'IT/範囲',body:scenario.body,visibility:'company',
      }));
      cases.push({
        scenario,operation,draft,expected:scenario.after[operation.name],
      });
    }
  }
  await visits(t,s,'agent',async({cdp,evaluate,until,go,click,el})=>{
    const editor=el('[data-nobita-editor]')+"?.shadowRoot?.querySelector('[role=textbox][aria-multiline=true]')";
    for(const {scenario,operation,draft,expected} of cases){
      await t.test(`${scenario.id} ${operation.name}`,async()=>{
        await go('#knowledge?mode=drafts&draft='+draft.id);
        await click('#draft-save [data-action=rich-draft]');
        await until('!!'+editor+'?.offsetWidth');
        await evaluate(`new Promise((resolve) => {
          const body=${editor};
          body.focus();
          const find=(text)=>{
            const walk=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
            while(walk.nextNode()) if(walk.currentNode.data===text) return walk.currentNode;
            throw Error('Missing text: '+text);
          };
          const startNode=find('開始');
          const endNode=find('子1');
          const shadow=body.getRootNode();
          const matches=()=>{
            const selection=shadow.getSelection?.()??window.getSelection();
            return selection?.rangeCount===1
              &&selection.anchorNode===startNode&&selection.anchorOffset===1
              &&selection.focusNode===endNode&&selection.focusOffset===1;
          };
          const onChange=()=>{
            if(!matches()) return;
            document.removeEventListener('selectionchange',onChange);
            resolve(true);
          };
          document.addEventListener('selectionchange',onChange);
          window.getSelection().setBaseAndExtent(startNode,1,endNode,1);
        })`);
        if(operation.name==='backspace'){
          await cdp.send('Input.dispatchKeyEvent',{
            type:'rawKeyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8,
          });
          await cdp.send('Input.dispatchKeyEvent',{
            type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8,
          });
        }else if(operation.name==='input'){
          await cdp.send('Input.insertText',{text:operation.text});
        }else{
          await evaluate(`(()=>{
            const data=new DataTransfer();
            data.setData('text/plain',${JSON.stringify(operation.text)});
            const event=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data});
            if(!event.clipboardData) Object.defineProperty(event,'clipboardData',{value:data});
            ${editor}.dispatchEvent(event);
          })()`);
        }
        await click('[data-nobita-action=apply]');
        const textarea=el('#draft-save [name=body]');
        const markdown=await evaluate(textarea+'.value');
        await click('#draft-save [data-nobita-mode=markdown]');
        await click('#draft-save .form-actions .primary');
        await until('!!'+textarea+'?.offsetWidth && !document.querySelector("#draft-save[aria-busy]")');
        const saved=await ok(await s.call(path+'/'+draft.id,agent));
        assert.equal(markdown,expected,`${scenario.id} ${operation.name}`);
        assert.equal(saved.draft.body,expected);
        assert.equal(saved.draft.version,draft.version+1);
      });
    }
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
