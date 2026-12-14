import { seedAssistShadow, settled, incident } from './assist-shadow-fixture.mjs';

export async function seedImprovement(app) {
  const setup=await seedAssistShadow(app);
  const {api,citation,ids}=setup;
  // Additional examples exercise the distinction between a missing article,
  // an existing article the search missed, and a protected human request.
  for (const [sample,reply] of [
    [{category:'device',kind:'request',title:'LabelWriter QX905',description:'用紙サイズの選択箇所を知りたいです。'},null],
    [{category:'device',title:'LabelWriter QX905',description:'余白はどこで調整できますか。'},null],
    [{category:'software',title:'Compiler TSX',description:'依存パッケージの準備方法を教えてください。'},citation],
    [{category:'software'},citation],
    [{category:'software',title:'VPN の接続について',description:'有人対応を希望します。'},null],
  ]) {
    const {targetId:id}=await api('requester','tickets',{...incident,...sample,autoReply:'local',shadowVersion:2});
    ids.push(id);
    await settled(app.db,id);
    await api('admin','tickets/'+id+'/replies',reply ?? {visibility:'public',body:'設定画面を確認します。詳しい状況をお知らせください。'});
  }
  return setup;
}
