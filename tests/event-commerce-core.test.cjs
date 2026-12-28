process.env.AWS_EC2_METADATA_DISABLED='true';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
const {AsyncLocalStorage}=require('node:async_hooks');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const {createEventCommerceService,selectEventOffers}=require('../src/services/eventCommerceService.ts');
const {createEventCaravanService}=require('../src/services/eventCaravanService.ts');
const {allocateAmounts,lotInsideWindow,lotOfferVersion,eventCommerceSchemaStatements}=require('../src/config/eventCommerce.ts');
const {eventPaymentReference}=require('../src/services/eventCommercePayments.ts');
const {eventEnvironment}=require('../src/services/eventFeatureService.ts');
const now=Date.parse('2026-12-15T15:00:00Z');
const member={userId:'member-a',email:'buyer@example.test',name:'Comprador',role:'MEMBER',organizationId:'org-a',campusIds:['campus-a'],operationalPermissions:[],isSuperAdmin:false};
const access={buyer:{subject:'subject-a',legacyUserId:'member-a',email:'buyer@example.test',name:'Comprador'},member};
function fixture(options={}){
 // Each API call owns a request context. An unrelated concurrent transaction must
 // not make an outside-the-transaction preflight read or gateway call fail.
 const requests=new AsyncLocalStorage();let requestSequence=0,connectionSequence=0;
 const outside=()=>{assert.ok(requests.getStore(),'Every service call must have a request context');assert.equal(requests.getStore().connection,null,'This request must release its transaction before a pooled read, feature lookup or gateway call');};
 const inside=()=>{assert.ok(requests.getStore(),'A financial write must have its request context');assert.ok(Number.isInteger(requests.getStore().connection),'A financial write must use this request transaction');};
 const scoped=api=>Object.fromEntries(Object.entries(api).map(([name,method])=>[name,(...args)=>requests.run({id:++requestSequence,connection:null},()=>method(...args))]));
 const e={id:'event-a',organization_id:'org-a',campus_id:'campus-a',status:'PUBLISHED',event_start:'2026-12-30 10:00:00',capacity:5,caravan_enabled:1,caravan_min_size:2,caravan_max_size:50,caravan_discount_bps:1000,caravan_max_per_buyer:100,...options.event};
 const l={id:'lot-a',organization_id:'org-a',event_id:e.id,name:'Geral',price:0,total_capacity:5,available_capacity:5,sort_order:0,status:'ACTIVE',sales_window_version:2,sales_start_date:null,sales_end_date:null,confirmed_count:0,...options.lot};
 let tables={event_orders:[],event_order_items:[],event_tickets:[],event_buyers:[],event_caravans:[],event_caravan_invitations:[],event_payment_events:[],event_order_financials:[],event_payment_split_states:[]},active=false,serial=Promise.resolve(),time=now;
 const flags={'events.module_enabled':true,'events.commerce_v2':true,'events.caravan_sales':true,'events.caravan_individual_signup':true,'events.paid_ticketing':true,'events.public_pages':true,'events.public_checkout':true,'events.lot_auto_transition':true,...(options.splitMode?{'events.split_payments':true,'events.financial_bindings':true,'events.payment_inbox':true}:{})};
 const receiver={id:'receiver-a',organization_id:options.splitMode?'org-a':'global',provider:'ASAAS',ownership_type:options.splitMode?'TENANT_SPLIT':'PLATFORM_CENTRAL',enabled:1,account_id:'account-a',reservation_minutes:15};
 const calls=[],audits=[];
 let payment=null,creates=0,cancels=0,refunds=0,failAudit=false;
 const adapter={verifyWebhook:t=>t==='secret',createPix:async o=>{outside();creates++;if(options.uncertainCreate)throw Error('network');const result={id:options.splitMode?'pay-'+o.id:'',gateway_qr_id:options.splitMode?'pay-'+o.id:'qr-a',status:options.splitMode?'PENDING':'AWAITING_PAYMENT',amount_cents:o.total_cents,external_reference:eventPaymentReference('org-a',o.id),paid_at:null,pix_copy_paste:'PIX',...(options.splitMode?{kind:'CHARGE_PIX',gateway_cost_cents:40,net_value_cents:o.total_cents-40}: {})};if(options.splitMode)payment=result;return result;},inspect:async()=>{outside();return payment;},findOrder:async()=>{outside();return payment;},cancel:async()=>{outside();cancels++;if(options.cancelFails)throw Error('CANCEL_UNCERTAIN');if(options.splitMode&&payment){if(options.settleOnCancel)payment={...payment,status:'RECEIVED',paid_at:'2026-12-15',deleted:false};else if(!options.cancelLeavesPending)payment={...payment,deleted:true,status:'DELETED'};}},refund:async()=>{outside();refunds++;}};
 const execute=async(sql,p=[])=>{
  assert.equal((sql.match(/\?/g)||[]).length,p.length,sql);calls.push({sql,p:[...p],active,request:requests.getStore()?.id,connection:requests.getStore()?.connection});
  if(!sql.startsWith('SELECT DATE_FORMAT(NOW()')){assert.match(sql,/organization_id/,sql);assert.ok(p.some(v=>v==='org-a'||v==='org-b'||v==='global')||sql.includes('organization_id = c.organization_id'),sql);}
  if(sql.includes('SELECT DATE_FORMAT(NOW()'))return[{legacy_now:'2026-12-15 12:00:00'}];
  if(sql.includes('FROM events e WHERE'))return p[0]===e.organization_id&&p[1]===e.id?[{...e}]:[];
  if(sql.includes('FROM event_payment_receivers'))return options.noReceiver?[]:[receiver];
  if(sql.includes('SELECT l.price FROM event_lots'))return[{price:l.price}];
  if(sql.includes('SELECT l.*,'))return[{...l,confirmed_count:tables.event_tickets.filter(t=>['PAID','USED'].includes(t.status)).length}];
  if(sql.includes('FROM event_pages'))return options.unpublished?[]:[{event_id:e.id,event_slug:'encontro',church_slug:'igreja'}];
  if(sql.includes(' AS occupied'))return[{occupied:tables.event_tickets.filter(t=>['PAID','USED','PENDING'].includes(t.status)).length+tables.event_order_items.filter(i=>!i.ticket_id&&!i.capacity_released&&i.status==='RESERVED').length}];
  if(sql.includes('SUM(o.quantity)'))return[{count:tables.event_orders.filter(o=>o.buyer_subject===p[2]&&!['EXPIRED','CANCELLED','REFUNDED'].includes(o.status)).reduce((n,o)=>n+o.quantity,0),pending_orders:tables.event_orders.filter(o=>['PAYMENT_SETUP','PAYMENT_RECONCILING','AWAITING_PAYMENT'].includes(o.status)).length}];
  if(sql.includes('FROM event_order_settlements'))return[];
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_order_financials'))return tables.event_order_financials.filter(row=>row.organization_id===p[0]&&row.environment===p[1]&&row.order_id===p[2]).map(row=>({...row}));
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_payment_split_states'))return tables.event_payment_split_states.filter(row=>row.organization_id===p[0]&&row.environment===p[1]&&row.issuer_account_id===p[2]&&row.payment_id===p[3]&&row.split_id===p[4]).map(row=>({...row}));
  if(sql.startsWith('UPDATE event_order_financials SET payment_id=')){const [payment_id,gateway_cost_cents,financial_status,org,environment,order]=p;const rows=tables.event_order_financials.filter(row=>row.organization_id===org&&row.environment===environment&&row.order_id===order);rows.forEach(row=>Object.assign(row,{payment_id,gateway_cost_cents:gateway_cost_cents??row.gateway_cost_cents??null,financial_status}));return{affectedRows:rows.length};}
  if(sql.startsWith('INSERT INTO event_payment_split_states')){const [organization_id,environment,issuer_account_id,payment_id,split_id,order_id,campus_id,wallet_id,provider_status,status,amount_cents,availability,reason_code,observed_at]=p;const value={organization_id,environment,issuer_account_id,payment_id,split_id,order_id,campus_id,wallet_id,provider_status,status,amount_cents,availability,reason_code,observed_at};const row=tables.event_payment_split_states.find(row=>row.organization_id===organization_id&&row.environment===environment&&row.issuer_account_id===issuer_account_id&&row.payment_id===payment_id&&row.split_id===split_id);if(row)Object.assign(row,value);else tables.event_payment_split_states.push(value);return{affectedRows:1};}
  if(sql.includes('FROM event_payment_events'))return tables.event_payment_events.filter(v=>v.provider_event_id===p[2]);
  if(sql.includes('FROM event_caravan_invitations v INNER JOIN'))return tables.event_caravan_invitations.filter(v=>v.organization_id===p[0]&&v.event_id===p[2]&&v.token_hash===p[3]).flatMap(v=>{const c=tables.event_caravans.find(c=>c.id===v.caravan_id&&c.organization_id===p[1]);return c?[{...c,invitation_id:v.id,caravan_id:c.id,invitation_expires_at:v.expires_at,revoked_at:v.revoked_at,caravan_status:c.status}]:[];});
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_caravan_invitations')){
   const rows=tables.event_caravan_invitations.filter(v=>v.organization_id===p[0]&&v.caravan_id===p[1]&&(!sql.includes('AND id = ?')||v.id===p[2]));return sql.includes('COUNT(*)')?[{count:rows.filter(v=>!v.revoked_at&&Date.parse(v.expires_at.replace(' ','T')+'Z')>time).length}]:rows.map(v=>({...v,invite_id:v.id}));
  }
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_caravans')){
   let rows=tables.event_caravans.filter(c=>c.organization_id===p[0]);
   if(sql.includes('creation_key = ?'))rows=rows.filter(c=>c.owner_subject===p[1]&&c.creation_key===p[2]);
   else if(sql.includes('COUNT(*)'))return[{count:rows.filter(c=>c.event_id===p[1]&&c.owner_subject===p[2]&&c.status==='ACTIVE').length}];
   else if(sql.includes('event_id = ? AND owner_subject = ?'))rows=rows.filter(c=>c.id===p[1]&&c.event_id===p[2]&&c.owner_subject===p[3]);
   else rows=rows.filter(c=>c.id===p[1]&&(!p[2]||c.owner_subject===p[2]));return rows;
  }
  if(sql.includes(' AS active_count')){
   const rows=tables.event_order_items.filter(i=>{const o=tables.event_orders.find(o=>o.id===i.order_id);return i.organization_id===p[1]&&o?.event_id===p[3]&&o?.caravan_id===p[4]&&!i.capacity_released&&!['EXPIRED','CANCELLED','REFUNDED'].includes(i.status);});return[{active_count:rows.length,own_count:rows.filter(i=>i.holder_subject===p[0]).length}];
  }
  if(sql.includes('INNER JOIN event_orders own_order'))return[{count:tables.event_order_items.filter(i=>{const o=tables.event_orders.find(o=>o.id===i.order_id);return i.organization_id===p[0]&&o?.caravan_id===p[2]&&i.holder_subject===p[3]&&i.id!==p[4]&&!i.capacity_released&&!['EXPIRED','CANCELLED','REFUNDED'].includes(i.status);}).length}];
  if(sql.startsWith('SELECT i.attendee_name')||sql.startsWith('SELECT SUM(s.registration_status')){
   const aggregate=sql.startsWith('SELECT SUM'),caravanId=p[aggregate?3:2],central=p[aggregate?0:3];
   const rows=tables.event_order_items.flatMap(i=>{const o=tables.event_orders.find(o=>o.id===i.order_id);if(o?.caravan_id!==caravanId)return[];const t=tables.event_tickets.find(t=>t.id===i.ticket_id);const status=t?.status==='USED'?'CHECKED_IN':o.status==='PAID_NEEDS_REVIEW'?'REVIEW':['EXPIRED','CANCELLED','REFUNDED'].includes(i.status)||['EXPIRED','CANCELLED','REFUNDED'].includes(o.status)?'CANCELLED':t?.status==='PAID'?'CONFIRMED':['PAYMENT_SETUP','AWAITING_PAYMENT','PAYMENT_RECONCILING'].includes(o.status)?'PENDING':'REVIEW';return[{attendee_name:i.attendee_name,registration_status:status,visible:(central||Number(i.coordinator_name_visible)===1)&&i.holder_subject===o.buyer_subject}];});
   if(!aggregate)return rows.filter(r=>r.visible).slice(0,200);
   return[{pending:rows.filter(r=>r.registration_status==='PENDING').length,confirmed:rows.filter(r=>r.registration_status==='CONFIRMED').length,checked_in:rows.filter(r=>r.registration_status==='CHECKED_IN').length,cancelled:rows.filter(r=>r.registration_status==='CANCELLED').length,review:rows.filter(r=>r.registration_status==='REVIEW').length,anonymous_count:rows.filter(r=>!r.visible).length,named_count:rows.filter(r=>r.visible).length}];
  }
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_order_items i LEFT JOIN'))return tables.event_order_items.filter(i=>i.organization_id===p[0]&&i.order_id===p[1]).map(i=>{const t=tables.event_tickets.find(t=>t.id===i.ticket_id)||{};return{...i,ticket_status:t.status,qrcode_token:t.qrcode_token,short_code:t.short_code};});
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_order_items i INNER JOIN'))return tables.event_order_items.filter(i=>i.organization_id===p[0]&&i.transfer_token_hash===p[1]).map(i=>({...i,event_id:e.id,campus_id:e.campus_id}));
  if(sql.startsWith('SELECT')&&sql.includes('FROM event_orders')){
   let rows=tables.event_orders.filter(o=>o.organization_id===p[0]);
   if(sql.includes('idempotency_key = ?'))rows=rows.filter(o=>o.buyer_subject===p[1]&&o.idempotency_key===p[2]);
   else if(sql.includes('gateway_qr_id = ? OR'))rows=rows.filter(o=>o.receiver_id===p[1]&&(o.gateway_qr_id===p[2]||eventPaymentReference(o.organization_id,o.id)===p[3]));
   else if(sql.includes('SELECT DISTINCT'))rows=rows.filter(o=>o.buyer_subject===p[1]||tables.event_order_items.some(i=>i.order_id===o.id&&i.holder_subject===p[2]));
   else if((sql.includes('o.event_id = ?')||sql.includes('AND event_id = ?')))rows=rows.filter(o=>o.event_id===p[1]);
   else rows=rows.filter(o=>o.id===p[1]);
   return rows.map(o=>({...o,caravan_name:tables.event_caravans.find(c=>c.id===o.caravan_id)?.name,caravan_mode:tables.event_caravans.find(c=>c.id===o.caravan_id)?.mode||null,event_date:e.event_start,event_title:'Encontro'}));
  }
  if(sql.startsWith('INSERT INTO')){
   const m=sql.match(/INSERT INTO (\w+)\(([^)]+)\) VALUES \(([^)]+)\)/);assert.ok(m,sql);const cols=m[2].split(','),vals=m[3].split(',');let pos=0,row={created_at:'2026-12-15 15:00:00',capacity_released:0,credential_version:1,mode:'CENTRAL',status:'ACTIVE'};cols.forEach((col,i)=>row[col.trim()]=vals[i].trim()==='?'?p[pos++]:vals[i].trim().replace(/^'|'$/g,''));
   assert.equal(pos,p.length);if(m[1]==='event_buyers'&&tables.event_buyers.some(x=>x.subject===row.subject))return{affectedRows:1};tables[m[1]].push(row);return{affectedRows:1};
  }
  if(sql.startsWith('UPDATE event_lots l')){const decrement=sql.includes('available_capacity-?');l.available_capacity+=decrement?-p[0]:1;return{affectedRows:1};}
  if(sql.startsWith('UPDATE event_lots SET auto_closed_at')){l.auto_closed_at='2026-12-15 15:00:00';return{affectedRows:1};}
  if(sql.startsWith('UPDATE event_caravan_invitations')){const rows=tables.event_caravan_invitations.filter(v=>v.organization_id===p[0]&&v.caravan_id===p[1]&&v.id===p[2]);rows.forEach(v=>v.revoked_at='2026-12-15 15:00:00');return{affectedRows:rows.length};}
  if(sql.startsWith('UPDATE')){
   const m=sql.match(/UPDATE (\w+) SET (.+) WHERE /s);assert.ok(m,sql);const changes={},increments={};let pos=0;
   for(const raw of m[2].split(/,(?![^()]*\))/)){const [key,...rest]=raw.trim().split('=');const value=rest.join('=').trim();if(value==='?')changes[key.trim()]=p[pos++];else if(value==='NULL')changes[key.trim()]=null;else if(value.includes('COALESCE('))changes[key.trim()]=p[pos++];else if(value.includes('+1'))increments[key.trim()]=true;else changes[key.trim()]=value.replace(/^'|'$/g,'');}
   const org=p[pos++],id=p[pos++];let rows=tables[m[1]].filter(v=>v.organization_id===org&&v.id===id);
   if(sql.includes("AND status='PAID'"))rows=rows.filter(v=>v.status==='PAID');if(sql.includes("AND status='CANCELED'"))rows=rows.filter(v=>v.status==='CANCELED');if(sql.includes('AND capacity_released=0'))rows=rows.filter(v=>!v.capacity_released);
   rows.forEach(v=>{Object.assign(v,changes);for(const key of Object.keys(increments))v[key]=Number(v[key]||0)+1;});return{affectedRows:rows.length};
  }
  throw Error('Unexpected SQL: '+sql);
 };
 const connection=async()=>{
  const request=requests.getStore();outside();const id=++connectionSequence;let done,snapshot;
  return{
   beginTransaction:async()=>{const previous=serial;serial=new Promise(r=>done=r);await previous;assert.equal(request.connection,null);request.connection=id;active=true;snapshot={tables:structuredClone(tables),lot:{...l}};},
   query:async(sql,params)=>{assert.equal(requests.getStore(),request);assert.equal(request.connection,id);return[await execute(sql,params)];},
   commit:async()=>{assert.equal(request.connection,id);},
   rollback:async()=>{assert.equal(request.connection,id);tables=snapshot.tables;Object.assign(l,snapshot.lot);},
   release:()=>{assert.equal(request.connection,id);request.connection=null;active=false;done();}
  };
 };
 const settlementCalls=[];
 const splitCalls=[];
 const split={prepareReceiver:async()=>{outside();splitCalls.push('prepareReceiver');if(options.noReceiver)throw Error('NO_APPROVED_RECIPIENT');return receiver;},persistOrder:async(c,rec,order,snapshot)=>{inside();splitCalls.push('persistOrder');if(options.financialChanged)throw Error('EVENT_FINANCE_CHANGED');tables.event_order_financials.push({organization_id:'org-a',environment:eventEnvironment(),order_id:order.id,campus_id:order.campus_id,event_id:order.event_id,recipient_id:rec.id,issuer_account_id:rec.account_id,gross_cents:snapshot.gross_cents,platform_fee_cents:snapshot.platform_fee_cents,organizer_due_cents:snapshot.church_net_cents,financial_status:'PENDING',snapshot_json:JSON.stringify({issuer_account_id:rec.account_id,recipient_id:rec.id,registry_revision:3,policy_revision:2})});},receiverForOrder:async(org,order)=>{outside();splitCalls.push('receiverForOrder');const row=tables.event_order_financials.find(row=>row.organization_id===org&&row.order_id===order.id);return row?receiver:null;}};
 const dependencies={settlement:{load:async()=>{outside();return{};},build:(_policy,amounts)=>{const gross=amounts.reduce((a,b)=>a+b,0),fee=Math.round(gross*.05);return{amounts,gross_cents:gross,platform_fee_bps:500,policy_revision:2,platform_fee_cents:fee,church_net_cents:gross-fee};},persist:async(...args)=>{inside();settlementCalls.push(['persist',...args.slice(1)]);},confirm:async(...args)=>{inside();settlementCalls.push(['confirm',...args.slice(1)]);},refund:async(...args)=>{inside();settlementCalls.push(['refund',...args.slice(1)]);},hold:async(...args)=>{inside();settlementCalls.push(['hold',...args.slice(1)]);}},split,connection,read:async(s,p)=>{outside();return{rows:await execute(s,p)};},features:async()=>{outside();return{flags,configs:{}};},adapter:async()=>{outside();return adapter;},now:()=>time,audit:async entry=>{inside();assert.equal(entry.strict,true);assert.equal(typeof entry.executor,'function');if(failAudit)throw Error('AUDIT_UNAVAILABLE');audits.push(entry);options.onAudit?.(entry);}};
 const service=scoped(createEventCommerceService(dependencies)),caravans=scoped(createEventCaravanService(dependencies));
 return{service,caravans,e,l,flags,access,calls,audits,adapter,settlementCalls,splitCalls,splitMode:!!options.splitMode,get tables(){return tables;},setPayment(p){payment=p;},setTime(n){time=n;},setAuditFailure(){failAudit=true;},get creates(){return creates;},get cancels(){return cancels;},get refunds(){return refunds;}};
}
const intent=(f,key='intent-12345',quantity=2)=>({organization_id:'org-a',event_id:'event-a',lot_id:'lot-a',offer_version:lotOfferVersion(f.e,f.l),idempotency_key:key,participants:Array.from({length:quantity},(_,i)=>({name:'Pessoa '+i})),caravan:quantity>1?{name:'Caravana sintética'}:undefined,...(f.splitMode?{buyer:{cpf:'52998224725'}}:{})});
const paid=(f,o,overrides={})=>({id:f.splitMode?'pay-'+o.id:'pay-a',gateway_qr_id:f.splitMode?'pay-'+o.id:'qr-a',status:'RECEIVED',amount_cents:o.total_cents,external_reference:eventPaymentReference('org-a',o.id),paid_at:'2026-12-15',...(f.splitMode?{kind:'CHARGE_PIX',gateway_cost_cents:40,net_value_cents:o.total_cents-40,splits:[{id:'split-'+o.id,wallet_id:'wallet-platform',status:'DONE',amount_cents:Math.round(o.total_cents*.05)-40}]}:{}),...overrides});

