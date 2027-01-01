/** Synthetic trusted transaction -> actual historical capture -> read-only projection. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {seedFixture,executeFixtureTransaction,inspectFixture}=require('../primary-generation-trusted-attendance/transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const uid='fixture-transaction-a',database='projects/demo-sa-primary-generation/databases/(default)',
 accountRoot=database+'/documents/users/'+uid,relative='users/'+uid,control=relative+'/primaryControlV1/control',
 generation='g-projection',operation='op-projection',root=relative+'/primaryGenerationsV1/'+generation,absolute=database+'/documents/'+root,
 project='project-a',person='employee-a',position='position-a',date='2026-12-21',intentId='intent-projection',key=person+'-'+date,
 receipt=relative+'/primaryIntentReceiptsV1/'+intentId;
const mod=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const allowedSingletons=[database+'/documents/'+control,absolute,absolute+'/data/current',absolute+'/data/settings',absolute+'/projectRegistryV1/default',database+'/documents/'+receipt];
const collections=new Set(['employees','positions','leaders','attendance','projectsV1','projectAliasesV1']);
let receiptReads=0;
async function request({path,body}){
 if(path===database+'/documents:batchGet'){
   assert(Array.isArray(body.documents)&&body.documents.length===1&&body.documents.every(n=>allowedSingletons.includes(n)));
   if(body.documents[0]===database+'/documents/'+receipt){assert(typeof body.readTime==='string');receiptReads++;}
 }else{
   assert.equal(path,absolute+':runQuery');assert(collections.has(body.structuredQuery?.from?.[0]?.collectionId));assert(typeof body.readTime==='string');
 }
 const response=await fetch('http://'+host+'/v1/'+path,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
   redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify(body)});
 assert.equal(response.status,200);return {status:200,server:true,body:await response.json()};
}
async function clock(){const r=await request({path:database+'/documents:batchGet',body:{documents:[database+'/documents/'+control]}});return r.body[0].readTime;}
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(mod('PrimaryCanonicalAttendanceIntent'));
 const {captureVersionedPrimarySourceAtSnapshot}=await import(mod('PrimaryVersionedSourceCapture'));
 const {projectVersionedPrimarySource}=await import(mod('PrimarySourceProjection'));
 const old={employeeId:person,date,projectId:project,present:true,hoursWorked:8,overtimeHours:0,updatedAt:20,deletedAt:null,
  selectedPosition:position,multiPosition:false,positionHours:[],notes:'old',noteUpdatedAt:20};
 await seedFixture(uid,[
  [control,{active:generation,activeKind:'replace',target:'',operation,revision:1,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:2,result:'committed'}],
  [root,{generation,revision:1,operation}],[root+'/projectRegistryV1/default',{canonicalProjectId:project}],
  [root+'/projectsV1/'+project,{id:project,name:'Obra ficticia',status:'active'}],
  [root+'/employees/'+person,{id:person,number:'005',name:'Persona ficticia',projectId:project,positions:[position]}],
  [root+'/positions/'+position,{id:position,name:'Ayudante',projectId:project,hourlyRate:12.5}],
  [root+'/attendance/'+date,{date,records:{[key]:old}}],[root+'/data/current',{schemaVersion:4}],
  [root+'/data/settings',{settings:{schemaVersion:4}}]
 ]);
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:123,originalKind:'daily',primaryIntent:{
   protocol:1,state:'bound',intentId,ownerUid:uid,ownerRevision:'original',datasetRevision:'dataset',generation,activeKind:'replace',
   receiptDigest:'b'.repeat(64),controlHash:'a'.repeat(64),controlRevision:1,controlCount:2},
   originalEntry:{kind:'daily',status:'pending',ts:123,dateKey:date,scope:{enabled:true,projectId:project,defaultProjectId:project},
   records:{[key]:{...old,hoursWorked:9,overtimeHours:1,updatedAt:30,notes:'new',noteUpdatedAt:30}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:uid});assert(prepared.ok);
 const committed=await executeFixtureTransaction(prepared,uid);assert.equal(committed.status,'committed',JSON.stringify(committed));
 const capture=(readTime)=>captureVersionedPrimarySourceAtSnapshot({accountRoot,readTime,request,isCurrent:()=>true,pageSize:1});
 const source=await capture(await clock()),before=receiptReads;
 const projectSource=src=>projectVersionedPrimarySource({source:src,request,isCurrent:()=>true});
 const out=await projectSource(source);
 assert.equal(receiptReads,before+1);assert.equal(out.source.receipts[0].payloadDigest,prepared.digest);
 const savedDay=await inspectFixture(uid,root+'/attendance/'+date),savedReceipt=await inspectFixture(uid,receipt);
 const norm=x=>{const match=/^(.*?)(?:\.(\d+))?Z$/.exec(x);assert(match);return match[1]+'.'+(match[2]||'').padEnd(9,'0')+'Z';};
 assert.equal(norm(savedDay.updateTime),norm(savedReceipt.updateTime),'actual atomic document revisions differ');
 assert.equal(out.source.receipts[0].dayUpdateTime,norm(savedDay.updateTime));
 assert.equal(out.records.attendance[0].hoursWorked,9);assert.equal(out.records.attendance[0].overtimeHours,1);
 assert.equal(out.records.positions[0].hourlyRate,12.5);assert.equal(out.source.encoded,source.encoded);
 assert.equal(out.adoptionAuthorized,false);assert.equal(out.writeAuthorized,false);
 console.log('PASS actual atomic attendance day+receipt, equal document versions, followed by same-time raw capture and proposed logical projection; no adoption.');
 // A subsequent synthetic metadata edit is not a valid immutable receipt.
 const proof=await inspectFixture(uid,receipt);
 await seedFixture(uid,[[receipt,{...proof.data,payloadDigest:'c'.repeat(64)}]]);
 const original=await projectSource(source);assert.equal(original.records.attendance[0].hoursWorked,9);
 assert.equal(original.source.receipts[0].payloadDigest,prepared.digest);
 console.log('PASS old pinned source reads the original immutable evidence even after later synthetic metadata change.');
 const fresh=await capture(await clock());
 await assert.rejects(projectSource(fresh),/receipt/i);
 console.log('PASS fresh projection refuses modified receipt and returns no logical result.');
})().catch(error=>{console.error(error.stack);process.exitCode=1});
