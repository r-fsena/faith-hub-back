process.env.AWS_EC2_METADATA_DISABLED='true';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const {createEventCommerceService}=require('../src/services/eventCommerceService.ts');
function queueFixture(onAttempt=()=>{}){
 const queue=Array.from({length:55},(_,i)=>({id:'order-'+i,attempt:i}));let sequence=55;const attempted=[];
 const service=createEventCommerceService({read:async(sql,params)=>{
  assert.equal((sql.match(/\?/g)||[]).length,params.length);assert.equal(params[0],'org-a');
  if(sql.startsWith('SELECT id FROM event_orders'))return{rows:[...queue].sort((a,b)=>a.attempt-b.attempt).slice(0,50)};
  if(sql.startsWith('UPDATE event_orders SET updated_at')){const row=queue.find(r=>r.id===params[1]);row.attempt=++sequence;attempted.push(row.id);onAttempt();return{rows:[]};}
  if(sql.includes('FROM event_orders'))throw Error('SYNTHETIC_ORDER_READ_UNAVAILABLE');
  throw Error('Unexpected worker SQL');
 },connection:async()=>{throw Error('No transaction is needed for an unavailable order');}});
 return{service,attempted};
}
test('unresolved early payments do not starve later reconciliation work',async()=>{
 const f=queueFixture();const a=await f.service.reconcileOrganization('org-a'),b=await f.service.reconcileOrganization('org-a');
 assert.equal(a.results.length,50);assert.equal(b.results.length,50);
 assert.equal(new Set(f.attempted).size,55);assert.ok(a.results.every(r=>r.status==='RECONCILIATION_REQUIRED'));
});
test('worker stops between orders when its batch time budget is exhausted',async()=>{
 const original=Date.now;let wall=0;Date.now=()=>wall;
 try{const f=queueFixture(()=>{wall+=61000;});const result=await f.service.reconcileOrganization('org-a');assert.equal(result.results.length,1);assert.equal(f.attempted.length,1);}
 finally{Date.now=original;}
});
