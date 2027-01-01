/** Real loopback-only capture. Synthetic administrative seeding is separate from the read-only adapter. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {seedFixture}=require('../primary-generation-trusted-attendance/transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const database='projects/demo-sa-primary-generation/databases/(default)',uid='fixture-catalog-a',
 accountRoot=database+'/documents/users/'+uid,relative='users/'+uid,control=relative+'/primaryControlV1/control';
const root=g=>relative+'/primaryGenerationsV1/'+g,absolute=g=>database+'/documents/'+root(g);
const mod=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const collections=new Set(['employees','positions','leaders','attendance','projectsV1','projectAliasesV1']);
const singletonPaths=new Set(['data/current','data/settings','projectRegistryV1/default']);
const generations=['g-first','g-next','g-paused','g-mismatch'];
const controlData=(g,revision,operation)=>({active:g,activeKind:'replace',target:'',operation,revision,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:2,result:'committed'});
let requests=0,queries=0;
function permittedName(name){
 return name===accountRoot+'/primaryControlV1/control'||generations.some(g=>name===absolute(g)||
   [...singletonPaths].some(p=>name===absolute(g)+'/'+p));
}
async function request({path,body}){
 if(path===database+'/documents:batchGet'){
   assert(Array.isArray(body.documents)&&body.documents.length===1&&body.documents.every(permittedName));
 }else{
   assert(generations.some(g=>path===absolute(g)+':runQuery'));
   assert(collections.has(body.structuredQuery?.from?.[0]?.collectionId));
   assert(typeof body.readTime==='string');queries++;
 }
 requests++;
 const response=await fetch('http://'+host+'/v1/'+path,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
   redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify(body)});
 assert.equal(response.status,200);
 return {status:response.status,server:true,body:await response.json()};
}
async function clock(){
 const response=await request({path:database+'/documents:batchGet',body:{documents:[accountRoot+'/primaryControlV1/control']}});
 assert.equal(response.body.length,1);assert.equal(response.body[0].found.name,accountRoot+'/primaryControlV1/control');
 return response.body[0].readTime;
}
async function seedGeneration(g,rev,op,employees){
 const r=root(g);
 return seedFixture(uid,[[control,controlData(g,rev,op)],[r,{generation:g,revision:rev,operation:op}],
   ...employees.map(name=>[r+'/employees/'+name,{id:name,projectId:'project-a',name}]),
   [r+'/positions/p1',{id:'p1',projectId:'project-a',hourlyRate:12.5}],
   [r+'/leaders/l1',{id:'l1',projectId:'project-a',name:'leader'}],
   [r+'/attendance/2026-12-21',{date:'2026-12-21',records:{'e1-2026-12-21':{employeeId:'e1',projectId:'project-a',hoursWorked:8}}}],
   [r+'/projectsV1/project-a',{id:'project-a',status:'active'}],
   [r+'/projectAliasesV1/old-project',{legacyId:'old-project',canonicalId:'project-a'}],
   [r+'/projectRegistryV1/default',{canonicalProjectId:'project-a'}],
   [r+'/data/current',{schemaVersion:4}],[r+'/data/settings',{settings:{schemaVersion:4}}]]);
}
(async()=>{
 const {captureVersionedPrimarySourceAtSnapshot}=await import(mod('PrimaryVersionedSourceCapture'));
 const {decodePrimarySourceDocuments}=await import(mod('PrimarySourceDocumentCodec'));
 const capture=(readTime,adapter=request)=>captureVersionedPrimarySourceAtSnapshot({accountRoot,readTime,request:adapter,isCurrent:()=>true,pageSize:1});
 await seedGeneration('g-first',1,'op-first',['e1','e2','e3']);
 await seedFixture(uid,[[relative+'/employees/legacy-decoy',{id:'legacy-decoy'}],[root('g-other')+'/employees/foreign-decoy',{id:'foreign-decoy'}]]);
 const at=await clock();let changed=false;
 const source=await capture(at,async q=>{
   if(q.path.endsWith(':runQuery')&&!changed){
     changed=true;await seedFixture(uid,[[root('g-first')+'/employees/e1',{id:'e1',name:'changed-after-clock',projectId:'project-a'}],
       [root('g-first')+'/employees/e4',{id:'e4',projectId:'project-a'}],[control,controlData('g-next',2,'op-next')]]);
   }
   return request(q);
 });
 assert(changed);assert.equal(source.generation,'g-first');assert.equal(source.count,11);assert.equal(source.generationControl.data.count,2);
 const docs=decodePrimarySourceDocuments(source.encoded,{root:source.root,generation:source.generation});
 assert.equal(docs.find(d=>d.name===absolute('g-first')+'/employees/e1').fields.name.stringValue,'e1');
 assert(!docs.some(d=>d.name.includes('e4')||d.name.includes('decoy')));
 assert(docs.every(d=>d.name.startsWith(absolute('g-first')+'/')));
 assert.equal(source.adoptionAuthorized,false);assert.equal(source.writeAuthorized,false);
 assert.throws(()=>decodePrimarySourceDocuments(source.encoded,{root:source.root}));
 console.log('PASS actual pinned control/reservation plus all paged typed records survive later edit and pointer rotation; legacy/other source excluded.');
 // The new control points at a not-yet-present reservation. No fallback.
 const before=queries;await assert.rejects(capture(await clock()),/reservation/i);assert.equal(queries,before);
 console.log('PASS new pointer without matching reservation is not a source; no collection read or legacy fallback.');
 await seedGeneration('g-next',2,'op-next',['next-e1']);
 const next=await capture(await clock());
 const nextDocs=decodePrimarySourceDocuments(next.encoded,{root:next.root,generation:next.generation});
 assert.equal(next.generation,'g-next');assert.equal(next.count,9);assert(nextDocs.every(d=>d.name.startsWith(absolute('g-next')+'/')));
 assert(nextDocs.some(d=>d.name.endsWith('/next-e1')));
 assert(!nextDocs.some(d=>d.name.endsWith('/e1')||d.name.includes('decoy')));
 console.log('PASS fresh snapshot resolves only the new committed generation, not the previous or legacy source.');
 await seedFixture(uid,[[control,{...controlData('g-paused',3,'op-paused'),phase:'staging'}]]);
 const beforePaused=queries;await assert.rejects(capture(await clock()),/control/i);assert.equal(queries,beforePaused);
 await seedFixture(uid,[[control,controlData('g-mismatch',4,'op-mismatch')],[root('g-mismatch'),{generation:'g-mismatch',revision:5,operation:'op-mismatch'}]]);
 const beforeMismatch=queries;await assert.rejects(capture(await clock()),/reservation/i);assert.equal(queries,beforeMismatch);
 console.log('PASS uncommitted control and contradictory original reservation hold before query.');
 await seedFixture(uid,[[control,controlData('g-next',2,'op-next')]]);
 const mismatchTime=await clock();let queried=false;
 await seedFixture(uid,[[root('g-next')+'/employees/next-later',{id:'next-later',projectId:'project-a'}]]);
 const differentTime=await clock();assert.notEqual(differentTime,mismatchTime);
 await assert.rejects(capture(mismatchTime,async q=>{
   if(q.path.endsWith(':runQuery')){queried=true;return request({...q,body:{...q.body,readTime:differentTime}});}
   return request(q);
 }),/read-time/i);
 assert(queried);
 console.log('PASS a real later server readTime is rejected instead of returning a partial historical source.');
})().catch(error=>{console.error(error.stack);process.exitCode=1});