test('money is integral and caravan cent allocation conserves exact total',()=>{
 assert.deepEqual(allocateAmounts(101,3,3333),[68,67,67]);assert.equal(allocateAmounts(9999,50,1250).reduce((a,b)=>a+b),437456);assert.throws(()=>allocateAmounts(100,0));assert.throws(()=>allocateAmounts(-1,2));
});

test('split checkout requires its rollout gates and buyer CPF before touching capacity or gateway',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}});f.flags['events.payment_inbox']=false;
 await assert.rejects(f.service.createOrder(intent(f),access),error=>error.code==='EVENT_SPLIT_DISABLED');
 assert.equal(f.l.available_capacity,5);assert.equal(f.creates,0);assert.equal(f.tables.event_orders.length,0);
 const g=fixture({splitMode:true,lot:{price:10}});
 await assert.rejects(g.service.createOrder({...intent(g),buyer:{}},access),error=>error.code==='BUYER_CPF_REQUIRED');
 assert.equal(g.l.available_capacity,5);assert.equal(g.creates,0);assert.equal(g.splitCalls.length,0);
});

test('offers request buyer document only for an available split payment flow',async()=>{
 const split=fixture({splitMode:true,lot:{price:10}}),legacy=fixture({lot:{price:10}});
 assert.equal((await split.service.offers('org-a','event-a',access)).buyer_document_required,true);
 assert.equal((await legacy.service.offers('org-a','event-a',access)).buyer_document_required,false);
 split.flags['events.payment_inbox']=false;const unavailable=await split.service.offers('org-a','event-a',access);
 assert.equal(unavailable.buyer_document_required,false);assert.deepEqual(unavailable.payment_methods,['FREE']);
});

