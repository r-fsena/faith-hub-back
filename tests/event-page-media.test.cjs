process.env.AWS_EC2_METADATA_DISABLED='true';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const {defaultEventPage}=require('../src/config/eventPage.ts');
const {validateEventPageMedia}=require('../src/services/eventPageMedia.ts');
test('publication verifies actual object metadata, size and deduplicates images without fetching external URLs',async()=>{
 const doc=defaultEventPage();const image='https://media.example/org-a/events/event-a/photo.webp';doc.blocks[0].content.image_url=image;doc.blocks[1].content.image_url=image;
 const keys=[];await validateEventPageMedia(doc,async key=>{keys.push(key);return {ContentType:'image/webp',ContentLength:1500};});
 assert.deepEqual(keys,['org-a/events/event-a/photo.webp']);
 await assert.rejects(validateEventPageMedia(doc,async()=>({ContentType:'text/html',ContentLength:1500})),/imagem/);
 await assert.rejects(validateEventPageMedia(doc,async()=>({ContentType:'image/webp',ContentLength:11*1024*1024})),/imagem/);
 await assert.rejects(validateEventPageMedia(doc,async()=>{throw Error('NOT_FOUND');}),/NOT_FOUND/);
});
test('runtime environment ignores client request values and treats legacy stages as production',()=>{
 const {eventEnvironment}=require('../src/services/eventFeatureService.ts');
 const previous={...process.env};
 try {delete process.env.EVENT_COMMERCE_ENVIRONMENT;delete process.env.FEATURE_FLAG_ENVIRONMENT;delete process.env.IS_OFFLINE;process.env.APP_STAGE='dev';assert.equal(eventEnvironment({headers:{'x-environment':'development'}}),'production');process.env.EVENT_COMMERCE_ENVIRONMENT='staging';assert.equal(eventEnvironment(),'staging');process.env.EVENT_COMMERCE_ENVIRONMENT='all';assert.equal(eventEnvironment(),'production');}
 finally {for(const key of ['EVENT_COMMERCE_ENVIRONMENT','FEATURE_FLAG_ENVIRONMENT','IS_OFFLINE','APP_STAGE']) if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
});
test('publication checks every carousel object and deduplicates the same asset used by another block',async()=>{
 const doc=defaultEventPage();const url=i=>`https://media.example/org-a/events/event-a/${i}.webp`;
 doc.blocks[0].content.images=[{image_url:url(1),alt:'Um'},{image_url:url(2),alt:'Dois'}];doc.blocks[1].content.image_url=url(2);
 const keys=[];await validateEventPageMedia(doc,async key=>{keys.push(key);return{ContentType:'image/webp',ContentLength:2000};});
 assert.deepEqual(keys.sort(),['org-a/events/event-a/1.webp','org-a/events/event-a/2.webp']);
 await assert.rejects(validateEventPageMedia(doc,async key=>({ContentType:'image/webp',ContentLength:key.endsWith('2.webp')?11000000:2000})),/10 MB/);
});
