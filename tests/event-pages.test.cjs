process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const c = require('../src/config/eventPage.ts');
const mock = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports }; };
let state;
const currentEvent = { id: 'event-a', organization_id: 'org-a', campus_id: 'campus-a', title: 'Encontro', description: 'Um tempo juntos', status: 'PUBLISHED' };
async function execute(sql, params = [], tx = false) {
  assert.equal((sql.match(/\?/g) || []).length, params.length, sql);
  state.calls.push({ sql, params, tx });
  let rows = [];
  if (sql.includes('FROM organizations')) rows = [{ id: 'org-a', name: 'Igreja A', slug: 'igreja-a' }];
  else if (sql.includes('FROM events WHERE')) rows = state.event ? [{ ...currentEvent, ...state.eventPatch }] : [];
  else if (sql.includes('FROM event_page_versions')) rows = state.versions;
  else if (sql.includes('FROM event_pages p INNER JOIN')) rows = state.published ? [{ ...currentEvent, event_id: 'event-a', slug: 'encontro-a', published_json: c.defaultEventPage(currentEvent), published_revision: 2 }] : [];
  else if (sql.includes('EXISTS(SELECT 1 FROM event_orders')) rows = state.ownsOrder ? [{ event_id: 'event-a' }] : [];
  else if (sql.includes('FROM event_pages')) rows = state.pages;
  else if (sql.includes('INSERT INTO security_audit_logs')) { if (state.auditFail) throw Error('AUDIT_UNAVAILABLE'); rows = { affectedRows: 1 }; }
  else if (/^\s*(INSERT|UPDATE)/.test(sql)) { state.writes.push({ sql, params }); rows = { affectedRows: 1 }; }
  else throw Error('Unexpected SQL: ' + sql);
  return tx ? [rows] : { rows };
}
mock('../src/db/index.ts', { query: (s,p) => execute(s,p), apiResponse: (statusCode,body) => ({ statusCode, body: JSON.stringify(body) }), getConnection: async () => ({ beginTransaction: async()=>{}, commit: async()=>state.commits++, rollback: async()=>state.rollbacks++, release: ()=>{}, query: (s,p)=>execute(s,p,true) }) });
mock('../src/services/eventFeatureService.ts', { eventEnvironment: ()=>'development', resolveEventFeatures: async()=>({flags:state.flags}) });
mock('../src/services/eventPageMedia.ts', { validateEventPageMedia: async()=>{} });
mock('../src/services/rateLimiter.ts', { checkRateLimit: async()=>({ allowed: true }) });
mock('../src/services/tokenVerifier.ts', { getVerifiedClaims: async()=> state.claims });
const auth = require('../src/services/authMiddleware.ts');
auth.requireAuth = async()=>({user:state.user});
const s = require('../src/services/eventPageService.ts');
const { eventPagesHandler } = require('../src/functions/eventPages.ts');
const user = { userId:'admin-a',name:'Admin',email:'admin@example.test',role:'ADMIN',organizationId:'org-a',campusIds:['campus-a'],isSuperAdmin:false,operationalPermissions:[] };
beforeEach(()=>{ state={ event:true,eventPatch:{},calls:[],writes:[],pages:[],versions:[],commits:0,rollbacks:0,user:{...user},flags:{'events.module_enabled':true,'events.public_pages':true,'events.page_builder':true,'events.public_checkout':true,'events.commerce_v2':true},claims:null }; });
const audit = () => ({organizationId:'org-a',user:state.user,action:'',resource:''});
test('event page contract rejects HTML, unknown payload fields and unsafe embeds',()=>{
  const p=c.defaultEventPage(); p.blocks[1].content.text='<script>alert(1)</script>'; assert.throws(()=>c.validateEventPage(p),/Página inválida/);
  p.blocks[1].content.text='Texto simples'; p.blocks[2].content.video_url='https://evil.example/embed/123'; assert.throws(()=>c.validateEventPage(p),/provedor/);
  p.blocks[2].content.video_url='https://www.youtube.com/watch?v=dQw4w9WgXcQ'; assert.equal(c.validateEventPage(p).schema_version,1);
  p.blocks[5].content.price=1; assert.throws(()=>c.validateEventPage(p),/conteúdo/);
});
test('event page rejects image from another tenant/event or untrusted host',()=>{
  const base='https://faith-hub-media-bucket-rafaelsena.s3.us-east-2.amazonaws.com/';
  assert.equal(s.ownsEventPageImage(base+'org-a/events/event-a/image.webp','org-a','event-a'),true);
  for(const suffix of ['org-b/events/event-a/image.webp','org-a/events/event-b/image.webp','org-a/events/event-a/file.js','org-a/events/event-a/%2e%2e%2fimage.png']) assert.equal(s.ownsEventPageImage(base+suffix,'org-a','event-a'),false);
  assert.equal(s.ownsEventPageImage('https://evil.example/org-a/events/event-a/image.png','org-a','event-a'),false);
});
test('draft and publication are independent; stale revision cannot write',async()=>{
  state.pages=[{revision:3,draft_json:c.defaultEventPage(),published_json:c.defaultEventPage(),published_revision:2}];
  await assert.rejects(s.changeEventPage('org-a','event-a','draft',{expected_revision:2,document:c.defaultEventPage()},audit()),e=>e.status===409);
  assert.equal(state.writes.length,0); assert.equal(state.commits,0); assert.equal(state.rollbacks,1);
  const result=await s.editorEventPage('org-a','event-a',state.user); assert.equal(result.data.revision,3); assert.equal(result.data.published_revision,2);
});
test('audit failure rolls back draft changes and never reports success',async()=>{
  state.auditFail=true;
  await assert.rejects(s.changeEventPage('org-a','event-a','draft',{expected_revision:0,document:c.defaultEventPage()},audit()),/AUDIT_UNAVAILABLE/);
  assert.equal(state.commits,0); assert.equal(state.rollbacks,1);
});
test('disabled editor preserves read access while denying edits',async()=>{
  state.flags['events.page_builder']=false;
  assert.equal((await s.editorEventPage('org-a','event-a',state.user)).data.revision,0);
  await assert.rejects(s.changeEventPage('org-a','event-a','draft',{expected_revision:0,document:c.defaultEventPage()},audit()),e=>e.status===403);
});
test('another campus cannot read or mutate page even without a campus request header',async()=>{
  state.user.campusIds=['campus-b'];
  await assert.rejects(s.editorEventPage('org-a','event-a',state.user),e=>e.status===403);
  assert.equal(state.writes.length,0);
});
test('public page requires publication and flags and contains only explicit public fields',async()=>{
  await assert.rejects(s.publishedEventPage('igreja-a','encontro-a'),e=>e.status===404);
  state.published=true;
  const p=await s.publishedEventPage('igreja-a','encontro-a');
  assert.equal(p.data.organization_id,'org-a'); assert.equal(p.data.features.checkout,true);
  assert.equal(JSON.stringify(p).includes('buyer'),false); assert.equal(JSON.stringify(p).includes('qrcode'),false);
  state.flags['events.public_pages']=false;
  await assert.rejects(s.publishedEventPage('igreja-a','encontro-a'),e=>e.status===404);
});
test('unpublished purchase context is authenticated and scoped to actual owner',async()=>{
  const request={httpMethod:'GET',path:'/public/events/igreja-a/encontro-a/purchase-context',headers:{}};
  assert.equal((await eventPagesHandler(request)).statusCode,401);
  state.claims={sub:'buyer-a',email_verified:true};
  assert.equal((await eventPagesHandler(request)).statusCode,404);
  state.ownsOrder=true;
  const result=await eventPagesHandler(request); assert.equal(result.statusCode,200);
  assert.deepEqual(Object.keys(JSON.parse(result.body).data).sort(),['event_id','organization_id','organization_name']);
  const ownership=state.calls.find(c=>c.sql.includes('EXISTS(SELECT 1 FROM event_orders'));
  assert.deepEqual(ownership.params,['org-a','development','encontro-a','org-a','buyer-a','buyer-a','org-a','buyer-a']);
});
test('private page request cannot override authenticated tenant',async()=>{
  const result=await eventPagesHandler({httpMethod:'PUT',path:'/events/event-a/page',headers:{},body:JSON.stringify({organization_id:'org-b',expected_revision:0,document:c.defaultEventPage()})});
  assert.equal(result.statusCode,403); assert.equal(state.writes.length,0);
});
test('schema migration is plan-only when no operation is requested',async()=>{
  const migration=require('../migrate_event_commerce.cjs');
  assert.ok(migration.statements.every(s=>s.startsWith('CREATE TABLE IF NOT EXISTS')));
  assert.equal(migration.columns.event_lots.sales_window_version,'INT NOT NULL DEFAULT 1');
  assert.ok(migration.statements.some(s=>s.includes('uq_event_order_intent')));
});
const coverUrl = index => `https://faith-hub-media-bucket-rafaelsena.s3.us-east-2.amazonaws.com/org-a/events/event-a/cover-${index}.webp`;
test('hero carousel contract is identical across clients and validates all eight owned images',()=>{
  const backend=fs.readFileSync(require.resolve('../src/config/eventPage.ts'),'utf8');
  for(const name of ['../../faith-hub-web/src/config/eventPage.ts','../../faith-hub-site/src/event-commerce/eventPage.ts']) assert.equal(fs.readFileSync(require.resolve(name),'utf8'),backend);
  const doc=c.defaultEventPage();doc.blocks[0].content.images=Array.from({length:8},(_,i)=>({image_url:coverUrl(i),alt:`Imagem ${i+1}`}));
  assert.equal(c.validateEventPage(doc,url=>s.ownsEventPageImage(url,'org-a','event-a')).blocks[0].content.images.length,8);
  doc.blocks[0].content.images.push({image_url:coverUrl(8),alt:'Nona'});assert.throws(()=>c.validateEventPage(doc),/oito/);
  doc.blocks[0].content.images=[{image_url:coverUrl(0),alt:''},{image_url:coverUrl(0),alt:'Duplicada'}];assert.throws(()=>c.validateEventPage(doc),/repetida/);
  doc.blocks[0].content.images=[{image_url:coverUrl(0).replace('org-a','org-b'),alt:'Outra igreja'}];assert.throws(()=>c.validateEventPage(doc,url=>s.ownsEventPageImage(url,'org-a','event-a')),/imagem/);
  doc.blocks[0].content.images=[{image_url:'javascript:alert(1)',alt:'Imagem'}];assert.throws(()=>c.validateEventPage(doc),/imagem/);
  doc.blocks[0].content.images=[];doc.blocks[1].content.images=[{image_url:coverUrl(0),alt:'Sobre'}];assert.throws(()=>c.validateEventPage(doc),/capa/);
});
test('disabled carousel cannot be introduced or changed by API while text edits preserve existing slides',async()=>{
  const doc=c.defaultEventPage();doc.blocks[0].content.images=[{image_url:coverUrl(0),alt:'Capa'}];
  await assert.rejects(s.changeEventPage('org-a','event-a','draft',{expected_revision:0,document:doc},audit()),e=>e.status===403);
  assert.equal(state.writes.length,0);
  state.pages=[{revision:1,draft_json:structuredClone(doc),published_json:structuredClone(doc),published_revision:1}];
  doc.blocks[1].content.text='Texto atualizado';
  await s.changeEventPage('org-a','event-a','draft',{expected_revision:1,document:doc},audit());
  assert.equal(state.commits,1);
  doc.blocks[0].content.images[0].alt='Novo texto da imagem';
  await assert.rejects(s.changeEventPage('org-a','event-a','draft',{expected_revision:1,document:doc},audit()),e=>e.status===403);
});
test('enabled carousel saves ordered slides using the existing versioned draft flow',async()=>{
  state.flags['events.hero_carousel']=true;
  const doc=c.defaultEventPage();doc.blocks[0].content.images=[{image_url:coverUrl(1),alt:'Segunda'}, {image_url:coverUrl(0),alt:'Primeira'}];
  await s.changeEventPage('org-a','event-a','draft',{expected_revision:0,document:doc},audit());
  const write=state.writes.find(w=>w.sql.includes('INSERT INTO event_pages'));
  assert.deepEqual(JSON.parse(write.params[6]).blocks[0].content.images,doc.blocks[0].content.images);
});