test('worker deadline rollback prevents partially applied payment and ticket issuance',async()=>{
 const controller=new AbortController(),f=fixture({splitMode:true,lot:{price:10},onAudit:entry=>{if(entry.action==='EVENT_ORDER_PAID')controller.abort();}});
 const order=await f.service.createOrder(intent(f),access),before=structuredClone(f.tables);
 await assert.rejects(f.service.applyAuthoritativePayment('org-a',order.id,paid(f,order),undefined,controller.signal),error=>error.name==='AbortError');
 assert.deepEqual(f.tables,before);assert.equal(f.tables.event_tickets.length,0);assert.equal(f.l.available_capacity,3);
});

test('split pending charge freezes its financial snapshot and known payment ID without emitting tickets',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),request=intent(f),order=await f.service.createOrder(request,access);
 assert.equal(order.status,'AWAITING_PAYMENT');assert.equal(order.payment.pix_copy_paste,'PIX');
 assert.equal(f.tables.event_orders[0].payment_flow,'CHARGE_PIX');
 assert.equal(f.tables.event_orders[0].payment_id,'pay-'+order.id);assert.equal(f.tables.event_orders[0].gateway_qr_id,'pay-'+order.id);
 assert.equal(f.tables.event_order_financials.length,1);assert.equal(f.tables.event_order_financials[0].organizer_due_cents,1710);
 assert.equal(f.tables.event_order_financials[0].issuer_account_id,'account-a');
 assert.equal(f.tables.event_tickets.length,0);assert.equal(f.l.available_capacity,3);
 assert.equal((await f.service.reconcileOrder('org-a',order.id)).status,'PENDING');
 assert.equal(f.tables.event_tickets.length,0);assert.equal(f.l.available_capacity,3);assert.equal(f.cancels,0);
 const replay=await f.service.createOrder(request,access);assert.equal(replay.id,order.id);assert.equal(f.creates,1);assert.equal(f.tables.event_order_financials.length,1);
});

test('a changed financial snapshot aborts the entire new reservation before gateway creation',async()=>{
 const f=fixture({splitMode:true,lot:{price:10},financialChanged:true});
 await assert.rejects(f.service.createOrder(intent(f),access),/EVENT_FINANCE_CHANGED/);
 assert.equal(f.l.available_capacity,5);assert.equal(f.tables.event_orders.length,0);assert.equal(f.tables.event_order_items.length,0);assert.equal(f.tables.event_order_financials.length,0);assert.equal(f.creates,0);
});

test('expired split charge is deleted and confirmed before releasing all caravan seats once',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),order=await f.service.createOrder(intent(f),access);
 f.setTime(now+3600000);
 assert.equal((await f.service.reconcileOrder('org-a',order.id)).status,'EXPIRED');
 assert.equal(f.cancels,1);assert.equal(f.l.available_capacity,5);assert.ok(f.tables.event_order_items.every(item=>Number(item.capacity_released)===1&&item.status==='EXPIRED'));
 await f.service.reconcileOrder('org-a',order.id);assert.equal(f.cancels,1);assert.equal(f.l.available_capacity,5);
 assert.equal(f.tables.event_tickets.length,0);
});

test('uncertain deletion or a charge still payable retains the reservation',async()=>{
 for(const options of [{cancelFails:true},{cancelLeavesPending:true}]){
  const f=fixture({splitMode:true,lot:{price:10},...options}),order=await f.service.createOrder(intent(f),access);f.setTime(now+3600000);
  const result=await f.service.reconcileOrder('org-a',order.id);
  assert.ok(['RECONCILIATION_REQUIRED','PENDING'].includes(result.status));assert.equal(f.l.available_capacity,3);
  assert.ok(f.tables.event_order_items.every(item=>!item.capacity_released&&item.status==='RESERVED'));assert.equal(f.tables.event_tickets.length,0);
 }
});

test('payment received during charge cancellation uses its existing reservation instead of expiring it',async()=>{
 const f=fixture({splitMode:true,lot:{price:10},settleOnCancel:true}),order=await f.service.createOrder(intent(f),access);f.setTime(now+3600000);
 assert.equal((await f.service.reconcileOrder('org-a',order.id)).status,'RECEIVED');
 assert.equal((await f.service.getOrder('org-a',order.id,access)).status,'PAID');assert.equal(f.tables.event_tickets.length,2);assert.equal(f.l.available_capacity,3);
});

