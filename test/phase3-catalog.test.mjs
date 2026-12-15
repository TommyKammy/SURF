import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ok,site} from './company-helpers.mjs';
import {catalog,additionalForms,publishAdditionalForms} from '../local/phase3-catalog.mjs';
import {publishContractors} from '../local/contractor-demo.mjs';

function sample(f) {
  if(f.key==='owner') return 'service-owner';
  if(f.key==='target') return 'test-12';
  if(f.type==='date') return f.key==='end'?'2029-06-30':'2029-01-01';
  if(f.type==='checkbox') return true;
  if(f.type==='select') return f.options[0];
  if(f.type==='multiselect') return f.options.slice(0,2);
  return 'Synthetic';
}

test('company pilot publishes 23 forms, validates answers, pins revisions and creates one ticket per final approval',async t=>{
  const s=await site(t,'alpha',{contractorDemo:true,approvers:['manager','service-owner']});
  const admin=await s.login('admin'),user=await s.login('requester');
  const post=(path,body,method)=>s.call(path,admin,body,method).then(ok);
  await publishContractors(post,{identity:true});
  await publishAdditionalForms(post);
  const ids=new Set();
  for(const spec of catalog) {
    const itemId=[11,12].includes(spec.row)?spec.itemId.slice(6):spec.itemId;
    const {item}=await ok(await s.call('catalog/'+itemId,user));
    const answers=Object.fromEntries(item.form_fields.filter(f=>f.required).map(f=>[f.key,sample(f)]));
    const submit=(data)=>s.call('requests',user,{itemId,revision:1,answers:data});
    assert.equal((await submit({...answers,subject:''})).status,400,itemId);
    if(answers.delivery) {
      assert.equal((await submit({...answers,address:''})).status,400,itemId);
      answers.delivery='手渡し';
      delete answers.address;
    }
    if(answers.owner) assert.equal((await submit({...answers,owner:'agent'})).status,400);
    if(itemId==='trial-exception') assert.equal((await submit({...answers,end:'2028-02-01'})).status,400);
    const {targetId}=await ok(await submit(answers));
    const path='requests/'+targetId;
    if(itemId==='trial-zoom'){
      const {itemId:ignored,...copy}=additionalForms().find(i=>i.itemId===itemId);
      const draft=await ok(await s.call('catalog-designer/'+itemId+'/draft',admin,
        {...copy,title:'New Zoom',version:0,baseRevision:1},'PUT'));
      await post('catalog-designer/'+itemId+'/publish',{draftVersion:draft.draft.version,expectedRevision:1});
      assert.equal((await ok(await s.call('catalog/'+itemId,user))).item.title,'New Zoom');
    }
    const read=async()=>(await ok(await s.call(path,user))).request;
    const request=await read();
    assert.equal(request.revision,1);
    assert.equal(request.title,item.title);
    const roles=spec.roles.map(role=>role==='上長'?'manager':role==='基盤'?'platform-agent':'service-owner');
    assert.deepEqual(request.route.steps.map(step=>step.approver_id),roles,itemId);
    assert.equal((await s.call(path+'/decision',user,{version:1,decision:'approve'})).status,403);
    for(const [i,role] of roles.entries()){
      assert.equal((await read()).ticket,null);
      const cookie=await s.login(role);
      const key=crypto.randomUUID();
      const approve=()=>s.call(path+'/decision',cookie,{version:i+1,decision:'approve'},'POST',key).then(ok);
      await approve();
      assert.equal((await approve()).replay,true);
    }
    const final=await read();
    assert.equal(final.state,'approved');
    ids.add(final.ticket.id);
    const group=await s.db.prepare('SELECT group_id FROM tickets WHERE id=?').bind(final.ticket.id).first('group_id');
    const rows=await s.db.prepare(`SELECT t.assignee_id,t.group_id,t.parent_ticket_id FROM tickets t
      WHERE t.id=? OR t.parent_ticket_id=?`).bind(final.ticket.id,final.ticket.id).all();
    assert.equal(rows.results.length,[11,12].includes(spec.row)?1:3,itemId);
    for (const task of rows.results) {
      assert.equal(task.group_id,group);
      assert.ok(task.assignee_id,itemId);
    }
    assert.equal(group,spec.group==='基盤'?'platform':'helpdesk');
  }
  assert.equal(ids.size,23);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_contract_jobs').first('n'),2);
});
