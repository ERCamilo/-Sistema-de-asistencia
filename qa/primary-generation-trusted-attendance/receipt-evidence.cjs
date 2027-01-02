/** Fictional loopback Firestore only; no real account data or local deletion. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {executeFixtureTransaction,seedFixture,inspectFixture}=require('./transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const base='projects/demo-sa-primary-generation/databases/(default)/documents';
const owner='fixture-transaction-a',root='users/'+owner,expectedRoot=base+'/'+root;
const control=root+'/primaryControlV1/control',generation='g-receipt',operation='op-receipt',gRoot=root+'/primaryGenerationsV1/'+generation;
const project='receipt-worksite',employee='receipt-employee',date='2027-01-01',key=employee+'-'+date,intentId='intent-receipt-proof';
const receipt=root+'/primaryIntentReceiptsV1/'+intentId,day=gRoot+'/attendance/'+date;
const hash='a'.repeat(64),controlData=(g,rev,op)=>({active:g,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:op,revision:rev,hash,count:2});
const modulePath=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
async function batch(names,readTime){
 const body={documents:names.map(n=>base+'/'+n),...(readTime?{readTime}:{})};
 const r=await fetch('http://'+host+'/v1/'+base+':batchGet',{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 assert.equal(r.status,200);return r.json();
}
async function observation(){
 const [anchor]=await batch([control]);assert(anchor.readTime);
 return batch([receipt,control,gRoot],anchor.readTime);
}
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(modulePath('PrimaryCanonicalAttendanceIntent'));
 const {inspectPrimaryAttendanceReceiptEvidenceForLab:verify}=await import(modulePath('PrimaryAttendanceReceiptEvidence'));
 await seedFixture(owner,[[control,controlData(generation,1,operation)],[gRoot,{generation,revision:1,operation}],
  [gRoot+'/projectRegistryV1/default',{canonicalProjectId:project}],[gRoot+'/projectsV1/'+project,{id:project,status:'active'}],
  [gRoot+'/employees/'+employee,{id:employee,projectId:project,positions:[]}]]);
 const [anchor]=await batch([control]);const originalReadTime=anchor.readTime;
 const [originalReservation]=await batch([gRoot],originalReadTime);
 const expectedReservationVersion=originalReservation.found.createTime;
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId,ownerUid:owner,ownerRevision:'fixture-owner-rev',datasetRevision:'fixture-data-rev',
   generation,activeKind:'replace',receiptDigest:'b'.repeat(64),controlHash:hash,controlRevision:1,controlCount:2},
  originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:project,defaultProjectId:project},status:'pending',ts:100,
   records:{[key]:{employeeId:employee,date,projectId:project,present:true,hoursWorked:8,overtimeHours:0,updatedAt:100,deletedAt:null}}}};
 const check=async()=>verify({row,expectedRoot,expectedOwnerUid:owner,expectedOperation:operation,expectedReservationVersion,originalReadTime,observations:await observation()});
 assert.equal((await check()).matches,false);
 const input=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});assert.equal(input.ok,true);
 const uncertain=await executeFixtureTransaction(input,owner,{afterCommit:()=>{throw Error('fixture lost response');}});
 assert.equal(uncertain.status,'commit-unverified',JSON.stringify(uncertain));
 const first=await check();assert.equal(first.matches,true,JSON.stringify(first));assert.equal(first.retirementAuthorized,false);
 const before=await inspectFixture(owner,day),receiptBefore=await inspectFixture(owner,receipt);
 assert.equal(before.data.records[key].hoursWorked,8);
 assert.equal((await executeFixtureTransaction(input,owner)).status,'already-recorded');
 assert.deepEqual(await inspectFixture(owner,day),before);
 assert.deepEqual(await inspectFixture(owner,receipt),receiptBefore);
 console.log('PASS actual lost response: fresh immutable receipt evidence matches exact original; retry makes no duplicate write; no retirement authority.');
 await seedFixture(owner,[[control,controlData('g-rotated',2,'op-rotated')],[root+'/primaryGenerationsV1/g-rotated',{generation:'g-rotated',revision:2,operation:'op-rotated'}]]);
 assert.equal((await check()).matches,false);assert.deepEqual(await inspectFixture(owner,day),before);
 assert.deepEqual(await inspectFixture(owner,receipt),receiptBefore);
 console.log('PASS later rotation holds earlier receipt instead of certifying retirement; original evidence and day unchanged.');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
