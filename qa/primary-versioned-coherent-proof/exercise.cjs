/** Synthetic native proof capture from actually committed versioned day. No real storage adoption. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {seedFixture,executeFixtureTransaction}=require('../primary-generation-trusted-attendance/transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const projectId='demo-sa-primary-generation',uid='fixture-transaction-a',relative='users/'+uid,
 g='g-proof',root=relative+'/primaryGenerationsV1/'+g,control=relative+'/primaryControlV1/control',
 database='projects/'+projectId+'/databases/(default)',account=database+'/documents/'+relative,absolute=database+'/documents/'+root,
 p='project-a',e='employee-a',pos='position-a',day='2026-12-21',key=e+'-'+day,op='op-proof',intent='intent-proof';
const mod=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const origin='https://firestore.googleapis.com/v1/';
const cacheKey='asistencia_canonical_'+uid,cache=new Map([[cacheKey,p]]);
// Only synthetic in-memory alias cache; no local IndexedDB or real device data.
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
 get length(){return cache.size;},key:i=>[...cache.keys()][i]??null,getItem:k=>cache.get(k)??null
}});
(async()=>{
 const {captureVersionedCoherentPrimaryPlan,readVersionedCoherentPrimaryPlan,readCoherentPrimaryPlan,validCoherentSourceProof}=await import(mod('PrimaryCoherentSourcePlan'));
 const {bindVersionedSourceProof,verifyVersionedSourceProofBinding,verifyVersionedProjectionDigest}=await import(mod('PrimaryVersionedSourceProof'));
 const {preparePrimaryAttendanceIntent}=await import(mod('PrimaryCanonicalAttendanceIntent'));
 const old={employeeId:e,date:day,projectId:p,present:true,hoursWorked:8,overtimeHours:0,updatedAt:20,deletedAt:null,
  selectedPosition:pos,multiPosition:false,positionHours:[],notes:'old',noteUpdatedAt:20};
 await seedFixture(uid,[[control,{active:g,activeKind:'replace',target:'',operation:op,revision:1,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:3,result:'committed'}],
  [root,{generation:g,revision:1,operation:op}],[root+'/projectRegistryV1/default',{canonicalProjectId:p}],
  [root+'/projectsV1/'+p,{id:p,name:'Obra ficticia',status:'active'}],[root+'/employees/'+e,{id:e,number:'005',name:'Fixture',projectId:p,positions:[pos]}],
  [root+'/positions/'+pos,{id:pos,name:'Puesto',projectId:p,hourlyRate:12.5}],[root+'/attendance/'+day,{date:day,records:{[key]:old}}],
  [root+'/data/current',{schemaVersion:4}],[root+'/data/settings',{settings:{schemaVersion:4}}]]);
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:70,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId:intent,ownerUid:uid,ownerRevision:'original',datasetRevision:'dataset',generation:g,activeKind:'replace',
    receiptDigest:'b'.repeat(64),controlHash:'a'.repeat(64),controlRevision:1,controlCount:3},
  originalEntry:{kind:'daily',status:'pending',ts:70,dateKey:day,scope:{enabled:true,projectId:p,defaultProjectId:p},
    records:{[key]:{...old,hoursWorked:9,updatedAt:30,noteUpdatedAt:30,notes:'new'}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:uid});assert(prepared.ok);
 const committed=await executeFixtureTransaction(prepared,uid);assert.equal(committed.status,'committed',JSON.stringify(committed));
 const owner={ownerUid:uid,revision:'fixture-local-rev'},user={uid,getIdToken:async()=> 'synthetic-proof-only'};
 async function fetcher(url,opts){
  assert(url.startsWith(origin));assert.equal(opts.headers.Authorization,'Bearer synthetic-proof-only');
  const relativeUrl=url.slice(origin.length);assert(relativeUrl===database+'/documents:batchGet'||relativeUrl===absolute+':runQuery');
  return fetch('http://'+host+'/v1/'+relativeUrl,{...opts,headers:{...opts.headers,Authorization:'Bearer owner'}});
 }
 const capture=()=>captureVersionedCoherentPrimaryPlan({projectId,identity:owner,getUser:()=>user,isIdentityCurrent:()=>true,isReadCurrent:()=>true,fetcher,readLimits:{pageSize:1}});
 const handle=await capture(),entry=readVersionedCoherentPrimaryPlan(handle,owner);
 assert.equal(entry.plan.proof.proofVersion,3);assert.equal(entry.plan.proof.generation,g);assert.equal(entry.plan.proof.receiptCount,1);
 assert.equal(entry.plan.prepared.attendance[key].hoursWorked,9);assert.equal(entry.plan.adoptionAuthorized,false);assert.equal(entry.plan.writeAuthorized,false);
 assert(await verifyVersionedProjectionDigest(entry.plan.proof,entry.plan));assert(!validCoherentSourceProof(entry.plan.proof,uid,{bound:false}));
 assert.throws(()=>readCoherentPrimaryPlan(handle,owner));
 console.log('PASS actual loopback versioned read+receipt creates a distinct immutable v3 proposed plan, never a legacy adoption handle.');
 const payloadDigest='c'.repeat(64),identity={revision:owner.revision,localCommitId:'fixture-local-commit'};
 const bound=await bindVersionedSourceProof(entry.plan.proof,payloadDigest,uid,identity);
 assert(await verifyVersionedSourceProofBinding(bound,payloadDigest,uid,account,identity));
 assert.equal(await verifyVersionedSourceProofBinding(bound,payloadDigest,uid,account,{...identity,localCommitId:'different'}),false);
 assert.equal(await verifyVersionedSourceProofBinding(bound,'d'.repeat(64),uid,account,identity),false);
 assert(!validCoherentSourceProof(bound,uid));assert.equal(readVersionedCoherentPrimaryPlan(handle,owner,{consume:true}),entry);
 assert.throws(()=>readVersionedCoherentPrimaryPlan(handle,owner));
 console.log('PASS bound v3 proof rejects changed local payload/operation and versioned handle is single-use.');
 const second=await capture();cache.set(cacheKey,'other-project');
 assert.throws(()=>readVersionedCoherentPrimaryPlan(second,owner));cache.set(cacheKey,p);
 assert.throws(()=>readVersionedCoherentPrimaryPlan(second,owner));
 console.log('PASS changed synthetic catalog cache permanently revokes previous versioned handle.');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
