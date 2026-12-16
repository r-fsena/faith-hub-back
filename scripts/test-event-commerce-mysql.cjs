/* Dedicated disposable MySQL only. Never reads .env, DB_HOST, Secrets Manager or production stages. */
process.env.AWS_EC2_METADATA_DISABLED='true';
process.env.EVENT_COMMERCE_ENVIRONMENT='development';
const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto'),mysql=require('mysql2/promise'),ts=require('typescript');
if(!process.argv.includes('--local-container')){
 console.log('Plan only: start tests/events-isolated/compose.yml, then run this script with --local-container. No database connection attempted.');
 process.exit(0);
}
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,resolveJsonModule:true}}).outputText,f);
const {createEventCommerceService}=require('../src/services/eventCommerceService.ts');
const {createEventCaravanService}=require('../src/services/eventCaravanService.ts');
const settlement=require('../src/services/eventSettlementService.ts');
const {eventPaymentReference}=require('../src/services/eventCommercePayments.ts');
const {statements}=require('../migrate_event_commerce.cjs');
const database='fh_events_isolated_'+crypto.randomBytes(8).toString('hex');
const config={host:'127.0.0.1',port:53316,user:'root',password:'faith-events-isolated-test-only',connectTimeout:3000,multipleStatements:false,dateStrings:true,timezone:'Z'};
const org='events-test-org',otherOrg='events-test-other',campus='events-test-campus';
let admin,pool,created=false,checks=0;
const check=()=>checks++;
async function main(){
 admin=await mysql.createConnection({...config,database:'faith_events_test_guard'});
 const [markers]=await admin.query('SELECT purpose FROM environment_marker WHERE id=1');
 assert.equal(markers[0]?.purpose,'ISOLATED_LOCAL_EVENTS_FIXTURE_ONLY','A dedicated non-production fixture marker is mandatory.');
 assert.match(database,/^fh_events_isolated_[a-f0-9]{16}$/);
 await admin.query('CREATE DATABASE '+database+' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');created=true;
 pool=mysql.createPool({...config,database,connectionLimit:12});
 await pool.query(`CREATE TABLE organizations(id VARCHAR(36) PRIMARY KEY,name VARCHAR(200),slug VARCHAR(100)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
 await pool.query(`CREATE TABLE events(id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36),campus_id VARCHAR(36),title VARCHAR(255),description TEXT,start_date DATETIME,end_date DATETIME,location VARCHAR(500),status ENUM('DRAFT','PUBLISHED','CANCELED','FINISHED'),capacity INT NULL,lot_auto_transition TINYINT DEFAULT 0,lot_auto_transition_trigger VARCHAR(20) DEFAULT 'BOTH',caravan_enabled TINYINT DEFAULT 1,caravan_min_size INT DEFAULT 2,caravan_max_size INT DEFAULT 50,caravan_discount_bps INT DEFAULT 0,caravan_max_per_buyer INT DEFAULT 100,FOREIGN KEY(organization_id) REFERENCES organizations(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
 await pool.query(`CREATE TABLE event_lots(id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36),event_id VARCHAR(36),name VARCHAR(100),price DECIMAL(10,2),total_capacity INT,available_capacity INT,category_id VARCHAR(64),sort_order INT DEFAULT 0,status VARCHAR(20) DEFAULT 'ACTIVE',sales_window_version INT DEFAULT 2,sales_start_date DATETIME NULL,sales_end_date DATETIME NULL,auto_closed_at DATETIME(3) NULL,FOREIGN KEY(event_id) REFERENCES events(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
 await pool.query(`CREATE TABLE event_tickets(id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36),event_id VARCHAR(36),lot_id VARCHAR(36),user_id VARCHAR(128),status ENUM('PENDING','PAID','CANCELED','USED'),qrcode_token VARCHAR(255) UNIQUE,short_code VARCHAR(40),price_paid DECIMAL(10,2),attendee_name VARCHAR(160),attendee_email VARCHAR(254),attendee_cpf VARCHAR(20),attendee_whatsapp VARCHAR(30),scanned_at DATETIME NULL,scanned_by VARCHAR(160),created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),FOREIGN KEY(event_id) REFERENCES events(id),FOREIGN KEY(lot_id) REFERENCES event_lots(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
 await pool.query(`CREATE TABLE security_audit_logs(id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(100),campus_id VARCHAR(100),user_id VARCHAR(128),user_email VARCHAR(254),user_role VARCHAR(40),action VARCHAR(100),resource VARCHAR(100),resource_id VARCHAR(100),details JSON,ip_address VARCHAR(100),user_agent VARCHAR(1000),status VARCHAR(20)) ENGINE=InnoDB`);
 for(const statement of statements)await pool.query(statement);
 await pool.query('INSERT INTO organizations VALUES(?,?,?)',[org,'Organização sintética','events-test-org']);
 await pool.query("INSERT INTO event_payment_receivers(id,organization_id,provider,ownership_type,account_id,secret_arn,enabled,reservation_minutes) VALUES('test-receiver','global','ASAAS','PLATFORM_CENTRAL','fake-account','NOT_A_REAL_SECRET',1,15)");
 const features={flags:{'events.module_enabled':true,'events.commerce_v2':true,'events.caravan_sales':true,'events.caravan_individual_signup':true,'events.public_pages':true,'events.public_checkout':true,'events.paid_ticketing':true,'events.lot_auto_transition':false}};
 const read=async(sql,params)=>{const[rows]=await pool.query(sql,params);return{rows};};
 const payments=new Map();let rate=500;
 const adapter={verifyWebhook:t=>t==='fixture-token',createPix:async order=>{const p={id:'',gateway_qr_id:'qr-'+order.id,status:'AWAITING_PAYMENT',amount_cents:Number(order.total_cents),external_reference:eventPaymentReference(org,order.id),paid_at:null,pix_copy_paste:'TEST_ONLY_NOT_A_PIX'};payments.set(order.id,p);return p;},inspect:async id=>[...payments.values()].find(p=>p.id===id),findOrder:async order=>payments.get(order.id)?.id?payments.get(order.id):null,cancel:async qr=>{const p=[...payments.values()].find(p=>p.gateway_qr_id===qr);if(p)p.qr_cancelled=true;},refund:async(id,cents,reference)=>{const p=[...payments.values()].find(p=>p.id===id);p.refunds=[...(p.refunds||[]),{reference,cents,status:'DONE'}];p.refunded_cents=(p.refunded_cents||0)+cents;if(p.refunded_cents===p.amount_cents)p.status='REFUNDED';}};
 const deps={connection:()=>pool.getConnection(),read,features:async()=>features,adapter:async()=>adapter,settlement:{load:async()=>({environment:'development',revision:1,platform_fee_bps:rate,enabled:true}),build:settlement.buildEventSettlementSnapshot,persist:settlement.persistEventSettlement,confirm:settlement.confirmEventSettlement,refund:settlement.refundEventSettlementItem,hold:settlement.holdEventSettlement}};
 const service=createEventCommerceService(deps),caravans=createEventCaravanService(deps);
 const access=(subject,role='MEMBER')=>({buyer:{subject,email:subject+'@example.test',name:subject,legacyUserId:subject},member:{userId:subject,email:subject+'@example.test',name:subject,role,organizationId:org,campusIds:[campus],operationalPermissions:[],isSuperAdmin:false}});
 const owner=access('owner');
 async function seed(eventId,capacity,price=0){
  await pool.query("INSERT INTO events(id,organization_id,campus_id,title,description,start_date,end_date,location,status,capacity,caravan_max_size) VALUES(?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 DAY),DATE_ADD(UTC_TIMESTAMP(),INTERVAL 11 DAY),?,'PUBLISHED',?,?)",[eventId,org,campus,'Evento sintético','Teste isolado','Local sintético',capacity,50]);
  await pool.query('INSERT INTO event_lots(id,organization_id,event_id,name,price,total_capacity,available_capacity,category_id) VALUES(?,?,?,?,?,?,?,?)',[eventId+'-lot',org,eventId,'Geral',price,capacity,capacity,'Geral']);
  await pool.query('INSERT INTO event_pages(organization_id,environment,event_id,slug,published_revision,published_json) VALUES(?,?,?,?,1,?)',[org,'development',eventId,eventId,JSON.stringify({fixture:true})]);
 }
 async function input(eventId,who,key,participants,extra={}){const offer=(await service.offers(org,eventId,who)).offers[0];return{organization_id:org,event_id:eventId,lot_id:offer.lot_id,offer_version:offer.offer_version,idempotency_key:key,participants,...extra};}
 await seed('race-event',5);
 const request=await input('race-event',owner,'race-group-a',[{name:'A'},{name:'B'},{name:'C'}],{caravan:{name:'Grupo A'}});
 const raced=await Promise.allSettled([service.createOrder(request,owner),service.createOrder({...request,idempotency_key:'race-group-b',caravan:{name:'Grupo B'}},owner)]);
 assert.equal(raced.filter(r=>r.status==='fulfilled').length,1);assert.equal(raced.find(r=>r.status==='rejected').reason.code,'INSUFFICIENT_CAPACITY');assert.equal((await read('SELECT available_capacity FROM event_lots WHERE organization_id=? AND event_id=?',[org,'race-event'])).rows[0].available_capacity,2);check();
 await assert.rejects(service.offers(otherOrg,'race-event',access('other')),e=>e.status===404);check();
 const group=(await caravans.create({organization_id:org,event_id:'race-event',mode:'INDIVIDUAL',name:'Delegação teste',idempotency_key:'new-individual-group'},owner)).data;
 const invite=(await caravans.invite(org,group.id,null,owner)).data;
 const a=access('alice'),b=access('bob');
 const [i1,i2]=await Promise.all([input('race-event',a,'individual-alice',[{name:'Alice'}],{caravan_invite_token:invite.token,share_name_with_coordinator:true}),input('race-event',b,'individual-bob',[{name:'Bob'}],{caravan_invite_token:invite.token,share_name_with_coordinator:false})]);
 const [o1,o2]=await Promise.all([service.createOrder(i1,a),service.createOrder(i2,b)]);
 assert.equal(o1.status,'PAID');assert.equal(o2.status,'PAID');assert.equal(o1.quantity,1);check();
 const panel=(await caravans.get(org,group.id,owner)).data;
 assert.equal(panel.counts.confirmed,2);assert.equal(panel.participants.length,1);assert.equal(panel.participants[0].display_name,'Alice');assert.equal(JSON.stringify(panel).includes(o1.id),false);assert.equal(JSON.stringify(panel).includes('qrcode'),false);check();
 await caravans.revoke(org,group.id,invite.invite_id,owner);
 assert.equal((await service.createOrder(i1,a)).id,o1.id);await assert.rejects(caravans.preview(org,'race-event',invite.token),e=>e.status===404);check();
 features.flags['events.caravan_individual_signup']=false;assert.equal((await caravans.get(org,group.id,owner)).data.counts.confirmed,2);features.flags['events.caravan_individual_signup']=true;check();
 await seed('paid-event',2,50);
 const paidInput=await input('paid-event',owner,'paid-single-order',[{name:'Pagador sintético'}]);
 const pending=await service.createOrder(paidInput,owner);assert.equal(pending.status,'AWAITING_PAYMENT');assert.equal(pending.items[0].ticket,null);rate=900;check();
 const payment=payments.get(pending.id);Object.assign(payment,{id:'fixture-payment',status:'RECEIVED',paid_at:new Date().toISOString()});
 const notification={id:'fixture-received',event:'PAYMENT_RECEIVED',payment:{id:payment.id,pixQrCodeId:payment.gateway_qr_id,externalReference:payment.external_reference}};
 await service.webhook('test-receiver','fixture-token',notification);await service.webhook('test-receiver','fixture-token',notification);
 const confirmed=await service.getOrder(org,pending.id,owner);assert.equal(confirmed.items[0].ticket.status,'PAID');assert.equal((await read('SELECT COUNT(*) AS n FROM event_tickets WHERE organization_id=? AND event_id=?',[org,'paid-event'])).rows[0].n,1);
 const snapshot=(await read('SELECT platform_fee_cents,church_net_cents FROM event_order_settlements WHERE organization_id=? AND order_id=?',[org,pending.id])).rows[0];assert.equal(Number(snapshot.platform_fee_cents),250);assert.equal(Number(snapshot.church_net_cents),4750);check();
 await service.cancelItem(org,pending.id,confirmed.items[0].id,owner);await service.cancelItem(org,pending.id,confirmed.items[0].id,access('finance-admin','ADMIN'),true);
 await service.reconcileOrder(org,pending.id);
 const refunded=await service.getOrder(org,pending.id,owner);assert.equal(refunded.status,'REFUNDED');assert.equal((await read('SELECT status FROM event_tickets WHERE organization_id=? AND event_id=?',[org,'paid-event'])).rows[0].status,'CANCELED');check();
 console.log(JSON.stringify({status:'PASSED_ISOLATED_MYSQL',checks,database,real_gateway_calls:0,production_access:false}));
}
main().catch(error=>{console.error(error.code||error.name,error.message);process.exitCode=1;}).finally(async()=>{await pool?.end();if(created&&/^fh_events_isolated_[a-f0-9]{16}$/.test(database))await admin.query('DROP DATABASE '+database);await admin?.end();});
