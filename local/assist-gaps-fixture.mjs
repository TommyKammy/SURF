import { seedAssistKnowledge } from './assist-knowledge-fixture.mjs';
import { client, settled } from './assist-shadow-fixture.mjs';
import { dialogueClient } from './assist-dialog-fixture.mjs';

export async function seedGaps(app) {
  const previous=await seedAssistKnowledge(app.url.origin);
  const {api,request}=await client(app);
  async function create(title,extra={}) {
    const {targetId:id}=await api('requester','tickets',{title,description:'手元で再現します。',
      kind:'incident',category:'other',impact:1,urgency:1,autoReply:'local',...extra});
    await settled(app.db,id);
    return id;
  }
  async function resolve(id,body) {
    const path='tickets/'+id;
    await api('agent',path+'/replies',{visibility:'public',body});
    await api('agent',path+'/replies',{visibility:'private',body:'内部専用の確認記録です。'});
    const {ticket:t}=await api('agent',path);
    await api('agent',path,{version:t.version,status:'resolved',category:t.category,impact:t.impact,urgency:t.urgency,
      groupId:t.group_id,assigneeId:t.assignee_id,tags:''},'PATCH');
  }
  const {open,send}=dialogueClient(api,'local');
  const path=await open({title:'予約の確定に失敗します'});
  await send(path,1,'RoomBoard');
  await send(path,2,'RB410');
  const extra=await create('RoomBoard で ＲＢ４１０ が出ます',{kind:'request'});
  const id=await create('RB410 が出て会議室を予約できません');
  const steps='RoomBoard で RB410 が出た場合は、予約一覧を更新してから空いている時間帯を選び直します。';
  await resolve(id,steps);
  await create('PaperDock のラベル印字がずれる');
  await create('ラベル印字の位置を PaperDock で調整したい');
  return {...previous,api,request,create,resolve,id,steps,extra};
}