test('a recovered split charge attaches once after create timeout and existing obligations ignore new-sale flag shutdown',async()=>{
 const f=fixture({splitMode:true,lot:{price:10},uncertainCreate:true}),request=intent(f),order=await f.service.createOrder(request,access);
 assert.equal(order.status,'PAYMENT_RECONCILING');assert.equal(order.payment,null);assert.equal(f.creates,1);
 f.flags['events.split_payments']=false;f.flags['events.financial_bindings']=false;f.flags['events.payment_inbox']=false;
 f.setPayment(paid(f,order,{status:'PENDING',pix_copy_paste:'PIX-RECOVERED',splits:[]}));
 assert.equal((await f.service.reconcileOrder('org-a',order.id)).status,'PENDING');
 const recovered=await f.service.getOrder('org-a',order.id,access);assert.equal(recovered.status,'AWAITING_PAYMENT');assert.equal(recovered.payment.pix_copy_paste,'PIX-RECOVERED');assert.equal(f.creates,1);
 f.setPayment(paid(f,order));await f.service.reconcileOrder('org-a',order.id);
 assert.equal((await f.service.getOrder('org-a',order.id,access)).status,'PAID');assert.equal(f.tables.event_tickets.length,2);assert.equal(f.creates,1);assert.ok(f.splitCalls.includes('receiverForOrder'));
});

test('split payment arriving after released expiry never takes capacity from another buyer',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),expired=await f.service.createOrder(intent(f,'split-expired-1'),access);f.setTime(now+3600000);
 await f.service.reconcileOrder('org-a',expired.id);assert.equal(f.l.available_capacity,5);
 const later=await f.service.createOrder(intent(f,'split-later-buyer',3),access);assert.equal(later.status,'AWAITING_PAYMENT');assert.equal(f.l.available_capacity,2);
 await f.service.applyAuthoritativePayment('org-a',expired.id,paid(f,expired));
 assert.equal((await f.service.getOrder('org-a',expired.id,access)).status,'PAID_NEEDS_REVIEW');assert.equal(f.l.available_capacity,2);assert.equal(f.tables.event_tickets.length,0);
 assert.ok(f.settlementCalls.some(call=>call[0]==='hold'&&call[2]===expired.id));
});

test('valid paid split with a financial exception preserves ticket entitlement and holds settlement',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),order=await f.service.createOrder(intent(f),access);
 await f.service.applyAuthoritativePayment('org-a',order.id,paid(f,order,{financial_review:true}));
 const current=await f.service.getOrder('org-a',order.id,access);assert.equal(current.status,'PAID');assert.equal(f.tables.event_tickets.length,2);assert.equal(f.l.available_capacity,3);
 assert.equal(f.tables.event_order_financials[0].financial_status,'REVIEW');assert.ok(f.settlementCalls.some(call=>call[0]==='hold'));
 assert.equal(f.settlementCalls.find(call=>call[0]==='confirm').at(-1),40);
 assert.equal(f.tables.event_payment_split_states[0].status,'DONE');assert.equal(f.tables.event_payment_split_states[0].availability,'UNKNOWN');
});

test('stale pending observations cannot regress received or refunded split payments, while a genuine refund remains applicable',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),order=await f.service.createOrder(intent(f),access),payment=paid(f,order);
 await f.service.applyAuthoritativePayment('org-a',order.id,payment);
 const settled={tickets:structuredClone(f.tables.event_tickets),financials:structuredClone(f.tables.event_order_financials),splits:structuredClone(f.tables.event_payment_split_states)};
 const stale=await f.service.applyAuthoritativePayment('org-a',order.id,{...payment,status:'PENDING',splits:[{...payment.splits[0],status:'PENDING'}]});
 assert.equal(stale.stale,true);assert.equal(f.tables.event_orders[0].payment_status,'RECEIVED');assert.equal((await f.service.getOrder('org-a',order.id,access)).status,'PAID');
 assert.deepEqual(f.tables.event_tickets,settled.tickets);assert.deepEqual(f.tables.event_order_financials,settled.financials);assert.deepEqual(f.tables.event_payment_split_states,settled.splits);
 await f.service.applyAuthoritativePayment('org-a',order.id,{...payment,status:'REFUNDED',refunded_cents:order.total_cents,splits:[{...payment.splits[0],status:'REFUNDED'}]});
 assert.equal(f.tables.event_orders[0].payment_status,'REFUNDED');assert.equal(f.tables.event_orders[0].status,'REFUNDED');assert.equal(f.tables.event_order_financials[0].financial_status,'REFUNDED');assert.equal(f.l.available_capacity,5);assert.ok(f.tables.event_tickets.every(ticket=>ticket.status==='CANCELED'));
 assert.equal((await f.service.applyAuthoritativePayment('org-a',order.id,payment)).stale,true);
 assert.equal(f.tables.event_orders[0].status,'REFUNDED');assert.equal(f.l.available_capacity,5);assert.ok(f.tables.event_tickets.every(ticket=>ticket.status==='CANCELED'));
});

test('refund progress retains actual gateway cost and cannot regress on an older received observation',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),order=await f.service.createOrder(intent(f),access),payment=paid(f,order);
 await f.service.applyAuthoritativePayment('org-a',order.id,payment);
 const refund={...payment,status:'REFUND_IN_PROGRESS',gateway_cost_cents:undefined,splits:[{...payment.splits[0],status:'PROCESSING_REFUND'}]};
 await f.service.applyAuthoritativePayment('org-a',order.id,refund);
 assert.equal(f.tables.event_order_financials[0].financial_status,'REFUND_PENDING');assert.equal(f.tables.event_order_financials[0].gateway_cost_cents,40);
 const before=structuredClone(f.tables);assert.equal((await f.service.applyAuthoritativePayment('org-a',order.id,payment)).stale,true);assert.deepEqual(f.tables,before);
});

test('split correlation mismatch cannot issue tickets or mutate financial snapshots',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),order=await f.service.createOrder(intent(f),access),before=structuredClone(f.tables.event_order_financials);
 await assert.rejects(f.service.applyAuthoritativePayment('org-a',order.id,paid(f,order,{amount_cents:1})),error=>error.code==='PAYMENT_CORRELATION_FAILED');
 assert.deepEqual(f.tables.event_order_financials,before);assert.equal(f.tables.event_tickets.length,0);assert.equal(f.l.available_capacity,3);
});

