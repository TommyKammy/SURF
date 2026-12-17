// Offline, one cohort per file. Only counters and fixed labels leave this function.
// Do not derive active time from ticket timestamps or browser timings.
import { readFile } from 'node:fs/promises';

const roles = ['firstLine','secondLine','approval','rework'];
const outcomes = ['selfResolved','staffResolved','unconfirmed','handedOff','open'];
const assist = ['none','suggestion','autoReply','withheld','dialogue','department'];
const check = (valid, field) => {
  if (!valid) throw new Error(`測定票の ${field} を確認してください。`);
};

function fields(row, names, path) {
  check(row && typeof row==='object' && !Array.isArray(row)
    && Object.keys(row).length===names.length && names.every(key=>Object.hasOwn(row,key)),path);
}

// Null = unobserved, zero = observed absence of work. Missing time must never
// make the apparent cost per 100 contacts cheaper.
function measure(value, field) {
  check(value===null || (Number.isSafeInteger(value) && value>=0),field);
}
function total(values) {
  if (values.includes(null)) return null;
  const sum=values.reduce((a,b)=>a+b,0);
  check(Number.isSafeInteger(sum),'合計');
  return sum;
}
const round = n => Math.round(n*100)/100;

export function summarize(input) {
  fields(input,['source','variant','channel','sharedSeconds','cases'],'項目');
  const {source,variant,channel,sharedSeconds,cases}=input;
  check(['exercise','field'].includes(source),'source');
  check(['current','search','assistant'].includes(variant),'variant');
  check(['standard','structured','mail','chat','catalog','external'].includes(channel),'channel');
  fields(sharedSeconds,['knowledge','oversight','setup'],'sharedSeconds');
  for (const [k,v] of Object.entries(sharedSeconds)) measure(v,'sharedSeconds.'+k);
  check(Array.isArray(cases),'cases');
  const ids=new Set();
  for (const [i,c] of cases.entries()) {
    const row=`cases[${i}]`;
    fields(c,['number','assist','outcome','seconds','actions','reopened14d'],row);
    check(Number.isSafeInteger(c.number) && c.number>0 && !ids.has(c.number),row+'.number');
    ids.add(c.number);
    check(assist.includes(c.assist),row+'.assist');
    check(outcomes.includes(c.outcome),row+'.outcome');
    if (c.outcome==='handedOff') check(['autoReply','dialogue','department'].includes(c.assist),row+'.assist');
    if (['selfResolved','unconfirmed'].includes(c.outcome)) {
      check(c.assist==='autoReply',row+'.assist');
    }
    const resolved=['selfResolved','staffResolved'].includes(c.outcome);
    check(c.reopened14d===null || (resolved && typeof c.reopened14d==='boolean'),row+'.reopened14d');
    fields(c.seconds,[...roles,'requester'],row+'.seconds');
    fields(c.actions,['staff','requester'],row+'.actions');
    for (const key of ['seconds','actions']) {
      for (const [k,v] of Object.entries(c[key])) measure(v,`${row}.${key}.${k}`);
    }
  }
  const n=cases.length;
  const count=predicate=>cases.filter(predicate).length;
  const sums=(group,keys)=>Object.fromEntries(keys.map(k=>[k,total(cases.map(c=>c[group][k]))]));
  const seconds=sums('seconds',[...roles,'requester']);
  const direct=total(roles.map(k=>seconds[k]));
  const operating=total([direct,sharedSeconds.knowledge,sharedSeconds.oversight]);
  const per100=value=>n && value!==null ? round(value*100/n/60) : null;
  const resolved=count(c=>['selfResolved','staffResolved'].includes(c.outcome));
  const observed=count(c=>c.reopened14d!==null);
  const reopened=count(c=>c.reopened14d===true);
  const pending=count(c=>['unconfirmed','handedOff','open'].includes(c.outcome));
  // A resolved case with no final observation may still be in rework.
  // Keep it separate from open contacts without guessing which it is.
  const awaitingFollowup=resolved-observed;
  const ratesReady=n>0 && !pending && observed===resolved && operating!==null;
  const untouched=count(c=>c.outcome==='selfResolved' && c.reopened14d===false
    && c.actions.staff===0 && roles.every(k=>c.seconds[k]===0));
  return {
    source,variant,channel,contacts:n,
    outcomes:Object.fromEntries(outcomes.map(k=>[k,count(c=>c.outcome===k)])),
    assistance:Object.fromEntries(assist.map(k=>[k,count(c=>c.assist===k)])),
    seconds,sharedSeconds,actions:sums('actions',['staff','requester']),
    operatingMinutesPer100:ratesReady ? per100(operating) : null,
    includingSetupMinutesPer100:ratesReady ? per100(total([operating,sharedSeconds.setup])) : null,
    requesterMinutesPer100:ratesReady ? per100(seconds.requester) : null,
    pending,awaitingFollowup,missingWorkTime:operating===null,provisional:!ratesReady,
    quality:{resolved,observed,reopened,
      reopenPercent:ratesReady ? round(100*reopened/observed) : null,
      noStaffResolutionPercent:ratesReady && cases.every(c=>c.actions.staff!==null) ? round(100*untouched/n) : null},
  };
}

if (import.meta.main) {
  try {
    if (process.argv.length!==3) throw new Error('node local/workload.mjs <測定票.json>');
    let data;
    try { data=JSON.parse(await readFile(process.argv[2],'utf8')); }
    catch { throw new Error('測定票をJSONとして読み込めません。'); }
    console.log(JSON.stringify(summarize(data),null,2));
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
