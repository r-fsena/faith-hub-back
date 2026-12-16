const {test,beforeEach}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const mock=(f,exports)=>{const id=require.resolve(f);require.cache[id]={id,filename:id,loaded:true,exports};};
let state;
const response=(statusCode,body)=>({statusCode,body:JSON.stringify(body)});
const service={};for(const name of ['offers','createOrder','myOrders','myCaravans','getOrder','staffOrders','cancelItem','transferItem','acceptTransfer','webhook'])service[name]=async(...args)=>{state.calls.push({name,args});return name==='myOrders'?{data:[]}:{id:'order-a'};};
mock('../src/db/index.ts',{apiResponse:response,query:async(sql,p)=>{state.reads++;assert.ok(sql.includes('organization_id = ?'));assert.deepEqual(p,['org-a','subject-a']);return{rows:state.bound?[{organization_id:'org-a'}]:[]};}});
mock('../src/services/eventCommerceService.ts',{eventCommerce:service});
const caravans={};for(const name of ['create','get','invite','revoke','preview'])caravans[name]=async(...args)=>{state.calls.push({name:'caravan:'+name,args});return{data:{id:'group-a'}};};
mock('../src/services/eventCaravanService.ts',{eventCaravans:caravans});
mock('../src/services/tokenVerifier.ts',{getVerifiedClaims:async()=>{state.verified++;return state.claims;}});
mock('../src/services/authMiddleware.ts',{
 getAuthenticatedUser:async()=>state.member,
 requireAuth:async()=>{state.required++;return state.trialExpired?{errorResponse:response(402,{})}:state.member?{user:state.member}:{errorResponse:response(401,{})};},
 enforceTenant:(user,org)=>{state.scopes.push(user);return{allowed:user.organizationId===org,effectiveOrgId:user.organizationId,errorResponse:response(403,{})};},
 enforceRole:(user,roles)=>{state.roles.push(roles);return{allowed:roles.includes(user.role),errorResponse:response(403,{})};}
});
mock('../src/services/rateLimiter.ts',{checkRateLimit:async()=>{state.rates++;return{allowed:!state.limited,errorResponse:response(429,{})};}});
const {eventCommerceHandler}=require('../src/functions/eventCommerce.ts');
const member={userId:'member-a',name:'Membro',email:'buyer@example.test',role:'MEMBER',organizationId:'org-a',campusIds:['campus-a'],operationalPermissions:[],isSuperAdmin:false};
const request=(path,method='GET',body,headers={})=>({path,httpMethod:method,headers:{'X-Organization-Id':'org-a',...headers},body:body?JSON.stringify(body):null});
beforeEach(()=>{state={claims:{sub:'subject-a',email:'buyer@example.test',email_verified:true,name:'Comprador'},member:null,calls:[],required:0,verified:0,reads:0,scopes:[],roles:[],rates:0,bound:true};});
test('commerce preflight returns 204 before body, organization, identity, rate limit or database; POST still requires identity',async()=>{
 state.claims=null;state.limited=true;
 for(const methodShape of [{httpMethod:'OPTIONS'},{requestContext:{http:{method:'OPTIONS'}}}]){
  const r=await eventCommerceHandler({path:'/event-orders',headers:{Origin:'https://faithhubs.com','Access-Control-Request-Method':'POST'},body:'{invalid',...methodShape});
  assert.equal(r.statusCode,204);assert.equal(r.body,'');
 }
 assert.equal(state.verified,0);assert.equal(state.required,0);assert.equal(state.reads,0);assert.equal(state.rates,0);assert.deepEqual(state.calls,[]);assert.deepEqual(state.scopes,[]);
 const denied=await eventCommerceHandler(request('/event-orders','POST',{organization_id:'org-a'}));
 assert.equal(denied.statusCode,401);assert.equal(state.verified,1);assert.equal(state.reads,0);assert.equal(state.rates,0);assert.deepEqual(state.calls,[]);
});
test('external checkout uses verified identity without creating a MEMBER or operator principal',async()=>{
 const r=await eventCommerceHandler(request('/event-orders','POST',{organization_id:'org-a',source:'PWA'}));assert.equal(r.statusCode,201);assert.equal(state.required,0);assert.equal(state.calls[0].args[1].buyer.subject,'subject-a');assert.equal(state.calls[0].args[1].member,null);assert.ok(state.rates);assert.equal(state.roles.length,0);
 state.claims.email_verified=false;assert.equal((await eventCommerceHandler(request('/event-orders','POST',{organization_id:'org-a'}))).statusCode,403);
});
test('tenant-bound external history guard carries only trusted scope, never fabricated role/campus',async()=>{
 assert.equal((await eventCommerceHandler(request('/event-orders/me'))).statusCode,200);assert.deepEqual(Object.keys(state.scopes[0]).sort(),['email','isSuperAdmin','organizationId']);assert.equal(state.calls[0].name,'myOrders');
});
test('trial expiry blocks new member purchases but preserves owned history and cancellation requests',async()=>{
 state.member={...member};state.trialExpired=true;assert.equal((await eventCommerceHandler(request('/event-orders','POST',{organization_id:'org-a'}))).statusCode,402);assert.equal(state.calls.length,0);
 assert.equal((await eventCommerceHandler(request('/event-orders/me'))).statusCode,200);assert.equal((await eventCommerceHandler(request('/event-orders/order-a/items/item-a/cancel','POST',{organization_id:'org-a'}))).statusCode,200);assert.equal(state.required,1);
});
test('staff cancellation approval requires explicit financial role and active operational auth',async()=>{
 state.member={...member,role:'LEADER'};const req=request('/event-orders/order-a/items/item-a/cancel','POST',{organization_id:'org-a',approve:true});assert.equal((await eventCommerceHandler(req)).statusCode,403);assert.ok(state.roles.some(r=>r.includes('TREASURER')&&!r.includes('LEADER')));
 state.member.role='TREASURER';assert.equal((await eventCommerceHandler(req)).statusCode,200);assert.equal(state.calls.at(-1).args.at(-1),true);state.trialExpired=true;assert.equal((await eventCommerceHandler(req)).statusCode,402);
});
test('offers allow anonymous callers and central webhooks authenticate through the dedicated core',async()=>{
 state.claims=null;assert.equal((await eventCommerceHandler(request('/events/event-a/offers'))).statusCode,200);assert.equal(state.calls[0].args[2],undefined);
 state.calls=[];const req=request('/event-payments/webhook/central-receiver','POST',{id:'evt-a'},{'Asaas-Access-Token':'synthetic-token'});delete req.headers['X-Organization-Id'];assert.equal((await eventCommerceHandler(req)).statusCode,200);assert.deepEqual(state.calls[0].args,['central-receiver','synthetic-token',{id:'evt-a'}]);
});
test('contradictory organization selectors and rate limits stop checkout before the core',async()=>{
 assert.equal((await eventCommerceHandler(request('/event-orders','POST',{organization_id:'org-b'}))).statusCode,400);assert.equal(state.calls.length,0);state.limited=true;assert.equal((await eventCommerceHandler(request('/event-orders','POST',{organization_id:'org-a'}))).statusCode,429);assert.equal(state.calls.length,0);
});

