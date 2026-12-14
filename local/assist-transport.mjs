import { randomUUID } from 'node:crypto';
import { endpoints } from '../src/assist-provider.ts';

// CLI-only. Callers validate the synthetic request and enforce their call cap.
export async function sendTrial(provider, key, body) {
  const headers = { 'Content-Type':'application/json', Authorization:'Bearer '+key };
  if (provider==='opencode-go') {
    headers['User-Agent']='SURF-dev-assist/0.1';
    headers['x-opencode-session']='ses_'+randomUUID();
  }
  const res=await fetch(endpoints[provider], {method:'POST', redirect:'manual', signal:AbortSignal.timeout(29000),
    headers, body:JSON.stringify(body)});
  // Strip provider cookies and diagnostics. Forward only the response
  // fields used by the Worker and aggregated usage counters.
  if (!res.ok) return new Response(null,{status:res.status});
  const {model,usage,choices}=await res.json();
  return Response.json({model,usage,choices});
}
