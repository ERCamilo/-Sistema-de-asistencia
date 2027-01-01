const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {executeCatalogFixtureTransaction,seedFixture,inspectFixture,requestCount}=require('../primary-generation-trusted-attendance/transaction-fixture.cjs');
const modulePath=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const owner='fixture-catalog-a',other='fixture-catalog-b',race='fixture-catalog-race',project='project-fixture-a';
const positionId='position-fixture-a',leaderId='leader-fixture-a';
const control=uid=>'users/'+uid+'/primaryControlV1/control';
const root=(uid,g)=>'users/'+uid+'/primaryGenerationsV1/'+g;
const receipt=(uid,id)=>'users/'+uid+'/primaryIntentReceiptsV1/'+id;
const target=(uid,g,kind,id)=>root(uid,g)+'/'+kind+'/'+id;
const position=()=>({id:positionId,projectId:project,name:'Puesto',active:true,color:'blue',icon:null,updatedAt:40,
 salaryConfig:{amount:100,period:'day',workDays:[1,2]},hourlyRate:12.5,baseSalary:100,leaderId,history:[{stamp:1}],unknown:{keep:'yes'}});
const leader=()=>({id:leaderId,projectId:project,number:'01',name:'Líder',active:true,icon:null,notes:'old',phone:'',email:'',updatedAt:40,restDayFactor:2});
const unrelated=()=>({id:'unrelated',projectId:'project-fixture-b',name:'Otro',active:true,updatedAt:30,color:'red'});
const controlData=(g,revision,operation)=>({active:g,activeKind:'replace',target:'',operation,revision,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:4,result:'committed'});
async function seedGeneration(uid,g,revision,operation){
 return seedFixture(uid,[[control(uid),controlData(g,revision,operation)],
 [root(uid,g),{generation:g,revision,operation}],[root(uid,g)+'/projectRegistryV1/default',{canonicalProjectId:project}],
 [root(uid,g)+'/projectsV1/'+project,{id:project,status:'active'}],
 [target(uid,g,'positions',positionId),position()],[target(uid,g,'leaders',leaderId),leader()],
 [target(uid,g,'positions','unrelated'),unrelated()]]);
}
function row(uid,g,revision,intentId,positions=[{...position(),color:'green',updatedAt:50}],leaders=[{...leader(),notes:'new',updatedAt:50}]){
 return {key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:70,originalKind:'entities',
  primaryIntent:{protocol:1,state:'bound',intentId,ownerUid:uid,ownerRevision:'original',datasetRevision:'dataset',generation:g,activeKind:'replace',
    receiptDigest:'b'.repeat(64),controlHash:'a'.repeat(64),controlRevision:revision,controlCount:4},
  originalEntry:{kind:'entities',status:'pending',schemaVersion:4,ts:70,employees:[],positions,leaders,
    scope:{enabled:true,projectId:project,defaultProjectId:project}}};
}
function canonicalTime(time){
 const m=typeof time==='string'&&/^(.*?)(?:\.(\d+))?Z$/.exec(time);assert(m);return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
(async()=>{
 const {preparePrimaryCatalogIntent}=await import(modulePath('PrimaryCatalogIntentPlan'));
 const prepare=async input=>{const p=await preparePrimaryCatalogIntent({row:input,expectedOwnerUid:input.ownerUid});assert.equal(p.ok,true,JSON.stringify(p));return {canonical:p.canonical,digest:p.digest};};
 const g='g-first',op='op-first';
 await seedGeneration(owner,g,1,op);await seedGeneration(other,g,1,op);
 const input=await prepare(row(owner,g,1,'intent-catalog-first')),before=requestCount();
 assert.equal((await executeCatalogFixtureTransaction(input,other)).ok,false);
 assert.equal((await executeCatalogFixtureTransaction({...input,digest:'f'.repeat(64)},owner)).ok,false);
 assert.equal(requestCount(),before);
 console.log('PASS wrong fixture owner and altered digest are held before any transaction.');
 const result=await executeCatalogFixtureTransaction(input,owner);
 assert.equal(result.status,'committed',JSON.stringify(result));assert.equal(result.changeCount,2);
 const savedPos=await inspectFixture(owner,target(owner,g,'positions',positionId)),savedLead=await inspectFixture(owner,target(owner,g,'leaders',leaderId)),
  proof=await inspectFixture(owner,receipt(owner,'intent-catalog-first'));
 assert.deepEqual(savedPos.data,{...position(),color:'green',updatedAt:50});assert.deepEqual(savedLead.data,{...leader(),notes:'new',updatedAt:50});
 assert.deepEqual((await inspectFixture(owner,target(owner,g,'positions','unrelated'))).data,unrelated());
 assert.deepEqual((await inspectFixture(other,target(other,g,'positions',positionId))).data,position());
 assert.equal(proof.data.kind,'catalog-cosmetic');assert.equal(proof.data.payloadDigest,input.digest);assert.equal(proof.data.changeCount,2);
 assert.equal(canonicalTime(proof.data.committedAt),canonicalTime(result.receiptTime));
 console.log('PASS two actual catalog patches and one receipt commit atomically; unknown/financial data, other records and accounts unchanged.');
 const exact=await executeCatalogFixtureTransaction(input,owner);assert.equal(exact.status,'already-recorded');
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'positions',positionId)),savedPos);
 const different=await prepare(row(owner,g,1,'intent-catalog-first',[{...position(),color:'orange',updatedAt:60}]));
 assert.equal((await executeCatalogFixtureTransaction(different,owner)).reason,'catalog-receipt-conflict');
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'positions',positionId)),savedPos);
 console.log('PASS exact repeat reads same proof; changed content under the same receipt identifier is held.');
 const same=await prepare(row(owner,g,1,'intent-catalog-noop',[savedPos.data],[savedLead.data]));
 const noop=await executeCatalogFixtureTransaction(same,owner);assert.equal(noop.status,'committed',JSON.stringify(noop));assert.equal(noop.changeCount,0);
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'positions',positionId)),savedPos);
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-catalog-noop'))).data.changeCount,0);
 console.log('PASS unchanged exact records receive a durable zero-change receipt without writing any entity.');
 const altered=await prepare(row(owner,g,1,'intent-catalog-financial',[{...savedPos.data,hourlyRate:900,updatedAt:60}],[{...savedLead.data,notes:'would change',updatedAt:60}]));
 assert.equal((await executeCatalogFixtureTransaction(altered,owner)).reason,'catalog-field-review');
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'leaders',leaderId)),savedLead);
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-catalog-financial'))).exists,false);
 console.log('PASS a financial change holds the whole batch, including a harmless leader change, without receipt.');
 const lost=await prepare(row(owner,g,1,'intent-catalog-lost',[{...savedPos.data,icon:'fixture-icon',updatedAt:60}],[{...savedLead.data,notes:'latest',updatedAt:60}]));
 const uncertain=await executeCatalogFixtureTransaction(lost,owner,{afterCommit:()=>{throw Error('synthetic response lost');}});
 assert.equal(uncertain.status,'commit-unverified');
 const lostPos=await inspectFixture(owner,target(owner,g,'positions',positionId)),lostLead=await inspectFixture(owner,target(owner,g,'leaders',leaderId));
 assert.equal(lostPos.data.icon,'fixture-icon');assert.equal(lostLead.data.notes,'latest');
 const lostRetry=await executeCatalogFixtureTransaction(lost,owner);assert.equal(lostRetry.status,'already-recorded');
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'positions',positionId)),lostPos);
 console.log('PASS actual lost response leaves one immutable receipt; retry reads it and does not reapply patches.');
 const colliding=await prepare(row(owner,g,1,'intent-catalog-collision',[lostPos.data],[lostLead.data]));
 await seedFixture(owner,[[receipt(owner,'intent-catalog-collision'),{intentId:'intent-catalog-collision',kind:'daily',payloadDigest:colliding.digest}]]);
 assert.equal((await executeCatalogFixtureTransaction(colliding,owner)).reason,'catalog-receipt-conflict');
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'positions',positionId)),lostPos);
 console.log('PASS a receipt of another class never confirms a catalog intent.');
 await seedGeneration(owner,'g-next',2,'op-next');
 assert.equal((await executeCatalogFixtureTransaction(lost,owner)).status,'already-recorded');
 const stale=await prepare(row(owner,g,1,'intent-catalog-stale',[{...lostPos.data,color:'yellow',updatedAt:70}],[lostLead.data]));
 assert.equal((await executeCatalogFixtureTransaction(stale,owner)).reason,'catalog-generation-review');
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-catalog-stale'))).exists,false);
 assert.deepEqual((await inspectFixture(owner,target(owner,'g-next','positions',positionId))).data,position());
 console.log('PASS prior committed receipt remains provable after rotation; stale unsaved intent cannot modify either generation.');
 await seedFixture(owner,[[root(owner,g),{generation:g,revision:99,operation:'op-other'}]]);
 assert.equal((await executeCatalogFixtureTransaction(lost,owner)).reason,'catalog-receipt-conflict');
 assert.deepEqual(await inspectFixture(owner,target(owner,g,'positions',positionId)),lostPos);
 console.log('PASS proof from a replaced/unverified original reservation is held without another patch.');
 const nextMissing=await prepare(row(owner,'g-next',2,'intent-catalog-missing',
   [{...position(),id:'missing-position',color:'gray',updatedAt:50}],[{...leader(),notes:'must not save',updatedAt:50}]));
 assert.equal((await executeCatalogFixtureTransaction(nextMissing,owner)).reason,'catalog-existing-record-review');
 assert.deepEqual((await inspectFixture(owner,target(owner,'g-next','leaders',leaderId))).data,leader());
 assert.equal((await inspectFixture(owner,receipt(owner,'intent-catalog-missing'))).exists,false);
 console.log('PASS nonexistent target does not create a new catalog record or partially change another.');

 await seedGeneration(race,'g-race-one',1,'op-race-one');
 const raceInput=await prepare(row(race,'g-race-one',1,'intent-catalog-race'));
 let rotation;
 const raceResult=await executeCatalogFixtureTransaction(raceInput,race,{onPrepared:async()=>{
   rotation=seedGeneration(race,'g-race-two',2,'op-race-two');
   await Promise.race([rotation.catch(()=>{}),new Promise(resolve=>setTimeout(resolve,100))]);
 }});
 assert(rotation,'race did not start');
 let rotated;try{rotated=await rotation;}catch(_){rotated=await seedGeneration(race,'g-race-two',2,'op-race-two');}
 if(raceResult.status==='committed'){
  assert(canonicalTime(raceResult.commitTime)<canonicalTime(rotated.commitTime),'old catalog transaction happened after rotation');
 }else{
  assert.equal((await inspectFixture(race,receipt(race,'intent-catalog-race'))).exists,false);
  assert.deepEqual((await inspectFixture(race,target(race,'g-race-one','positions',positionId))).data,position());
  assert.deepEqual((await inspectFixture(race,target(race,'g-race-one','leaders',leaderId))).data,leader());
 }
 assert.deepEqual((await inspectFixture(race,target(race,'g-race-two','positions',positionId))).data,position());
 console.log('PASS actual concurrent control movement serializes or rejects the entire batch; new generation unchanged.');
 const gSalary='g-race-salary';
 await seedGeneration(race,gSalary,3,'op-race-salary');
 const salaryRequest=await prepare(row(race,gSalary,3,'intent-catalog-salary-race'));
 let concurrentSalary;
 const salaryRace=await executeCatalogFixtureTransaction(salaryRequest,race,{onPrepared:async()=>{
   concurrentSalary=seedFixture(race,[[target(race,gSalary,'positions',positionId),{...position(),hourlyRate:24,updatedAt:80}]]);
   await Promise.race([concurrentSalary.catch(()=>{}),new Promise(resolve=>setTimeout(resolve,100))]);
 }});
 assert(concurrentSalary,'salary race did not start');
 let salaryWrite;
 try{salaryWrite=await concurrentSalary;}catch(_){salaryWrite=await seedFixture(race,[[target(race,gSalary,'positions',positionId),{...position(),hourlyRate:24,updatedAt:80}]]);}
 if(salaryRace.status==='committed'){
   assert(canonicalTime(salaryRace.commitTime)<canonicalTime(salaryWrite.commitTime),'stale cosmetic edit committed after newer salary change');
 }else{
   assert.equal((await inspectFixture(race,receipt(race,'intent-catalog-salary-race'))).exists,false);
   assert.deepEqual((await inspectFixture(race,target(race,gSalary,'leaders',leaderId))).data,leader());
 }
 assert.equal((await inspectFixture(race,target(race,gSalary,'positions',positionId))).data.hourlyRate,24);
 console.log('PASS actual concurrent salary update is conserved; cosmetic batch either precedes it or stays unapplied.');

})().catch(error=>{console.error(error.stack);process.exitCode=1});
