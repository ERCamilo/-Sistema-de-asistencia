/** Native Fetch/stream + actual emulator, strictly local synthetic account. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {seedFixture,executeFixtureTransaction}=require('../primary-generation-trusted-attendance/transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const projectId='demo-sa-primary-generation',uid='fixture-transaction-a',
 relative='users/'+uid,control=relative+'/primaryControlV1/control',g='g-transport',root=relative+'/primaryGenerationsV1/'+g,
 database='projects/'+projectId+'/databases/(default)',absolute=database+'/documents/'+root,
 project='project-a',employee='employee-a',position='position-a',date='2026-12-21',key=employee+'-'+date;
const origin='https://firestore.googleapis.com/v1/',mod=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const controlData=(generation,revision,operation)=>({active:generation,activeKind:'replace',target:'',operation,revision,kind:'replace',phase:'idle',
 hash:'a'.repeat(64),count:3,result:'committed'});
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(mod('PrimaryCanonicalAttendanceIntent'));
 const {readAndProjectVersionedPrimarySourceFromServer}=await import(mod('PrimaryVersionedSourceServerRead'));
 const old={employeeId:employee,date,projectId:project,present:true,hoursWorked:8,overtimeHours:0,updatedAt:20,deletedAt:null,
 selectedPosition:position,multiPosition:false,positionHours:[],notes:'old',noteUpdatedAt:20};
 await seedFixture(uid,[[control,controlData(g,1,'op-transport')],[root,{generation:g,revision:1,operation:'op-transport'}],
  [root+'/projectRegistryV1/default',{canonicalProjectId:project}],[root+'/projectsV1/'+project,{id:project,name:'Obra ficticia',status:'active'}],
  [root+'/employees/'+employee,{id:employee,number:'005',name:'Líder de prueba',projectId:project,positions:[position]}],
  [root+'/positions/'+position,{id:position,name:'Ayudante',projectId:project,hourlyRate:12.5}],
  [root+'/attendance/'+date,{date,records:{[key]:old}}],[root+'/data/current',{schemaVersion:4}],[root+'/data/settings',{settings:{schemaVersion:4}}]]);
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:123,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId:'intent-transport',ownerUid:uid,ownerRevision:'original',datasetRevision:'dataset',generation:g,activeKind:'replace',
    receiptDigest:'b'.repeat(64),controlHash:'a'.repeat(64),controlRevision:1,controlCount:3},
  originalEntry:{kind:'daily',status:'pending',ts:123,dateKey:date,scope:{enabled:true,projectId:project,defaultProjectId:project},
    records:{[key]:{...old,hoursWorked:10,overtimeHours:2,updatedAt:30,notes:'approved',noteUpdatedAt:30}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:uid});assert(prepared.ok);
 const saved=await executeFixtureTransaction(prepared,uid);assert.equal(saved.status,'committed',JSON.stringify(saved));
 const user={uid,getIdToken:async()=> 'synthetic-capture-only'},calls=[];
 let active=user,rotated=false;
 async function localFetcher(url,options){
  assert(url.startsWith(origin));assert.equal(options.headers.Authorization,'Bearer synthetic-capture-only');
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  const relativeUrl=url.slice(origin.length),body=JSON.parse(options.body);
  assert(relativeUrl===database+'/documents:batchGet'||relativeUrl===absolute+':runQuery');
  calls.push({relativeUrl,body});
  if(relativeUrl===absolute+':runQuery'&&!rotated){
   rotated=true;await seedFixture(uid,[[root+'/employees/'+employee,{id:employee,number:'005',name:'Later',projectId:project,positions:[position]}],
     [control,controlData('g-next',2,'op-next')]]);
  }
  // Only the fixture replaces the synthetic token and maps the fixed
  // production-shaped request to loopback. No real service is contacted.
  return fetch('http://'+host+'/v1/'+relativeUrl,{...options,headers:{...options.headers,Authorization:'Bearer owner'}});
 }
 const run=(extra={})=>readAndProjectVersionedPrimarySourceFromServer({projectId,uid,getUser:()=>active,isCurrent:()=>true,fetcher:localFetcher,pageSize:1,...extra});
 const result=await run();
 assert(rotated);assert.equal(result.source.generation,g);assert.equal(result.records.employees[0].name,'Líder de prueba');
 assert.equal(result.records.attendance[0].hoursWorked,10);assert.equal(result.source.receipts[0].payloadDigest,prepared.digest);
 assert.equal(result.transportEvidence.requests,calls.length);assert(result.transportEvidence.wireBytes>0);assert.equal(result.adoptionAuthorized,false);
 assert(!('readTime' in calls[0].body));assert(calls.slice(1).every(c=>c.body.readTime===result.transportEvidence.readTime));
 console.log('PASS native fetch/stream reads authenticated-shaped requests only on loopback; pinned generation, receipt, typed records and original user remain coherent after rotation.');
 const before=calls.length;
 await assert.rejects(run({maxWireBytes:100}),/wire-budget/);assert.equal(calls.length,before+1);
 console.log('PASS actual response stream exceeds byte budget and no next request occurs.');
 const ctxBefore=calls.length;
 await assert.rejects(run({fetcher:async(...args)=>{const response=await localFetcher(...args);active={...user};return response;}}),/context-changed/);
 assert.equal(calls.length,ctxBefore+1);
 console.log('PASS actual response after same-UID user-object replacement is held; no further reads or projection.');
})().catch(error=>{console.error(error.stack);process.exitCode=1});