test('simultaneous split caravans cannot oversell capacity or persist a second financial intent',async()=>{
 const f=fixture({splitMode:true,lot:{price:10}}),results=await Promise.allSettled([f.service.createOrder(intent(f,'split-concurrent-A',3),access),f.service.createOrder(intent(f,'split-concurrent-B',3),access)]);
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(results.find(result=>result.status==='rejected').reason.code,'INSUFFICIENT_CAPACITY');assert.equal(f.tables.event_order_financials.length,1);assert.equal(f.tables.event_orders.length,1);assert.equal(f.l.available_capacity,2);assert.equal(f.creates,1);
});
test('legacy end inclusive, v2 UTC end exclusive, paused/closed lots never reopen after refund',()=>{
 const base={status:'ACTIVE',sales_end_date:'2026-12-15 15:00:00'};assert.equal(lotInsideWindow({...base,sales_window_version:1},now,'2026-12-15 15:00:00'),true);assert.equal(lotInsideWindow({...base,sales_window_version:2},now,''),false);
 const e={lot_auto_transition:1,lot_auto_transition_trigger:'SOLD_OUT'},lots=[{category_id:'general',id:'a',sort_order:1,status:'ACTIVE',total_capacity:2,available_capacity:0,confirmed_count:1},{category_id:'general',id:'b',sort_order:2,status:'ACTIVE',total_capacity:2,confirmed_count:0}];
 assert.equal(selectEventOffers(e,lots,now,'',true)[0].id,'a');lots[0].confirmed_count=2;assert.equal(selectEventOffers(e,lots,now,'',true)[0].id,'b');lots[0].confirmed_count=0;lots[0].auto_closed_at='2026-12-15';assert.equal(selectEventOffers(e,lots,now,'',true)[0].id,'b');
});
test('group free checkout emits one real credential per attendee and replay neither reserves nor issues again',async()=>{
 const f=fixture(),i=intent(f);const a=await f.service.createOrder(i,access),b=await f.service.createOrder(i,access);assert.equal(a.id,b.id);assert.equal(f.tables.event_tickets.length,2);assert.equal(new Set(a.items.map(i=>i.ticket.qrcode_token)).size,2);assert.equal(f.l.available_capacity,3);assert.equal(a.status,'PAID');assert.equal(a.total_cents,0);assert.ok(f.tables.event_tickets.every(t=>t.user_id==='member-a'));assert.ok(f.audits.some(a=>a.action==='EVENT_ORDER_CREATED'));
 await assert.rejects(f.service.createOrder({...i,participants:[{name:'Outro'}]},access),e=>e.code==='IDEMPOTENCY_CONFLICT');
});
test('two whole caravans cannot overbook the remaining shared event capacity',async()=>{
 const f=fixture();const results=await Promise.allSettled([f.service.createOrder(intent(f,'concurrent-A',3),access),f.service.createOrder(intent(f,'concurrent-B',3),access)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'INSUFFICIENT_CAPACITY');assert.equal(f.tables.event_tickets.length,3);assert.equal(f.l.available_capacity,2);
});
test('stale offer and audit failure roll back all stock, orders, caravans and credentials',async()=>{
 const f=fixture(),i=intent(f);f.l.price=10;await assert.rejects(f.service.createOrder(i,access),e=>e.code==='OFFER_CHANGED');assert.equal(f.tables.event_orders.length,0);assert.equal(f.l.available_capacity,5);
 const g=fixture();g.setAuditFailure();await assert.rejects(g.service.createOrder(intent(g),access),/AUDIT_UNAVAILABLE/);assert.equal(g.tables.event_orders.length,0);assert.equal(g.tables.event_tickets.length,0);assert.equal(g.l.available_capacity,5);
});
test('tenant and ownership mismatch cannot reveal another purchase',async()=>{
 const f=fixture(),order=await f.service.createOrder(intent(f),access);await assert.rejects(f.service.getOrder('org-b',order.id,access),e=>e.code==='ORDER_NOT_FOUND');await assert.rejects(f.service.getOrder('org-a',order.id,{buyer:{subject:'stranger',email:'x@example.test',name:'X'}}),e=>e.code==='ORDER_NOT_FOUND');
});
test('paid receiver unavailable fails before reservation; uncertain creation never retries or exposes a QR',async()=>{
 const f=fixture({lot:{price:10},noReceiver:true});await assert.rejects(f.service.createOrder(intent(f),access),e=>e.code==='EVENT_PAYMENT_UNAVAILABLE');assert.equal(f.l.available_capacity,5);
 const g=fixture({lot:{price:10},uncertainCreate:true}),i=intent(g),a=await g.service.createOrder(i,access);assert.equal(a.status,'PAYMENT_RECONCILING');assert.equal(a.payment,null);assert.equal(g.creates,1);await g.service.createOrder(i,access);assert.equal(g.creates,1);g.setTime(now+3600000);assert.equal((await g.service.reconcileOrder('org-a',a.id)).status,'UNKNOWN_QR_REVIEW_REQUIRED');assert.equal(g.l.available_capacity,3);
});
test('duplicate webhook is idempotent and gateway values, not webhook values, determine issuance',async()=>{
 const f=fixture({lot:{price:10}}),o=await f.service.createOrder(intent(f),access),p=paid(f,o);f.setPayment(p);const n={id:'evt-1',event:'PAYMENT_RECEIVED',account:{id:'account-a'},payment:{id:'pay-a',value:0,externalReference:p.external_reference,pixQrCodeId:p.gateway_qr_id}};
 await assert.rejects(f.service.webhook('receiver-a','wrong',n),e=>e.code==='INVALID_WEBHOOK_TOKEN');assert.equal(f.tables.event_tickets.length,0);
 f.setPayment({...p,amount_cents:1});assert.equal((await f.service.webhook('receiver-a','secret',n)).ignored,true);assert.equal(f.tables.event_tickets.length,0);
 f.setPayment(p);await f.service.webhook('receiver-a','secret',n);await f.service.webhook('receiver-a','secret',n);await assert.rejects(f.service.webhook('receiver-a','secret',{...n,payment:{...n.payment,value:999}}),e=>e.code==='WEBHOOK_EVENT_CONFLICT');assert.equal(f.tables.event_tickets.length,2);assert.equal(f.tables.event_payment_events.length,1);assert.equal((await f.service.getOrder('org-a',o.id,access)).status,'PAID');
});
test('an existing transfer claim cannot replace a paid credential after its order enters financial review',async()=>{
 const f=fixture({lot:{price:10}}),pending=await f.service.createOrder(intent(f,'review-transfer',1),access);
 const notification=(id)=>({id,event:'PAYMENT_RECEIVED',payment:{id:'pay-a',externalReference:eventPaymentReference('org-a',pending.id),pixQrCodeId:'qr-a'}});
 f.setPayment(paid(f,pending));await f.service.webhook('receiver-a','secret',notification('review-paid'));
 const order=await f.service.getOrder('org-a',pending.id,access),item=order.items[0];
 const claim=await f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',access);
 f.setPayment(paid(f,order,{refunded_cents:500,refunds:[{reference:'external-dashboard',cents:500,status:'DONE'}]}));
 await f.service.webhook('receiver-a','secret',notification('review-external-refund'));
 assert.equal((await f.service.getOrder('org-a',order.id,access)).status,'PAID_NEEDS_REVIEW');
 const before={tickets:structuredClone(f.tables.event_tickets),items:structuredClone(f.tables.event_order_items),capacity:f.l.available_capacity,audits:f.audits.length};
 await assert.rejects(f.service.acceptTransfer('org-a',claim.claim_token,{buyer:{subject:'recipient',email:'recipient@example.test',name:'Destinatário'}}),e=>e.status===409&&e.code==='TRANSFER_UNAVAILABLE');
 assert.deepEqual(f.tables.event_tickets,before.tickets);assert.deepEqual(f.tables.event_order_items,before.items);
 assert.equal(f.l.available_capacity,before.capacity);assert.equal(f.audits.length,before.audits);
 assert.equal(f.tables.event_tickets.find(t=>t.id===item.ticket.id).status,'PAID');
 assert.equal((await f.service.getOrder('org-a',order.id,access)).items[0].ticket.qrcode_token,item.ticket.qrcode_token);
 assert.equal(f.audits.some(a=>a.action==='EVENT_TICKET_TRANSFER_ACCEPTED'),false);
});
test('expiry cancels QR and rechecks gateway before freeing N units exactly once; late payment never oversells',async()=>{
 const f=fixture({lot:{price:10}}),o=await f.service.createOrder(intent(f),access);f.setTime(now+3600000);await f.service.reconcileOrder('org-a',o.id);assert.equal(f.cancels,1);assert.equal(f.l.available_capacity,5);await f.service.reconcileOrder('org-a',o.id);assert.equal(f.l.available_capacity,5);
 f.setPayment(paid(f,o));await f.service.webhook('receiver-a','secret',{id:'late',event:'PAYMENT_RECEIVED',payment:{id:'pay-a',externalReference:eventPaymentReference('org-a',o.id),pixQrCodeId:'qr-a'}});assert.equal(f.tables.event_tickets.length,0);assert.equal((await f.service.getOrder('org-a',o.id,access)).status,'PAID_NEEDS_REVIEW');
});
test('transfer binds verified recipient, replaces the old ticket ID and revokes financial buyer credential access',async()=>{
 const f=fixture(),o=await f.service.createOrder(intent(f),access),item=o.items[0],claim=await f.service.transferItem('org-a',o.id,item.id,'recipient@example.test',access);
 const recipient={buyer:{subject:'recipient',email:'recipient@example.test',name:'Destinatário'}};
 await assert.rejects(f.service.acceptTransfer('org-a',claim.claim_token,{buyer:{subject:'x',email:'other@example.test',name:'X'}}),e=>e.code==='TRANSFER_UNAVAILABLE');
 const accepted=await f.service.acceptTransfer('org-a',claim.claim_token,recipient);assert.equal(accepted.financial_access,false);assert.equal(accepted.total_cents,null);assert.equal(accepted.items.length,1);assert.notEqual(accepted.items[0].ticket.id,item.ticket.id);assert.equal(f.tables.event_tickets.find(t=>t.id===item.ticket.id).status,'CANCELED');
 const rotation=f.audits.find(a=>a.action==='EVENT_TICKET_TRANSFER_ACCEPTED');assert.equal(rotation.organizationId,'org-a');assert.equal(rotation.resource,'event_orders');assert.equal(rotation.resourceId,o.id);assert.equal(rotation.strict,true);assert.deepEqual(rotation.details,{item_id:item.id,event_id:'event-a',replaced_ticket_id:item.ticket.id,new_ticket_id:accepted.items[0].ticket.id,credential_version:2,buyer_subject:'recipient'});
 const original=await f.service.getOrder('org-a',o.id,access);assert.equal(original.items.find(i=>i.id===item.id).ticket,null);assert.ok(original.items.find(i=>i.id!==item.id).ticket.qrcode_token);assert.equal(f.l.available_capacity,3);await assert.rejects(f.service.acceptTransfer('org-a',claim.claim_token,recipient),e=>e.code==='TRANSFER_NOT_FOUND');
});
test('free partial cancellation is approved by finance only and releases one seat once',async()=>{
 const f=fixture(),o=await f.service.createOrder(intent(f),access),item=o.items[0];await f.service.cancelItem('org-a',o.id,item.id,access);assert.equal(f.tables.event_tickets.find(t=>t.id===item.ticket.id).status,'PAID');await assert.rejects(f.service.cancelItem('org-a',o.id,item.id,access,true),e=>e.code==='CANCEL_APPROVAL_FORBIDDEN');const admin={...access,member:{...member,role:'ADMIN'}};await f.service.cancelItem('org-a',o.id,item.id,admin,true);await f.service.cancelItem('org-a',o.id,item.id,admin,true);assert.equal(f.l.available_capacity,4);assert.equal(f.tables.event_tickets.filter(t=>t.status==='PAID').length,1);
});
test('schema uses explicit collation, global-campus nullability and independent payment/QR uniqueness',()=>{
 assert.ok(eventCommerceSchemaStatements.every(s=>s.endsWith('COLLATE=utf8mb4_unicode_ci')));assert.ok(eventCommerceSchemaStatements.find(s=>s.includes('event_orders (')).includes('campus_id VARCHAR(36) NULL'));assert.ok(eventCommerceSchemaStatements.some(s=>s.includes('uq_event_order_qr')));assert.ok(eventCommerceSchemaStatements.some(s=>s.includes("ownership_type VARCHAR(32) NOT NULL DEFAULT 'PLATFORM_CENTRAL'")));
});

test('paid item refunds follow original discounted amount and reverse settlement only after actual DONE',async()=>{
 const f=fixture({lot:{price:10}}),o=await f.service.createOrder(intent(f),access);f.setPayment(paid(f,o));await f.service.webhook('receiver-a','secret',{id:'paid',event:'PAYMENT_RECEIVED',payment:{id:'pay-a',externalReference:eventPaymentReference('org-a',o.id),pixQrCodeId:'qr-a'}});
 const item=(await f.service.getOrder('org-a',o.id,access)).items[0],admin={...access,member:{...member,role:'ADMIN'}};assert.equal(item.amount_cents,900);await f.service.cancelItem('org-a',o.id,item.id,access);await f.service.cancelItem('org-a',o.id,item.id,admin,true);await f.service.cancelItem('org-a',o.id,item.id,admin,true);assert.equal(f.refunds,1);assert.equal(f.l.available_capacity,3);assert.equal(f.settlementCalls.filter(c=>c[0]==='refund').length,0);
 const base=paid(f,o,{refunded_cents:0,refunds:[{reference:'fh-refund:'+item.id,cents:900,status:'PENDING'}]});f.setPayment(base);await f.service.reconcileOrder('org-a',o.id);assert.equal(f.l.available_capacity,3);
 f.setPayment({...base,refunded_cents:900,refunds:[{reference:'fh-refund:'+item.id,cents:900,status:'DONE'}]});await f.service.reconcileOrder('org-a',o.id);await f.service.reconcileOrder('org-a',o.id);assert.equal(f.l.available_capacity,4);assert.equal(f.settlementCalls.filter(c=>c[0]==='refund').length,1);const current=await f.service.getOrder('org-a',o.id,access);assert.equal(current.items.find(i=>i.id===item.id).status,'REFUNDED');assert.equal(current.items.filter(i=>i.status==='PAID').length,1);assert.ok(f.settlementCalls.some(c=>c[0]==='persist'&&c.at(-1).length===2));
});
test('closed sale flags preserve owned history and holder-only wallet, with staff financial redaction',async()=>{
 const f=fixture(),o=await f.service.createOrder(intent(f),access);for(const key of Object.keys(f.flags))f.flags[key]=false;assert.equal((await f.service.myOrders('org-a',access)).data.length,1);assert.equal((await f.service.getOrder('org-a',o.id,access)).items.length,2);
 const leader=await f.service.staffOrders('org-a','event-a',{...member,role:'LEADER'});assert.equal(leader.data[0].total_cents,null);assert.equal(leader.data[0].items[0].amount_cents,null);assert.equal(leader.data[0].items[0].ticket.qrcode_token,undefined);assert.equal(leader.data[0].settlement,undefined);
 await assert.rejects(f.service.staffOrders('org-a','event-a',{...member,role:'ADMIN',campusIds:['campus-b']}),e=>e.code==='STAFF_SCOPE_FORBIDDEN');
});
test('automatic closure is audited under event lock and cannot reopen when confirmed count decreases',async()=>{
 const f=fixture({event:{lot_auto_transition:1,lot_auto_transition_trigger:'SOLD_OUT'},lot:{category_id:'general',total_capacity:2,available_capacity:0}});f.tables.event_tickets.push({id:'legacy1',status:'PAID'},{id:'legacy2',status:'USED'});const first=await f.service.offers('org-a','event-a',access);assert.equal(first.offers.length,0);assert.ok(f.l.auto_closed_at);assert.ok(f.audits.some(a=>a.action==='EVENT_LOT_AUTO_CLOSED'));
 f.tables.event_tickets[0].status='CANCELED';const second=await f.service.offers('org-a','event-a',access);assert.equal(second.offers.length,0);assert.equal(f.calls.filter(c=>c.sql.startsWith('UPDATE event_lots SET auto_closed_at')).length,1);
});
test('a same-tenant member can buy a campus-global event without a fake membership or public page',async()=>{
 const f=fixture({event:{campus_id:null},unpublished:true});f.flags['events.public_pages']=false;f.flags['events.public_checkout']=false;const o=await f.service.createOrder(intent(f),access);assert.equal(o.status,'PAID');assert.equal(o.campus_id,null);
});
test('authenticated non-event webhooks and mismatched accounts are acknowledged without touching another domain',async()=>{
 const f=fixture();const body={id:'evt-saas',event:'PAYMENT_RECEIVED',payment:{id:'saas-payment',externalReference:'saas:subscription'}};assert.equal((await f.service.webhook('receiver-a','secret',body)).ignored,true);assert.equal((await f.service.webhook('receiver-a','secret',{...body,account:{id:'different'}})).ignored,true);assert.equal(f.tables.event_payment_events.length,0);
});

test('legacy uncategorized lots remain manual even when auto-transition is enabled',async()=>{
 const f=fixture({event:{lot_auto_transition:1,lot_auto_transition_trigger:'SOLD_OUT'},lot:{total_capacity:1,available_capacity:0}});f.tables.event_tickets.push({id:'legacy',status:'PAID'});const result=await f.service.offers('org-a','event-a',access);assert.equal(result.offers.length,1);assert.equal(result.offers[0].available_capacity,0);assert.equal(f.l.auto_closed_at,undefined);assert.equal(f.audits.some(a=>a.action==='EVENT_LOT_AUTO_CLOSED'),false);
});
test('last confirmed seat closes the categorized lot in the same transaction before any refund can reopen it',async()=>{
 const f=fixture({event:{lot_auto_transition:1,lot_auto_transition_trigger:'SOLD_OUT'},lot:{category_id:'general',total_capacity:2,available_capacity:2}});const o=await f.service.createOrder(intent(f),access);assert.ok(f.l.auto_closed_at);await f.service.cancelItem('org-a',o.id,o.items[0].id,access);await f.service.cancelItem('org-a',o.id,o.items[0].id,{...access,member:{...member,role:'ADMIN'}},true);assert.equal(f.l.available_capacity,1);assert.equal((await f.service.offers('org-a','event-a',access)).offers.length,0);
});
test('a verified partial refund without item correspondence holds settlement and records the discrepancy',async()=>{
 const f=fixture({lot:{price:10}}),o=await f.service.createOrder(intent(f),access);f.setPayment(paid(f,o,{refunded_cents:500,refunds:[{reference:'external-dashboard',cents:500,status:'DONE'}]}));await f.service.webhook('receiver-a','secret',{id:'external-refund',event:'PAYMENT_PARTIALLY_REFUNDED',payment:{id:'pay-a',externalReference:eventPaymentReference('org-a',o.id),pixQrCodeId:'qr-a'}});assert.equal(f.tables.event_tickets.length,0);assert.ok(f.settlementCalls.some(c=>c[0]==='hold'));assert.equal(f.tables.event_orders[0].refund_cents,500);assert.equal((await f.service.getOrder('org-a',o.id,access)).status,'PAID_NEEDS_REVIEW');assert.ok(f.audits.some(a=>a.action==='EVENT_REFUND_ALLOCATION_REVIEW'));
});
test('full REFUNDED observed first releases all held capacity and reverses every original settlement item',async()=>{
 const f=fixture({lot:{price:10}}),o=await f.service.createOrder(intent(f),access);f.setPayment(paid(f,o,{status:'REFUNDED',refunded_cents:o.total_cents,refunds:[]}));await f.service.webhook('receiver-a','secret',{id:'full-refund-first',event:'PAYMENT_REFUNDED',payment:{id:'pay-a',externalReference:eventPaymentReference('org-a',o.id),pixQrCodeId:'qr-a'}});assert.equal(f.tables.event_tickets.length,0);assert.equal(f.l.available_capacity,5);assert.equal(f.settlementCalls.filter(c=>c[0]==='refund').length,2);assert.equal(f.settlementCalls.filter(c=>c[0]==='confirm').length,1);assert.equal((await f.service.getOrder('org-a',o.id,access)).status,'REFUNDED');
});

const groupBody=(key='create-group-1')=>({organization_id:'org-a',event_id:'event-a',mode:'INDIVIDUAL',name:'Caravana de adesão',origin:'Cidade sintética',idempotency_key:key});
const attendee=(label)=>({buyer:{subject:'participant-'+label,email:label+'@example.test',name:'Pessoa '+label},member:null});
const individualIntent=(f,token,key='join-intent-1',share=false)=>({...intent(f,key,1),caravan_invite_token:token,share_name_with_coordinator:share});
async function makeGroup(f){const group=(await f.caravans.create(groupBody(),access)).data;const invitation=(await f.caravans.invite('org-a',group.id,undefined,access)).data;return{group,invitation};}

test('mode B creation is idempotent and creates neither payment, membership nor stock reservation',async()=>{
 const f=fixture(),a=await f.caravans.create(groupBody(),access),b=await f.caravans.create(groupBody(),access);assert.equal(a.data.id,b.data.id);assert.equal(a.data.mode,'INDIVIDUAL');assert.equal(f.tables.event_caravans.length,1);assert.equal(f.tables.event_orders.length,0);assert.equal(f.tables.event_tickets.length,0);assert.equal(f.l.available_capacity,5);assert.equal(f.creates,0);assert.ok(f.audits.some(a=>a.action==='EVENT_INDIVIDUAL_CARAVAN_CREATED'));assert.equal(f.tables.event_buyers.length,1);
 await assert.rejects(f.caravans.create({...groupBody(),name:'Outro grupo'},access),e=>e.code==='IDEMPOTENCY_CONFLICT');
 f.flags['events.caravan_individual_signup']=false;assert.equal((await f.caravans.create(groupBody(),access)).data.id,a.data.id);await assert.rejects(f.caravans.create(groupBody('another-create-key'),access),e=>e.code==='CARAVAN_INDIVIDUAL_DISABLED');
});
test('mode B invites store only hashed capability and yield a canonical HTTPS published-page link',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f);assert.match(invitation.token,/^[a-zA-Z0-9_-]{43}$/);assert.equal(invitation.join_url,'https://faithhubs.com/e/igreja/encontro?caravana='+invitation.token);assert.notEqual(f.tables.event_caravan_invitations[0].token_hash,invitation.token);assert.equal(JSON.stringify(f.audits).includes(invitation.token),false);assert.equal(f.l.available_capacity,5);
 const preview=await f.caravans.preview('org-a','event-a',invitation.token);assert.equal(preview.data.caravan.id,group.id);assert.equal(preview.data.min_size,1);assert.equal(preview.data.caravan.mode,'INDIVIDUAL');for(const key of ['owner_subject','email','token_hash','participants','qrcode','total_cents'])assert.equal(JSON.stringify(preview).includes(key),false);
 const panel=await f.caravans.get('org-a',group.id,access);assert.equal(panel.data.invitations[0].invite_id,invitation.invite_id);assert.equal(JSON.stringify(panel).includes(invitation.token),false);
});
test('mode B permits one own attendee below central min-size and uses regular price without group discount',async()=>{
 const f=fixture({lot:{price:10}}),{group,invitation}=await makeGroup(f),person=attendee('one');const o=await f.service.createOrder(individualIntent(f,invitation.token),person);assert.equal(o.total_cents,1000);assert.equal(o.quantity,1);assert.equal(o.status,'AWAITING_PAYMENT');assert.equal(o.caravan.mode,'INDIVIDUAL');assert.equal(o.caravan.id,group.id);assert.equal(JSON.parse(f.tables.event_orders[0].offer_snapshot).discount_bps,0);assert.equal(JSON.parse(f.tables.event_orders[0].offer_snapshot).caravan_mode,'INDIVIDUAL');assert.equal(f.tables.event_order_items[0].coordinator_name_visible,0);assert.equal(f.tables.event_order_items[0].holder_subject,person.buyer.subject);assert.equal(f.creates,1);assert.equal(f.l.available_capacity,4);assert.equal(f.settlementCalls.filter(c=>c[0]==='persist').length,1);
 await assert.rejects(f.service.createOrder(individualIntent(f,invitation.token,'second-own-order'),person),e=>e.code==='CARAVAN_ALREADY_JOINED');assert.equal(f.creates,1);assert.equal(f.l.available_capacity,4);
});
test('mode B invite is not permission to see coordinator panel or another participant order',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f),person=attendee('one'),other=attendee('two');const o=await f.service.createOrder(individualIntent(f,invitation.token),person);await assert.rejects(f.caravans.get('org-a',group.id,person),e=>e.code==='CARAVAN_NOT_FOUND');await assert.rejects(f.service.getOrder('org-a',o.id,access),e=>e.code==='ORDER_NOT_FOUND');await assert.rejects(f.service.getOrder('org-a',o.id,other),e=>e.code==='ORDER_NOT_FOUND');await assert.rejects(f.caravans.get('org-b',group.id,access),e=>e.code==='CARAVAN_NOT_FOUND');
});
test('mode B coordinator receives aggregate attendance and only explicitly consented names',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f);await f.service.createOrder({...individualIntent(f,invitation.token,'join-name-shared',true),participants:[{name:'Nome permitido'}]},attendee('one'));await f.service.createOrder({...individualIntent(f,invitation.token,'join-name-private'),participants:[{name:'Nome privado'}]},attendee('two'));const panel=await f.caravans.get('org-a',group.id,access);assert.equal(panel.data.counts.confirmed,2);assert.equal(panel.data.anonymous_participants_count,1);assert.deepEqual(panel.data.participants,[{display_name:'Nome permitido',registration_status:'CONFIRMED',checked_in:false}]);const text=JSON.stringify(panel);for(const forbidden of ['Nome privado','@example.test','qrcode_token','short_code','amount_cents','buyer_subject','holder_subject','ticket_id','order_id'])assert.equal(text.includes(forbidden),false,forbidden);
});
test('mode B does not expose the replacement holder after a consented participant transfers the ticket',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f),person=attendee('one'),o=await f.service.createOrder(individualIntent(f,invitation.token,'join-transfer',true),person);const offer=await f.service.transferItem('org-a',o.id,o.items[0].id,'new-holder@example.test',person);const recipient={buyer:{subject:'new-holder',email:'new-holder@example.test',name:'Titular privado'}};await f.service.acceptTransfer('org-a',offer.claim_token,recipient);const panel=await f.caravans.get('org-a',group.id,access);assert.equal(panel.data.counts.confirmed,1);assert.equal(panel.data.participants.length,0);assert.equal(panel.data.anonymous_participants_count,1);assert.equal(JSON.stringify(panel).includes('Titular privado'),false);assert.equal(Number(f.tables.event_order_items[0].coordinator_name_visible),0);
});
test('mode B capacity is counted across pending and confirmed own orders under the shared event lock',async()=>{
 const f=fixture({event:{caravan_max_size:2}}),{invitation}=await makeGroup(f);await f.service.createOrder(individualIntent(f,invitation.token,'group-first'),attendee('one'));const outcomes=await Promise.allSettled([f.service.createOrder(individualIntent(f,invitation.token,'group-second'),attendee('two')),f.service.createOrder(individualIntent(f,invitation.token,'group-third'),attendee('three'))]);assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(outcomes.find(x=>x.status==='rejected').reason.code,'CARAVAN_FULL');assert.equal(f.tables.event_tickets.length,2);assert.equal(f.l.available_capacity,3);
});
test('mode B invite expiration/revocation blocks new joins but preserves exact retries, paid history and owner revocation with flags off',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f),person=attendee('one'),raw=individualIntent(f,invitation.token),o=await f.service.createOrder(raw,person);f.flags['events.caravan_individual_signup']=false;f.flags['events.public_checkout']=false;await f.caravans.revoke('org-a',group.id,invitation.invite_id,access);assert.equal((await f.service.createOrder(raw,person)).id,o.id);assert.equal((await f.caravans.get('org-a',group.id,access)).data.counts.confirmed,1);assert.equal((await f.service.getOrder('org-a',o.id,person)).items[0].ticket.status,'PAID');f.flags['events.caravan_individual_signup']=true;f.flags['events.public_checkout']=true;
 await assert.rejects(f.service.createOrder(individualIntent(f,invitation.token,'after-revoke'),attendee('two')),e=>e.code==='CARAVAN_INVITE_UNAVAILABLE');await assert.rejects(f.service.createOrder({...raw,share_name_with_coordinator:true},person),e=>e.code==='IDEMPOTENCY_CONFLICT');assert.equal(f.l.available_capacity,4);
 const g=fixture(),created=await makeGroup(g);g.setTime(now+8*86400000);await assert.rejects(g.caravans.preview('org-a','event-a',created.invitation.token),e=>e.code==='CARAVAN_INVITE_UNAVAILABLE');await assert.rejects(g.service.createOrder(individualIntent(g,created.invitation.token),attendee('one')),e=>e.code==='CARAVAN_INVITE_UNAVAILABLE');assert.equal(g.l.available_capacity,5);
});
test('mode B requires a public published page to mint share links, but member can create an empty group without it',async()=>{
 const f=fixture({unpublished:true}),group=(await f.caravans.create(groupBody(),access)).data;assert.equal(group.mode,'INDIVIDUAL');await assert.rejects(f.caravans.invite('org-a',group.id,undefined,access),e=>e.code==='PUBLIC_EVENT_PAGE_REQUIRED');assert.equal(f.tables.event_caravan_invitations.length,0);assert.equal(f.l.available_capacity,5);
});
test('mode B cannot disguise N attendees, other payer contacts, changed consent or central group ID as an individual join',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f);await assert.rejects(f.service.createOrder({...individualIntent(f,invitation.token),participants:[{name:'A'},{name:'B'}]},attendee('one')),e=>e.code==='INVALID_CARAVAN_INDIVIDUAL_ORDER');await assert.rejects(f.service.createOrder({...individualIntent(f,invitation.token),participants:[{name:'A',email:'another@example.test'}]},attendee('one')),e=>e.code==='CARAVAN_OWN_PARTICIPANT_REQUIRED');await assert.rejects(f.service.createOrder({...intent(f),caravan:{id:group.id}},access),e=>e.code==='INVALID_CARAVAN_MODE');await assert.rejects(f.service.createOrder({...individualIntent(f,invitation.token),share_name_with_coordinator:'true'},attendee('one')),e=>e.code==='INVALID_CARAVAN_CONSENT');assert.equal(f.tables.event_orders.length,0);assert.equal(f.l.available_capacity,5);
 f.flags['events.caravan_sales']=false;await assert.rejects(f.service.createOrder({...intent(f),caravan:undefined},access),e=>e.code==='CARAVAN_REQUIRED');assert.equal((await f.service.offers('org-a','event-a',access)).max_quantity,1);
});
test('mode B creation audit failure rolls back the group and buyer link, leaving no invite or reservation',async()=>{
 const f=fixture();f.setAuditFailure();await assert.rejects(f.caravans.create(groupBody(),access),/AUDIT_UNAVAILABLE/);assert.equal(f.tables.event_caravans.length,0);assert.equal(f.tables.event_buyers.length,0);assert.equal(f.tables.event_caravan_invitations.length,0);assert.equal(f.l.available_capacity,5);
});

