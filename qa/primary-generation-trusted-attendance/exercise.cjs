const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {executeFixtureTransaction,seedFixture,seedFixtureLegacyDaily,inspectFixture,requestCount}=require('./transaction-fixture.cjs');
const modulePath=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const owner='fixture-transaction-a',other='fixture-transaction-b',race='fixture-transaction-race';
const project='project-fixture-a',employee='employee-fixture-a',position='position-fixture-a',day='2026-12-21',key=employee+'-'+day;
const otherKey='employee-fixture-b-'+day;
const control=uid=>'users/'+uid+'/primaryControlV1/control';
const root=(uid,g)=>'users/'+uid+'/primaryGenerationsV1/'+g;
const receipt=(uid,id)=>'users/'+uid+'/primaryIntentReceiptsV1/'+id;
const remote=()=>({employeeId:employee,date:day,projectId:project,present:true,hoursWorked:9,overtimeHours:0,updatedAt:20,deletedAt:null,
 selectedPosition:position,multiPosition:false,positionHours:[],notes:'remote older note',noteUpdatedAt:10});
const unrelated=()=>({employeeId:'employee-fixture-b',date:day,projectId:'project-fixture-b',present:true,hoursWorked:6,overtimeHours:0,
 updatedAt:11,deletedAt:null,notes:'untouched'});
const controlData=(g,revision,operation)=>({active:g,activeKind:'replace',target:'',operation,revision,kind:'replace',phase:'idle',
 hash:'a'.repeat(64),count:2,result:'committed'});
