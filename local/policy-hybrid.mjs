import { start } from './runtime.mjs';
import { seedHybrid, samples, extraSamples } from './policy-hybrid-fixture.mjs';
import { openCase } from './assist-regulations-fixture.mjs';

const evaluate=process.argv.includes('--evaluate');
const app=await start({port:evaluate?0:Number(process.env.SURF_PORT ?? 8814),
  embeddings:process.env.SURF_POLICY_EMBEDDINGS!=='0',outboundService:()=>new Response(null,{status:403})});
try {
  const {api}=await seedHybrid(app);
  if (evaluate) {
    for(const [set,cases] of Object.entries({development:samples,extra:extraSamples})) for(const mode of ['keyword','hybrid']){
      let correct=0,unrelated=0,wrong=0;
      for(const [query,expected] of cases) {
        const started=performance.now();
        const {items,engine}=await api('requester','policies/search?'+new URLSearchParams({mode,q:query}));
        const elapsed=performance.now()-started;
        const first=items[0]?.clause.article ?? null;
        if(expected && expected===first) correct++;
        if(expected && first && first!==expected) wrong++;
        if(!expected && first) unrelated++;
        console.log(mode,engine,query,first,Math.round(elapsed)+'ms');
      }
      const positive=cases.filter(([,expected])=>expected).length;
      console.log(set,mode,{correct,wrong,positive,unrelated,negative:cases.length-positive});
    }
  } else {
    const {id,suggestion}=await openCase(api,{title:samples[0][0],description:'出張の準備をしています。'});
    if(!suggestion?.policy?.semantic) throw Error('Expected a semantic source');
    console.log('SURF ハイブリッド検索（合成データ、一時保存、外部送信なし）');
    console.log('佐藤 美咲　'+app.url.origin+'/#policies?view=search');
    console.log('青木 直樹　'+app.url.origin+'/#tickets?id='+id);
  }
} catch(error) {
  if(!evaluate) await app.mf.dispose();
  throw error;
} finally {if(evaluate) await app.mf.dispose();}
