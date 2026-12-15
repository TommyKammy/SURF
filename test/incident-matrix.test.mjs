import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ok, site } from './company-helpers.mjs';

test('each intake leaf survives conflicting routing while independent actions still apply', async t => {
  const {call,login} = await site(t,'lab',{intake:true});
  const admin = await login('admin');
  const requester = await login('requester');
  const config = await ok(await call('incident-options',requester));
  const {draft} = await ok(await call('automation',admin));
  const rule = (name,actions) => ({
    id:crypto.randomUUID(), name, enabled:true, trigger:'ticket.created', stop:false,
    conditions:{keywords:['vpn']}, actions,
  });
  const saved = await ok(await call('automation/draft',admin,{
    version:draft.version, rules:[rule('VPN route',{groupId:'platform'}),rule('VPN priority',{priority:2})],
  },'PUT'));
  await ok(await call('automation/publish',admin,{draftVersion:saved.draft.version}));

  const base = {title:'VPN demo', description:'Synthetic', impact:1, urgency:1,
    intakeVersion:config.version, topic:'network'};
  let count = 0;
  for (const [classification,branches] of Object.entries(config.tree)) {
    const children = Object.entries(branches);
    if (!children.length) children.push([undefined,[]]);
    for (const [subcategory,items] of children) {
      for (const item of items.length ? items : [undefined]) {
        const {ticket} = await ok(await call('tickets',requester,{...base,classification,subcategory,item}));
        assert.equal(ticket.group_id,'helpdesk');
        assert.equal(ticket.priority,2);
        assert.deepEqual(ticket.intake.path,[classification,subcategory,item].filter(Boolean));
        count++;
      }
    }
  }
  assert.equal(count,52);
  assert.equal(config.applications.length,23);
  for (const {name,department} of config.applications) {
    const {ticket} = await ok(await call('tickets',requester,{...base,topic:'app',application:name}));
    const expected = ['b-ridge','SAP'].includes(name) ? 'app-lg'
      : ['Alchemia','SSRS'].includes(name) ? 'app-cs' : 'helpdesk';
    assert.equal(ticket.group_id,expected,name);
    assert.equal(ticket.intake.department,department ?? null,name);
  }
});