async function seedGeneration(uid,g,revision,operation){
 const gRoot=root(uid,g);
 return seedFixture(uid,[
   [control(uid),controlData(g,revision,operation)],
   [gRoot,{generation:g,revision,operation}],
   [gRoot+'/projectRegistryV1/default',{canonicalProjectId:project}],
   [gRoot+'/projectsV1/'+project,{id:project,status:'active'}],
   [gRoot+'/employees/'+employee,{id:employee,projectId:project,positions:[position]}],
   [gRoot+'/positions/'+position,{id:position,projectId:project}],
   [gRoot+'/attendance/'+day,{date:day,records:{[key]:remote(),[otherKey]:unrelated()}}]
 ]);
}
function row(uid,g,revision,intentId,{hours=8,notes='new note',updatedAt=10,noteUpdatedAt=25}={}){
 return {key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:123,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId,ownerUid:uid,ownerRevision:'fixture-original-rev',
   datasetRevision:'fixture-original-dataset',generation:g,activeKind:'replace',receiptDigest:'b'.repeat(64),
   controlHash:'a'.repeat(64),controlRevision:revision,controlCount:2},
  originalEntry:{kind:'daily',status:'pending',ts:123,dateKey:day,scope:{enabled:true,projectId:project,defaultProjectId:project},
   records:{[key]:{...remote(),hoursWorked:hours,notes,updatedAt,noteUpdatedAt}}}};
}
function canonicalTime(time){
 const match=typeof time==='string'&&/^(.*?)(?:\.(\d+))?Z$/.exec(time);
 assert(match);return match[1]+'.'+(match[2]||'').padEnd(9,'0')+'Z';
}
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(modulePath('PrimaryCanonicalAttendanceIntent'));
 const prepare=async r=>{
   const p=await preparePrimaryAttendanceIntent({row:r,expectedOwnerUid:r.ownerUid});assert.equal(p.ok,true);return {canonical:p.canonical,digest:p.digest};
 };
 const g='g-first',op='op-first';
 await seedGeneration(owner,g,1,op);
 const input=await prepare(row(owner,g,1,'intent-first'));
 const before=requestCount();
 const wrong=await executeFixtureTransaction(input,other);assert.equal(wrong.ok,false);assert.equal(requestCount(),before);
 const tampered=await executeFixtureTransaction({...input,digest:'f'.repeat(64)},owner);
 assert.equal(tampered.ok,false);assert.equal(requestCount(),before);
 console.log('PASS wrong fixture account and digest refused before any transaction.');
 const committed=await executeFixtureTransaction(input,owner);assert.equal(committed.status,'committed',JSON.stringify(committed));
 const saved=await inspectFixture(owner,root(owner,g)+'/attendance/'+day),proof=await inspectFixture(owner,receipt(owner,'intent-first'));
 assert.equal(saved.data.records[key].hoursWorked,9);assert.equal(saved.data.records[key].notes,'new note');
 assert.deepEqual(saved.data.records[otherKey],unrelated());
 assert.equal(proof.data.payloadDigest,input.digest);assert.equal(proof.data.operation,op);
 assert.equal(canonicalTime(proof.data.committedAt),canonicalTime(committed.receiptTime));
 console.log('PASS actual trusted fixture transaction reads catalogue/day/control and atomically commits merged day plus independently checked receipt.');
 const repeat=await executeFixtureTransaction(input,owner);assert.equal(repeat.status,'already-recorded');
 assert.deepEqual(await inspectFixture(owner,root(owner,g)+'/attendance/'+day),saved);
 const replayChanged=await prepare(row(owner,g,1,'intent-first',{hours:11}));
 const conflict=await executeFixtureTransaction(replayChanged,owner);assert.equal(conflict.ok,false);
 assert.deepEqual(await inspectFixture(owner,root(owner,g)+'/attendance/'+day),saved);
 console.log('PASS exact retry reads existing receipt without another write; different content under same intent is held.');
 const createRow=row(owner,g,1,'intent-new-day',{hours:4});
 const newDay='2026-12-22',createKey=employee+'-'+newDay,oldRecord=createRow.originalEntry.records[key];
 createRow.originalEntry.dateKey=newDay;createRow.originalEntry.records={[createKey]:{...oldRecord,date:newDay}};
 assert.equal((await inspectFixture(owner,root(owner,g)+'/attendance/'+newDay)).exists,false);
 const created=await executeFixtureTransaction(await prepare(createRow),owner);assert.equal(created.status,'committed',JSON.stringify(created));
 assert.equal((await inspectFixture(owner,root(owner,g)+'/attendance/'+newDay)).data.records[createKey].hoursWorked,4);
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-new-day'))).data.date,newDay);
 console.log('PASS absent day is created with an explicit exists:false precondition and paired receipt.');
 const migrationDay='2026-12-23',migrationKey=employee+'-'+migrationDay,migrationPath=root(owner,g)+'/attendance/'+migrationDay;
 const unknownHeader={date:migrationDay,records:{},migrationEvidence:{fixture:'keep intact'}};
 await seedFixture(owner,[[migrationPath,unknownHeader]]);
 const migrationRow=row(owner,g,1,'intent-unknown-header',{hours:4});
 migrationRow.originalEntry.dateKey=migrationDay;migrationRow.originalEntry.records={[migrationKey]:{...migrationRow.originalEntry.records[key],date:migrationDay}};
 const migrationResult=await executeFixtureTransaction(await prepare(migrationRow),owner);
 assert.equal(migrationResult.reason,'attendance-header-review',JSON.stringify(migrationResult));
 assert.deepEqual((await inspectFixture(owner,migrationPath)).data,unknownHeader);
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-unknown-header'))).exists,false);
 console.log('PASS unknown existing day header requires review; no receipt or metadata loss.');
 const legacyDay='2026-12-24',legacyKey=employee+'-'+legacyDay,legacyPath=root(owner,g)+'/attendance/'+legacyDay;
 await seedFixtureLegacyDaily(owner,legacyPath,{date:legacyDay,records:{[legacyKey]:{...remote(),date:legacyDay}},deviceId:'legacy-fixture-tab'});
 const legacyBefore=await inspectFixture(owner,legacyPath);assert(legacyBefore.data.updatedAt);assert.equal(legacyBefore.data.deviceId,'legacy-fixture-tab');
 const legacyRow=row(owner,g,1,'intent-legacy-metadata',{hours:4,updatedAt:30});
 legacyRow.originalEntry.dateKey=legacyDay;legacyRow.originalEntry.records={[legacyKey]:{...legacyRow.originalEntry.records[key],date:legacyDay}};
 const legacyInput=await prepare(legacyRow),legacyResult=await executeFixtureTransaction(legacyInput,owner);
 assert.equal(legacyResult.status,'committed',JSON.stringify(legacyResult));
 const legacyAfter=await inspectFixture(owner,legacyPath);assert.equal(legacyAfter.data.records[legacyKey].hoursWorked,4);
 assert.equal(legacyAfter.data._primaryIntent.intentId,'intent-legacy-metadata');
 const legacyRepeat=await executeFixtureTransaction(legacyInput,owner);assert.equal(legacyRepeat.status,'already-recorded');
 assert.deepEqual(await inspectFixture(owner,legacyPath),legacyAfter);
 console.log('PASS copied real-shaped legacy day accepts first normal versioned edit and exact retry, updates header only on committed receipt.');
 const malformedDay='2026-12-25',malformedKey=employee+'-'+malformedDay,malformedPath=root(owner,g)+'/attendance/'+malformedDay;
 const malformedHeader={date:malformedDay,records:{},deviceId:'legacy-fixture-tab',updatedAt:'2026-12-21T12:00:00.123456Z'};
 await seedFixture(owner,[[malformedPath,malformedHeader]]);
 const malformedRow=row(owner,g,1,'intent-legacy-wrong-type');malformedRow.originalEntry.dateKey=malformedDay;
 malformedRow.originalEntry.records={[malformedKey]:{...malformedRow.originalEntry.records[key],date:malformedDay}};
 const malformed=await executeFixtureTransaction(await prepare(malformedRow),owner);
 assert.equal(malformed.reason,'attendance-header-review');assert.deepEqual((await inspectFixture(owner,malformedPath)).data,malformedHeader);
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-legacy-wrong-type'))).exists,false);
 console.log('PASS similar-looking but incorrectly typed timestamp remains unchanged and receives no receipt.');


 const lostInput=await prepare(row(owner,g,1,'intent-lost-response',{hours:11,updatedAt:30}));
 const uncertain=await executeFixtureTransaction(lostInput,owner,{afterCommit:()=>{throw Error('synthetic response loss');}});
 assert.equal(uncertain.status,'commit-unverified');
 const durableLost=await inspectFixture(owner,root(owner,g)+'/attendance/'+day);
 assert.equal(durableLost.data.records[key].hoursWorked,11);
 const retryLost=await executeFixtureTransaction(lostInput,owner);
 assert.equal(retryLost.status,'already-recorded');
 assert.deepEqual(await inspectFixture(owner,root(owner,g)+'/attendance/'+day),durableLost);
 console.log('PASS lost acknowledgement leaves uncertain result; exact retry verifies receipt and does not charge or write twice.');
 await seedFixture(owner,[[root(owner,g)+'/employees/'+employee,{id:employee,projectId:'project-b',positions:[position]}]]);
 const newInput=await prepare(row(owner,g,1,'intent-wrong-scope'));
 const held=await executeFixtureTransaction(newInput,owner);assert.equal(held.reason,'attendance-catalog-review',JSON.stringify(held));
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-wrong-scope'))).exists,false);
 await seedFixture(owner,[[root(owner,g)+'/employees/'+employee,{id:employee,projectId:project,positions:[position]}]]);
 await seedGeneration(owner,'g-next',2,'op-next');
 const old=await executeFixtureTransaction(await prepare(row(owner,g,1,'intent-stale')),owner);
 assert.equal(old.reason,'server-generation-needs-review',JSON.stringify(old));
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-stale'))).exists,false);
 const newResult=await executeFixtureTransaction(await prepare(row(owner,'g-next',2,'intent-current')),owner);
 assert.equal(newResult.status,'committed',JSON.stringify(newResult));
 console.log('PASS membership mismatch and stale generation refuse commit; current generation still saves after trusted fixture switch.');
 // Concurrent control movement: the emulator may serialize the old transaction
 // first or invalidate it. In either case the old receipt must never commit
 // after the newer control has committed.
 await seedGeneration(race,'g-race-one',1,'op-race-one');
 const raceInput=await prepare(row(race,'g-race-one',1,'intent-race'));
 let rotation;
 const raceResult=await executeFixtureTransaction(raceInput,race,{onPrepared:async()=>{
   rotation=seedGeneration(race,'g-race-two',2,'op-race-two');
   // Do not await a potentially lock-blocked independent writer before
   // submitting the original transaction. The emulator chooses serial order.
   await Promise.race([rotation.catch(()=>{}),new Promise(resolve=>setTimeout(resolve,100))]);
 }});
 assert(rotation,'concurrency fixture was not reached');
 let rotated;
 try{rotated=await rotation;}catch(_){rotated=await seedGeneration(race,'g-race-two',2,'op-race-two');}
 if(raceResult.status==='committed'){
   assert(canonicalTime(raceResult.commitTime)<canonicalTime(rotated.commitTime),'stale transaction committed after newer control');
 }else{
   assert.equal((await inspectFixture(race,receipt(race,'intent-race'))).exists,false);
 }
 const staleRepeat=await executeFixtureTransaction(await prepare(row(race,'g-race-one',1,'intent-race-late')),race);
 assert.equal(staleRepeat.reason,'server-generation-needs-review');
 console.log('PASS real concurrent control movement serialized before/after transaction or rejected stale commit; no stale receipt after rotation.');
})().catch(error=>{console.error(error.stack);process.exitCode=1});
