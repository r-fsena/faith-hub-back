process.env.AWS_EC2_METADATA_DISABLED='true';
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const {loadEventPaymentAdapter,EventPaymentFailure,eventPaymentReference,validPaymentForOrder}=require('../src/services/eventCommercePayments.ts');
const receiver={id:'central-events',organization_id:'global',provider:'ASAAS',ownership_type:'PLATFORM_CENTRAL',account_id:'account-central',secret_arn:'arn:test:events-only',enabled:1,reservation_minutes:15};
const secret={purpose:'EVENT_TICKETS',organization_id:'global',account_id:'account-central',api_key:'synthetic-event-key',pix_address_key:'synthetic-pix-key',webhook_secret:'synthetic-webhook-secret',environment:'sandbox'};
let originalFetch,calls,respond;
beforeEach(()=>{process.env.EVENT_COMMERCE_ENVIRONMENT='development';originalFetch=global.fetch;calls=[];respond=()=>new Response('{}',{status:200});global.fetch=async(url,options)=>{calls.push({url,options,body:options.body?JSON.parse(options.body):null});return respond(url,options);};});
afterEach(()=>{global.fetch=originalFetch;delete process.env.EVENT_COMMERCE_ENVIRONMENT;});
const adapter=(r=receiver,s=secret)=>loadEventPaymentAdapter(r,async()=>JSON.stringify(s));
const order=()=>({id:'order-a',organization_id:'org-a',buyer_subject:'verified-a',total_cents:12345,expires_at:new Date(Date.now()+15*60000).toISOString()});
test('only an explicitly configured global central EVENTS receiver with matching environment can accept payments',async()=>{
 for(const r of [{...receiver,enabled:0},{...receiver,ownership_type:'TENANT'},{...receiver,organization_id:'org-a'}])await assert.rejects(adapter(r),e=>e.status===503);
 for(const s of [{...secret,purpose:'SAAS_BILLING'},{...secret,organization_id:'org-a'},{...secret,account_id:'other-account'},{...secret,environment:'production'},{...secret,pix_address_key:''}])await assert.rejects(adapter(receiver,s),e=>e.status===503);
 assert.equal(calls.length,0);const a=await adapter();assert.equal(a.verifyWebhook(secret.webhook_secret),true);assert.equal(a.verifyWebhook('different'),false);
});
test('fixed-value Pix uses explicit single use, actual provider TTL, tenant correlation and no invented idempotency header',async()=>{
 const o=order();respond=()=>new Response(JSON.stringify({id:'qr-id',payload:'000201-fixed-pix',encodedImage:'base64',allowsMultiplePayments:false,externalReference:eventPaymentReference(o.organization_id,o.id)}));
 const p=await(await adapter()).createPix(o);assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api-sandbox.asaas.com/v3/pix/qrCodes/static');assert.equal(calls[0].body.value,123.45);assert.equal(calls[0].body.allowsMultiplePayments,false);assert.equal(calls[0].body.addressKey,secret.pix_address_key);assert.ok(calls[0].body.expirationSeconds>=898&&calls[0].body.expirationSeconds<=900);assert.equal(calls[0].body.externalReference,eventPaymentReference('org-a','order-a'));assert.equal(Object.keys(calls[0].options.headers).some(k=>/idempotency/i.test(k)),false);assert.equal(p.id,'');assert.equal(p.gateway_qr_id,'qr-id');assert.equal(p.pix_copy_paste,'000201-fixed-pix');assert.equal(validPaymentForOrder(p,o),true);
});
test('QR missing correlation or single-use assurance is uncertain; transport timeout never retries creation',async()=>{
 respond=()=>new Response(JSON.stringify({id:'qr-id',payload:'PIX',allowsMultiplePayments:true,externalReference:'other'}));await assert.rejects((await adapter()).createPix(order()),e=>e instanceof EventPaymentFailure&&e.uncertain);assert.equal(calls.length,1);
 calls=[];respond=()=>{throw Error('synthetic timeout');};await assert.rejects((await adapter()).createPix(order()),e=>e.uncertain);assert.equal(calls.length,1);
});
test('cancel requires deleted true or authenticated not-found before a caller may release capacity',async()=>{
 const a=await adapter();respond=()=>new Response(JSON.stringify({deleted:false}));await assert.rejects(a.cancel('qr-id'),e=>e.code==='QR_CANCELLATION_UNCONFIRMED');respond=()=>new Response(JSON.stringify({deleted:true}));await a.cancel('qr-id');assert.ok(calls.every(c=>c.url.endsWith('/pix/qrCodes/static/qr-id')&&c.options.method==='DELETE'));respond=()=>new Response('{}',{status:404});await a.cancel('qr-id');
});
test('reconciliation filters the known QR, rejects duplicate payments and counts only actual DONE refunds',async()=>{
 const a=await adapter(),o={...order(),gateway_qr_id:'qr-id'};
 const row={id:'pay-a',status:'RECEIVED',value:123.45,billingType:'PIX',pixQrCodeId:'qr-id',externalReference:eventPaymentReference(o.organization_id,o.id),paymentDate:'2026-12-15',refunds:[{value:10,status:'DONE',description:'fh-refund:item-a'},{value:20,status:'PENDING',description:'pending'}]};
 respond=()=>new Response(JSON.stringify({data:[row],hasMore:false}));const p=await a.findOrder(o);assert.match(calls[0].url,/pixQrCodeId=qr-id/);assert.equal(p.refunded_cents,1000);assert.equal(p.paid_at,'2026-12-15');assert.equal(validPaymentForOrder(p,o),true);assert.equal(validPaymentForOrder({...p,gateway_qr_id:'other'},o),false);
 respond=()=>new Response(JSON.stringify({data:[row,row],hasMore:false}));await assert.rejects(a.findOrder(o),e=>e.code==='DUPLICATE_GATEWAY_PAYMENTS');
});