test('mode B duplicate-recipient transfers are rejected before rotating credentials; concurrent accepts preserve one active holder per group',async()=>{
 const f=fixture(),{invitation}=await makeGroup(f),one=attendee('one'),two=attendee('two'),o1=await f.service.createOrder(individualIntent(f,invitation.token,'one-join'),one),o2=await f.service.createOrder(individualIntent(f,invitation.token,'two-join'),two),recipient=attendee('recipient');const c1=await f.service.transferItem('org-a',o1.id,o1.items[0].id,recipient.buyer.email,one),c2=await f.service.transferItem('org-a',o2.id,o2.items[0].id,recipient.buyer.email,two);const results=await Promise.allSettled([f.service.acceptTransfer('org-a',c1.claim_token,recipient),f.service.acceptTransfer('org-a',c2.claim_token,recipient)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'CARAVAN_ALREADY_JOINED');assert.equal(f.tables.event_tickets.filter(t=>t.status==='PAID').length,2);assert.equal(f.tables.event_order_items.filter(i=>i.holder_subject===recipient.buyer.subject).length,1);const rejectedOriginal=results[0].status==='rejected'?o1:o2;assert.equal(f.tables.event_tickets.find(t=>t.id===rejectedOriginal.items[0].ticket.id).status,'PAID');
});
test('mode B concurrent direct join and transfer claim cannot both produce an active place for the same recipient',async()=>{
 const f=fixture(),{invitation}=await makeGroup(f),one=attendee('one'),recipient=attendee('recipient'),o=await f.service.createOrder(individualIntent(f,invitation.token,'one-join'),one),claim=await f.service.transferItem('org-a',o.id,o.items[0].id,recipient.buyer.email,one);const results=await Promise.allSettled([f.service.createOrder(individualIntent(f,invitation.token,'recipient-join'),recipient),f.service.acceptTransfer('org-a',claim.claim_token,recipient)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'CARAVAN_ALREADY_JOINED');assert.equal(f.tables.event_order_items.filter(i=>i.holder_subject===recipient.buyer.subject).length,1);
});
test('mode B an actually cancelled own registration frees group capacity and permits a new independent order',async()=>{
 const f=fixture({event:{caravan_max_size:2}}),{group,invitation}=await makeGroup(f),person=attendee('one'),o=await f.service.createOrder(individualIntent(f,invitation.token,'old-registration'),person);await f.service.cancelItem('org-a',o.id,o.items[0].id,person);await f.service.cancelItem('org-a',o.id,o.items[0].id,{...access,member:{...member,role:'ADMIN'}},true);const next=await f.service.createOrder(individualIntent(f,invitation.token,'new-registration'),person);assert.notEqual(next.id,o.id);assert.equal((await f.caravans.get('org-a',group.id,access)).data.counts.cancelled,1);assert.equal((await f.caravans.get('org-a',group.id,access)).data.counts.confirmed,1);assert.equal(f.l.available_capacity,4);
});
test('mode B revoked invites are idempotent and invitation expiry rejects invalid calendar or missing timezone',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f);for(const expiry of ['2026-12-16T24:00:00Z','2026-12-16T12:65:00Z','2026-12-16T12:00:00','2026-02-31T12:00:00Z','2026-12-15T15:00:00Z','2027-04-01T15:00:00Z'])await assert.rejects(f.caravans.invite('org-a',group.id,expiry,access),e=>e.code==='INVALID_INVITE_EXPIRY');await f.caravans.revoke('org-a',group.id,invitation.invite_id,access);assert.equal((await f.caravans.revoke('org-a',group.id,invitation.invite_id,access)).revoked,true);await assert.rejects(f.caravans.revoke('org-a',group.id,'missing-invite',access),e=>e.code==='CARAVAN_INVITE_UNAVAILABLE');
});

