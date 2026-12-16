process.env.AWS_EC2_METADATA_DISABLED='true';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
const {execFileSync}=require('node:child_process');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
// Run the actual aggregate SQL against in-memory relational fixtures. Python's
// bundled SQLite needs no service/network or extra packages. This checks join,
// deduplication and counting semantics; it does not replace MySQL homologation.
const sqlite=String.raw`
import json,sqlite3,sys
p=json.load(sys.stdin)
c=sqlite3.connect(':memory:')
c.row_factory=sqlite3.Row
c.create_function('DATE_FORMAT',2,lambda value,format:value)
c.create_function('JSON_UNQUOTE',1,lambda value:value)
definitions={
 'events':['id','organization_id','campus_id','start_date','status'],
 'event_tickets':['id','organization_id','event_id','status','scanned_at'],
 'event_orders':['id','organization_id','event_id'],
 'security_audit_logs':['organization_id','action','resource','status','resource_id','details']
}
for table,columns in definitions.items():
 c.execute('CREATE TABLE '+table+'('+','.join(name+' TEXT' for name in columns)+')')
 for row in p['tables'][table]:
  c.execute('INSERT INTO '+table+' VALUES('+','.join('?' for _ in columns)+')',[json.dumps(row[name]) if name=='details' and row.get(name) is not None else row.get(name) for name in columns])
print(json.dumps([dict(row) for row in c.execute(p['sql'],p['params'])]))
`;
let tables;
const db=require.resolve('../src/db/index.ts');
require.cache[db]={id:db,filename:db,loaded:true,exports:{query:async(sql,params=[])=>{
 assert.equal((sql.match(/\?/g)||[]).length,params.length);
 if(sql.includes('FROM event_lots'))return{rows:[]};
 assert.match(sql,/a\.organization_id = \?/);assert.match(sql,/e\.organization_id = \?/);
 assert.equal(params[0],'org-a');assert.equal(params[1],'org-a');assert.equal(params.at(-1),'camp-a');
 return{rows:JSON.parse(execFileSync('python3',['-c',sqlite],{input:JSON.stringify({sql,params,tables}),encoding:'utf8',timeout:10000}))};
}}};
const {historicalEventMetrics}=require('../src/services/intelligenceCapacityMetrics.ts');
const scope={organizationId:'org-a',campusIds:['camp-a'],cellIds:null};
const period={start:'2026-12-01',end:'2027-01-01',previousStart:'2026-11-01',previousEnd:'2026-12-01'};
const credential=(id,status,event_id='event-a',organization_id='org-a')=>({id,status,event_id,organization_id,scanned_at:status==='USED'?'2026-12-30 10:00:00':null});
const rotation=(overrides={})=>({organization_id:'org-a',action:'EVENT_TICKET_TRANSFER_ACCEPTED',resource:'event_orders',status:'SUCCESS',resource_id:'order-a',details:{event_id:'event-a',replaced_ticket_id:'old',new_ticket_id:'new'},...overrides});
function fixture(audits=[rotation()]){
 tables={events:[{id:'event-a',organization_id:'org-a',campus_id:'camp-a',start_date:'2026-12-30 10:00:00',status:'PUBLISHED'}],event_tickets:[credential('old','CANCELED'),credential('new','PAID')],event_orders:[{id:'order-a',organization_id:'org-a',event_id:'event-a'}],security_audit_logs:audits};
}
async function counts(){const rows=await historicalEventMetrics(scope,['camp-a'],period);assert.equal(rows.length,1);return{all:rows[0].all_tickets,paid:rows[0].tickets,checked:rows[0].checked_tickets,cancelled:rows[0].cancelled_tickets};}

test('transfer counts one registration; later genuine cancellation still counts exactly once',async()=>{
 fixture();assert.deepEqual(await counts(),{all:1,paid:1,checked:0,cancelled:0});
 tables.event_tickets.find(t=>t.id==='new').status='CANCELED';
 assert.deepEqual(await counts(),{all:1,paid:0,checked:0,cancelled:1});
});
test('duplicate audits and repeated credential rotations never multiply people or erase check-in',async()=>{
 fixture([rotation(),rotation(),rotation({details:{event_id:'event-a',replaced_ticket_id:'new',new_ticket_id:'third'}})]);
 tables.event_tickets.find(t=>t.id==='new').status='CANCELED';tables.event_tickets.push(credential('third','USED'));
 assert.deepEqual(await counts(),{all:1,paid:1,checked:1,cancelled:0});
});
test('legacy audits without linkage and ordinary cancellation audits retain historical semantics',async()=>{
 for(const audits of [[],[rotation({details:{credential_version:2}})],[rotation({action:'EVENT_ITEM_CANCEL_APPROVED'})]]){
  fixture(audits);assert.deepEqual(await counts(),{all:2,paid:1,checked:0,cancelled:1});
 }
});
test('unproven, failed, wrong-tenant, wrong-event and wrong-order audit links cannot hide cancellations',async()=>{
 const invalid=[
  {organization_id:'org-b'},{action:'OTHER_ACTION'},{resource:'other_resource'},{status:'ERROR'},
  {resource_id:'missing-order'},
  {details:{event_id:'other-event',replaced_ticket_id:'old',new_ticket_id:'new'}},
  {details:{event_id:'event-a',replaced_ticket_id:'old',new_ticket_id:'old'}},
  {details:{event_id:'event-a',replaced_ticket_id:'old',new_ticket_id:'missing-ticket'}},
  {details:{event_id:'event-a',replaced_ticket_id:{id:'old'},new_ticket_id:'new'}}
 ];
 for(const override of invalid){fixture([rotation(override)]);assert.deepEqual(await counts(),{all:2,paid:1,checked:0,cancelled:1});}
 for(const alter of [
  ()=>tables.event_tickets.find(t=>t.id==='new').organization_id='org-b',
  ()=>tables.event_tickets.find(t=>t.id==='new').event_id='other-event',
  ()=>tables.event_orders[0].organization_id='org-b',
  ()=>tables.event_orders[0].event_id='other-event'
 ]){
  fixture();alter();const actual=await counts();assert.equal(actual.cancelled,1);assert.equal(actual.all,tables.event_tickets.filter(t=>t.organization_id==='org-a'&&t.event_id==='event-a').length);
 }
});
test('rotation lookup preserves organization and campus restrictions of the metrics',async()=>{
 fixture();tables.events.push({id:'other-event',organization_id:'org-b',campus_id:'camp-a',start_date:'2026-12-30 10:00:00',status:'PUBLISHED'},{id:'other-campus',organization_id:'org-a',campus_id:'camp-b',start_date:'2026-12-30 10:00:00',status:'PUBLISHED'});
 tables.event_tickets.push(credential('private-other','CANCELED','other-event','org-b'),credential('private-campus','CANCELED','other-campus'));
 assert.deepEqual(await counts(),{all:1,paid:1,checked:0,cancelled:0});
});