test('mode B owner create and invite require verified active identity, without granting an operator role',async()=>{
 const body={organization_id:'org-a',event_id:'event-a',mode:'INDIVIDUAL',name:'Grupo',idempotency_key:'group-create-1'};assert.equal((await eventCommerceHandler(request('/event-caravans','POST',body))).statusCode,201);assert.equal(state.calls[0].name,'caravan:create');assert.equal(state.calls[0].args[1].member,null);assert.equal(state.roles.length,0);
 state.member={...member};state.trialExpired=true;assert.equal((await eventCommerceHandler(request('/event-caravans','POST',body))).statusCode,402);assert.equal((await eventCommerceHandler(request('/event-caravans/group-a/invites','POST',{organization_id:'org-a'}))).statusCode,402);
});
test('mode B existing owner panel and invitation revocation remain usable after trial ends',async()=>{
 state.member={...member};state.trialExpired=true;assert.equal((await eventCommerceHandler(request('/event-caravans/group-a'))).statusCode,200);assert.equal(state.calls[0].name,'caravan:get');assert.equal((await eventCommerceHandler(request('/event-caravans/group-a/invites/invite-a/revoke','POST',{organization_id:'org-a'}))).statusCode,200);assert.equal(state.calls.at(-1).name,'caravan:revoke');assert.equal(state.required,0);
});
test('mode B public invite metadata is rate limited before anonymous preview and carries only the explicit event context',async()=>{
 state.claims=null;const r=request('/event-caravans/invitations/'+'A'.repeat(43));r.queryStringParameters={event_id:'event-a'};assert.equal((await eventCommerceHandler(r)).statusCode,200);assert.equal(state.calls[0].name,'caravan:preview');assert.deepEqual(state.calls[0].args,['org-a','event-a','A'.repeat(43),undefined]);assert.equal(state.rates,1);state.limited=true;assert.equal((await eventCommerceHandler(r)).statusCode,429);assert.equal(state.calls.length,1);
});