test('mode B public checkout kill-switch blocks invite preview and new PWA joins while preserving previous order and group history',async()=>{
 const f=fixture(),{group,invitation}=await makeGroup(f),raw=individualIntent(f,invitation.token),o=await f.service.createOrder(raw,access);f.flags['events.public_checkout']=false;await assert.rejects(f.caravans.preview('org-a','event-a',invitation.token,access),e=>e.code==='CARAVAN_INVITE_UNAVAILABLE');const anotherMember={...access,buyer:{...access.buyer,subject:'another-member'}};await assert.rejects(f.service.createOrder(individualIntent(f,invitation.token,'new-pwa-join'),anotherMember),e=>e.code==='CARAVAN_INVITE_UNAVAILABLE');assert.equal((await f.service.createOrder(raw,access)).id,o.id);assert.equal((await f.caravans.get('org-a',group.id,access)).data.counts.confirmed,1);
});

test('paid obligations remain transferable with all sale flags off while old credentials, ownership and new-sale restrictions remain enforced',async()=>{
 const f=fixture({lot:{price:10}}),pending=await f.service.createOrder(intent(f,'paid-before-kill',1),access);f.setPayment(paid(f,pending));await f.service.webhook('receiver-a','secret',{id:'settled-before-kill',event:'PAYMENT_RECEIVED',payment:{id:'pay-a',pixQrCodeId:'qr-a',externalReference:eventPaymentReference('org-a',pending.id)}});
 const order=await f.service.getOrder('org-a',pending.id,access),item=order.items[0];for(const key of Object.keys(f.flags))f.flags[key]=false;
 await assert.rejects(f.service.transferItem('org-b',order.id,item.id,'recipient@example.test',access),e=>e.code==='ORDER_NOT_FOUND');await assert.rejects(f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',attendee('stranger')),e=>e.code==='ITEM_NOT_FOUND');
 const claim=await f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',access),recipient={buyer:{subject:'recipient',email:'recipient@example.test',name:'Novo titular'}};
 await assert.rejects(f.service.acceptTransfer('org-b',claim.claim_token,recipient),e=>e.code==='TRANSFER_NOT_FOUND');await assert.rejects(f.service.acceptTransfer('org-a',claim.claim_token,attendee('wrong-email')),e=>e.code==='TRANSFER_UNAVAILABLE');
 const accepted=await f.service.acceptTransfer('org-a',claim.claim_token,recipient);assert.equal(accepted.financial_access,false);assert.equal(accepted.total_cents,null);assert.notEqual(accepted.items[0].ticket.id,item.ticket.id);assert.notEqual(accepted.items[0].ticket.qrcode_token,item.ticket.qrcode_token);assert.equal(f.tables.event_tickets.find(t=>t.id===item.ticket.id).status,'CANCELED');assert.equal(accepted.items[0].ticket.status,'PAID');assert.equal((await f.service.getOrder('org-a',order.id,access)).items[0].ticket,null);assert.equal(f.tables.event_orders.length,1);assert.equal(f.creates,1);assert.equal(f.l.available_capacity,4);assert.ok(f.audits.some(a=>a.action==='EVENT_TICKET_TRANSFER_CREATED'));assert.ok(f.audits.some(a=>a.action==='EVENT_TICKET_TRANSFER_ACCEPTED'));
 await assert.rejects(f.service.createOrder(intent(f,'new-sale-after-kill',1),access),e=>e.code==='EVENT_COMMERCE_DISABLED');await assert.rejects(f.service.acceptTransfer('org-a',claim.claim_token,recipient),e=>e.code==='TRANSFER_NOT_FOUND');
});
test('sale flags off never bypass used-ticket, changed-campus, event deadline or transfer expiry checks',async()=>{
 const f=fixture(),order=await f.service.createOrder(intent(f,'before-kill-guards',1),access),item=order.items[0];for(const key of Object.keys(f.flags))f.flags[key]=false;
 const ticket=()=>f.tables.event_tickets.find(t=>t.id===item.ticket.id);ticket().status='USED';await assert.rejects(f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',access),e=>e.code==='TICKET_TRANSFER_UNAVAILABLE');ticket().status='PAID';f.e.campus_id='campus-b';await assert.rejects(f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',access),e=>e.code==='EVENT_CHANGED');f.e.campus_id='campus-a';
 const claim=await f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',access);f.setTime(now+25*3600000);await assert.rejects(f.service.acceptTransfer('org-a',claim.claim_token,{buyer:{subject:'recipient',email:'recipient@example.test',name:'Destinatário'}}),e=>e.code==='TRANSFER_UNAVAILABLE');assert.equal(ticket().status,'PAID');f.setTime(Date.parse('2027-01-01T00:00:00Z'));await assert.rejects(f.service.transferItem('org-a',order.id,item.id,'recipient@example.test',access),e=>e.code==='TICKET_TRANSFER_UNAVAILABLE');assert.equal(f.tables.event_tickets.length,1);
});

test('can_cancel is authoritative for the financial buyer, transferred recipient, pending Pix and used credentials',async()=>{
 const f=fixture(),o=await f.service.createOrder(intent(f,'cancel-ownership',1),access);assert.equal(o.items[0].can_cancel,true);const claim=await f.service.transferItem('org-a',o.id,o.items[0].id,'recipient@example.test',access),recipient={buyer:{subject:'recipient',email:'recipient@example.test',name:'Destinatário'}},accepted=await f.service.acceptTransfer('org-a',claim.claim_token,recipient);assert.equal(accepted.items[0].can_cancel,false);const payer=await f.service.getOrder('org-a',o.id,access);assert.equal(payer.items[0].ticket,null);assert.equal(payer.items[0].can_cancel,true);f.tables.event_tickets.find(t=>t.id===accepted.items[0].ticket.id).status='USED';assert.equal((await f.service.getOrder('org-a',o.id,access)).items[0].can_cancel,false);
 const g=fixture({lot:{price:10}}),pending=await g.service.createOrder(intent(g,'pending-cancel-rights',1),access);assert.equal(pending.items[0].status,'RESERVED');assert.equal(pending.items[0].can_cancel,false);
});
