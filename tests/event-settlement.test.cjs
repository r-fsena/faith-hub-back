process.env.AWS_EC2_METADATA_DISABLED='true';
const {test,beforeEach}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
let state;
const mock=(file,exports)=>{const id=require.resolve(file);require.cache[id]={id,filename:id,loaded:true,exports};};
async function execute(sql,params=[]){assert.equal((sql.match(/\?/g)||[]).length,params.length,sql);state.calls.push({sql,params});if(sql.includes('SELECT revision'))return[state.row?[state.row]:[]];if(sql.includes('security_audit_logs')&&state.auditFail)throw Error('AUDIT_FAILED');return[{affectedRows:1}];}
mock('../src/db/index.ts',{apiResponse:(statusCode,body)=>({statusCode,body:JSON.stringify(body)}),query:async(s,p)=>{const [rows]=await execute(s,p);return{rows};},getConnection:async()=>({beginTransaction:async()=>{},commit:async()=>state.commits++,rollback:async()=>state.rollbacks++,release:()=>{},query:execute})});
mock('../src/services/rateLimiter.ts',{checkRateLimit:async()=>{state.rates++;return{allowed:true};}});
mock('../src/services/eventFeatureService.ts',{eventEnvironment:()=> 'development'});
const auth=require('../src/services/authMiddleware.ts');auth.requireAuth=async()=>{state.authCalls++;return state.user?{user:state.user}:{errorResponse:{statusCode:401,body:'{}'}};};
const s=require('../src/services/eventSettlementService.ts'),{eventPlatformHandler}=require('../src/functions/eventPlatform.ts');
const policy={environment:'development',revision:3,platform_fee_bps:375,enabled:true};
beforeEach(()=>{state={calls:[],row:{revision:3,enabled:1,platform_fee_bps:375},user:{userId:'master',email:'master@example.test',role:'SUPERADMIN',organizationId:'org-a',campusIds:['all'],isSuperAdmin:true},authCalls:0,rates:0,commits:0,rollbacks:0};});
test('platform preflight is anonymous and side-effect free while settings writes still require authentication',async()=>{
 state.user=null;
 for(const methodShape of [{httpMethod:'OPTIONS'},{requestContext:{http:{method:'OPTIONS'}}}]){
  const r=await eventPlatformHandler({path:'/event-platform/settings',headers:{Origin:'https://studio.faithhubs.com'},body:'{invalid',...methodShape});
  assert.equal(r.statusCode,204);assert.equal(r.body,'');
 }
 assert.equal(state.authCalls,0);assert.equal(state.rates,0);assert.deepEqual(state.calls,[]);assert.equal(state.commits,0);assert.equal(state.rollbacks,0);
 assert.equal((await eventPlatformHandler({httpMethod:'PUT',headers:{},body:'{}'})).statusCode,401);
 assert.equal(state.authCalls,1);assert.equal(state.rates,0);assert.deepEqual(state.calls,[]);
});
test('percentage is applied to the actual discounted sale, without charging gateway fees to church or buyer',()=>{
 const snapshot=s.buildEventSettlementSnapshot(policy,[333,333,334]);
 assert.equal(snapshot.gross_cents,1000);assert.equal(snapshot.platform_fee_cents,38);assert.equal(snapshot.church_net_cents,962);
 assert.equal(snapshot.items.reduce((n,i)=>n+i.platform_fee_cents,0),38);
 assert.equal(snapshot.items.reduce((n,i)=>n+i.church_net_cents,0),962);
 assert.equal(snapshot.items.reduce((n,i)=>n+i.amount_cents,0),1000);
 assert.deepEqual(snapshot,s.buildEventSettlementSnapshot(policy,[333,333,334]));
 assert.equal(s.buildEventSettlementSnapshot({...policy,platform_fee_bps:0},[1000]).church_net_cents,1000);
 assert.equal(s.buildEventSettlementSnapshot({...policy,platform_fee_bps:10000},[1000]).church_net_cents,0);
});
test('all item and order cent allocations reconcile across quantities and rates',()=>{
 for(const quantity of [1,2,7,50,100])for(const bps of [0,1,375,9999,10000]){
  const amounts=Array.from({length:quantity},(_,i)=>1001+i%3);const snap=s.buildEventSettlementSnapshot({...policy,platform_fee_bps:bps},amounts);
  assert.equal(snap.items.reduce((n,i)=>n+i.platform_fee_cents,0),snap.platform_fee_cents);
  assert.equal(snap.items.reduce((n,i)=>n+i.church_net_cents,0),snap.church_net_cents);
  for(const item of snap.items)assert.equal(item.platform_fee_cents+item.church_net_cents,item.amount_cents);
 }
 assert.throws(()=>s.buildEventSettlementSnapshot({...policy,platform_fee_bps:10001},[1000]),/financeiras/);
});
test('unconfigured or disabled central collection fails before paid sales',async()=>{
 state.row=null;await assert.rejects(s.loadEventSettlementPolicy('org-a'),e=>e.code==='EVENT_COLLECTION_POLICY_REQUIRED');
 state.row={revision:0,enabled:0,platform_fee_bps:null};await assert.rejects(s.loadEventSettlementPolicy('org-a'),e=>e.status===503);
 state.row={revision:3,enabled:1,platform_fee_bps:375};assert.equal((await s.loadEventSettlementPolicy('org-a')).platform_fee_bps,375);
 assert.deepEqual(state.calls.at(-1).params,['global','development']);
});
test('snapshots persist by item, confirmation cannot overwrite fee policy, refunds use original allocations',async()=>{
 const connection={query:execute};const snap=s.buildEventSettlementSnapshot(policy,[333,333,334]);
 await s.persistEventSettlement(connection,'org-a','order-a',snap,['item-a','item-b','item-c']);
 const insert=state.calls.find(c=>c.sql.includes('INSERT INTO event_order_settlements'));assert.equal(insert.params[3],3);assert.equal(insert.params[4],375);
 state.calls=[];await s.confirmEventSettlement(connection,'org-a','order-a','pay-a',19);
 assert.ok(state.calls.every(c=>!c.sql.includes('platform_fee_bps=')));assert.ok(state.calls[0].params.includes(19));
 state.calls=[];await s.refundEventSettlementItem(connection,'org-a','order-a','item-a');
 assert.ok(state.calls[0].sql.includes("status IN ('PAID','PENDING')"));assert.deepEqual(state.calls[0].params,['org-a','order-a','item-a']);assert.ok(state.calls.every(c=>c.sql.includes('organization_id')));
});
test('church administrator cannot change the environment-wide collection percentage',async()=>{
 state.user={...state.user,role:'ADMIN',isSuperAdmin:false};
 const r=await eventPlatformHandler({httpMethod:'PUT',headers:{},body:JSON.stringify({expected_revision:3,platform_fee_bps:100,enabled:true})});
 assert.equal(r.statusCode,403);assert.equal(state.calls.length,0);
});
test('master changes are revision checked and audited atomically',async()=>{
 const request={httpMethod:'PUT',headers:{'x-organization-id':'global','x-environment':'production'},body:JSON.stringify({expected_revision:2,platform_fee_bps:500,enabled:true})};
 assert.equal((await eventPlatformHandler(request)).statusCode,409);assert.equal(state.commits,0);assert.equal(state.rollbacks,1);
 state.calls=[];request.body=JSON.stringify({expected_revision:3,platform_fee_bps:500,enabled:true});state.auditFail=true;
 assert.equal((await eventPlatformHandler(request)).statusCode,503);assert.equal(state.commits,0);assert.equal(state.rollbacks,2);
 assert.ok(state.calls.filter(c=>c.sql.includes('event_platform_policies')).every(c=>c.params.includes('development')));
});
