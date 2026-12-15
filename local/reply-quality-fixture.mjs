import {setupReplySafety} from './policy-reply-fixture.mjs';
import {open} from './policy-auto-fixture.mjs';
import {prepare,answer} from './policy-followup-fixture.mjs';

export const report='reports/reply-quality';
export const review='assist/reply-review';
export function input({ticketId,replyId,version,replyCount},finding='content',stage='pending') {
  return {ticketId,replyId,version,replyCount,stage,finding};
}

// Exercise the exact thresholds: two requests out of five responses for
// the article, two reopenings out of five resolutions for the policy.
export async function seed(app) {
  const setup=await setupReplySafety(app);
  const {api,open:ask}=setup;
  await prepare(api);
  const tickets=[];
  for(const policy of [false,true]) {
    for(let n=0;n<6;n++) {
      const row=policy?await open(api):await ask();
      tickets.push(row);
      if(n===5) continue;
      const {ticket}=await answer(api,row,n<2&&!policy?'unresolved':'resolved');
      if(n<2 && policy) await api('requester',row.path+'/resolution',{action:'reopen',version:ticket.version});
    }
  }
  const read=(query='')=>api('admin',report+query);
  const record=(data,key)=>api('admin',review,data,'PUT',key);
  return {...setup,read,record,tickets};
}
