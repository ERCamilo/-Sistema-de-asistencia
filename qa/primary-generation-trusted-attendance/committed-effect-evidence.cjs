/** Strictly fictional loopback Firestore; read-only effect observation after synthetic commits. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {executeFixtureTransaction,seedFixture,inspectFixture}=require('./transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const base='projects/demo-sa-primary-generation/databases/(default)/documents';
const owner='fixture-transaction-a',root='users/'+owner,expectedRoot=base+'/'+root,generation='g-effect',operation='op-effect',gRoot=root+'/primaryGenerationsV1/'+generation;
const control=root+'/primaryControlV1/control',project='effect-worksite',employee='effect-employee',date='2027-01-01',key=employee+'-'+date;
const day=gRoot+'/attendance/'+date,otherKey='other-'+date,hash='a'.repeat(64);
const receipt=id=>root+'/primaryIntentReceiptsV1/'+id;
const remote={employeeId:employee,date,projectId:project,present:true,hoursWorked:9,overtimeHours:0,updatedAt:20,deletedAt:null,notes:'old remote note',noteUpdatedAt:10};
const other={employeeId:'other',date,projectId:'other-worksite',present:true,hoursWorked:6,overtimeHours:0,updatedAt:11,deletedAt:null};
const modulePath=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const localModule=name=>pathToFileURL(path.resolve(__dirname,'../primary-generation-migration',name+'.js')).href;
async function batch(names,readTime){
 const r=await fetch('http://'+host+'/v1/'+base+':batchGet',{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
  body:JSON.stringify({documents:names.map(n=>base+'/'+n),...(readTime?{readTime}:{})}),signal:AbortSignal.timeout(10000)});
 assert.equal(r.status,200);return r.json();
}
function row(intentId,{hours,updatedAt,noteUpdatedAt,notes}){
 return {key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId,ownerUid:owner,ownerRevision:'fixture-owner',datasetRevision:'fixture-data',
   generation,activeKind:'replace',receiptDigest:'b'.repeat(64),controlHash:hash,controlRevision:1,controlCount:2},
  originalEntry:{kind:'daily',status:'pending',ts:100,dateKey:date,scope:{enabled:true,projectId:project,defaultProjectId:project},
   records:{[key]:{...remote,hoursWorked:hours,updatedAt,noteUpdatedAt,notes}}}};
}
(async()=>{
 const {preparePrimaryAttendanceIntent:prepare}=await import(modulePath('PrimaryCanonicalAttendanceIntent'));
 const {inspectCommittedEffectForFixture:verify,fingerprintPlannedEffectForFixture:fingerprintPlan}=await import(localModule('committed-effect-fixture'));
 await seedFixture(owner,[[control,{active:generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation,revision:1,hash,count:2}],
  [gRoot,{generation,revision:1,operation}],[gRoot+'/projectRegistryV1/default',{canonicalProjectId:project}],
  [gRoot+'/projectsV1/'+project,{id:project,status:'active'}],[gRoot+'/employees/'+employee,{id:employee,projectId:project,positions:[]}],
  [day,{date,records:{[key]:remote,[otherKey]:other}}]]);
 const [anchor]=await batch([control]),originalReadTime=anchor.readTime;
 const [reservation]=await batch([gRoot],originalReadTime),expectedReservationVersion=reservation.found.createTime;
 const input1=row('intent-effect-a',{hours:8,updatedAt:10,noteUpdatedAt:30,notes:'new local note'});
 const p1=await prepare({row:input1,expectedOwnerUid:owner});assert.equal(p1.ok,true);
 let planned1;
 assert.equal((await executeFixtureTransaction(p1,owner,{onPrepared:async observation=>{
   planned1=await fingerprintPlan({row:input1,expectedRoot,expectedOwnerUid:owner,expectedOperation:operation,planCanonical:observation.planCanonical});
   assert.equal(planned1.matches,true,JSON.stringify(planned1));assert.equal(planned1.retirementAuthorized,false);
 }})).status,'committed');
 const inspect=async input=>{
  const [anchor]=await batch([control]),observations=await batch([receipt(input.primaryIntent.intentId),control,gRoot,day],anchor.readTime);
  const dayObservation=observations.find(r=>r.found?.name===base+'/'+day);
  return verify({row:input,expectedRoot,expectedOwnerUid:owner,expectedOperation:operation,expectedReservationVersion,originalReadTime,
    observations:observations.filter(r=>r!==dayObservation),dayObservation});
 };
 const first=await inspect(input1);assert.equal(first.matches,true,JSON.stringify(first));assert.notEqual(first.effectDigest,p1.digest);assert.equal(first.effectDigest,planned1.effectDigest);
 const saved=await inspectFixture(owner,day);assert.equal(saved.data.records[key].hoursWorked,9);assert.equal(saved.data.records[key].notes,'new local note');assert.deepEqual(saved.data.records[otherKey],other);
 assert.equal((await inspect(input1)).effectDigest,first.effectDigest);
 console.log('PASS actual authoritative fixture merge kept newer remote hours and newer original note; diagnostic effect is not submitted payload, excludes unrelated worker; fingerprint of actual prepared result before commit equals physical readback.');
 const input2=row('intent-effect-b',{hours:11,updatedAt:40,noteUpdatedAt:40,notes:'later note'});
 const p2=await prepare({row:input2,expectedOwnerUid:owner});let planned2;
 assert.equal((await executeFixtureTransaction(p2,owner,{onPrepared:async observation=>{planned2=await fingerprintPlan({row:input2,expectedRoot,expectedOwnerUid:owner,expectedOperation:operation,planCanonical:observation.planCanonical});assert.equal(planned2.matches,true);}})).status,'committed');
 assert.equal((await inspectFixture(owner,receipt('intent-effect-a'))).exists,true);
 const historical=await inspect(input1),latest=await inspect(input2);
 assert.equal(historical.matches,false,JSON.stringify(historical));assert.equal(latest.matches,true,JSON.stringify(latest));assert.notEqual(latest.effectDigest,first.effectDigest);assert.equal(latest.effectDigest,planned2.effectDigest);
 assert.equal((await inspectFixture(owner,day)).data.records[key].hoursWorked,11);
 console.log('PASS immutable old receipt remains after real later update but latest day cannot reconstruct old effect; newer effect candidate matches; no retirement.');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
