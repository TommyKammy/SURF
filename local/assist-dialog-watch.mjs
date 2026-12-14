import { setupMonitor } from './assist-monitor-fixture.mjs';
import { dialogueClient } from './assist-dialog-fixture.mjs';
import { incident } from './assist-shadow-fixture.mjs';

export async function limitedDialogue(app,provider='local') {
  const setup=await setupMonitor(app,provider,true);
  const {open,send}=dialogueClient(setup.api,provider,4);
  async function answer(two=false) {
    const path=await open(two?{}:{title:'TypeScript の初回ビルド'});
    if (two) await send(path,1,'TypeScript');
    const {ticket}=await send(path,two?2:1,'TS2307');
    if (ticket.assist_dialog.state!=='answered') throw Error('Missing dialogue answer');
    return ticket.id;
  }
  return {...setup,open,send,clarify:answer};
}

export async function seedDialogueWatch(app) {
  const setup=await limitedDialogue(app);
  const {create,respond,open,send,clarify,report,example}=setup;
  // The direct reply dilutes the overall rate to 2/6. The dialogue-only
  // threshold must still stop the same grant at 2/5.
  await respond(await create(incident,4),'resolved');
  await send(await open(),1,'BuildRunner',{tried:'ジョブを再実行'});
  await send(await open(),1,'',{action:'human'});
  await clarify();
  for(let i=0;i<5;i++) await respond(await clarify(i%2===0),i<3?'resolved':'unresolved');
  const data=await report();
  if(data.mode!=='shadow'||!data.stops[0]?.dialogue) throw Error('Missing dialogue stop');
  await example(data.version);
  return setup;
}
