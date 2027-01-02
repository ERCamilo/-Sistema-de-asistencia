/** Read-only capability mint against loopback synthetic server via bounded transport. No actual local adoption. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url'),{createHash}=require('node:crypto');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const base='projects/demo-sa-primary-generation/databases/(default)/documents',uid='fixture-durable-resume',
 root=base+'/users/'+uid,target=root+'/primaryGenerationsV1/g-resume',control=root+'/primaryControlV1/control',index=root+'/primaryMigrationManifestsV1/op-resume',migrationReceipt=root+'/primaryMigrationReceiptsV1/op-resume';
const singleton=['data/current','data/settings','projectRegistryV1/default'],collections=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1'];
const mod=n=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',n+'.js')).href;
async function req({path,body}){
 if(path===base+':batchGet')assert(body.documents.length===1&&body.documents.every(n=>[control,target,index,migrationReceipt,...singleton.map(p=>target+'/'+p)].includes(n)||(n.startsWith(index+'/chunks/')&&/^\d{4}$/.test(n.slice((index+'/chunks/').length)))));
 else {assert.equal(path,target+':runQuery');assert(collections.includes(body.structuredQuery.from[0].collectionId)&&body.readTime);}
 const r=await fetch('http://'+host+'/v1/'+path,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
 const data=await r.json();assert.equal(r.status,200);return {status:r.status,server:true,body:data};
}
(async()=>{
 const p=await import(mod('PrimaryCoherentSourcePlan'));
 const identity={ownerUid:uid,revision:'fixture-local-owner-revision'},cache=new Map([['asistencia_canonical_'+uid,'p1']]);
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{get length(){return cache.size;},key:i=>[...cache.keys()][i]??null,getItem:k=>cache.get(k)??null}});
 const user={uid,getIdToken:async()=> 'fixture-token-only'},prefix='https://firestore.googleapis.com/v1/';
 let current=user,requests=0;
 const fetcher=async(url,opts)=>{
  assert(url.startsWith(prefix));assert.equal(opts.headers.Authorization,'Bearer fixture-token-only');
  assert.equal(opts.method,'POST');requests++;
  // All network activity is redirected by this fixture to the authorized local
  // synthetic emulator. The original fixed-path reader still validates paths.
  const r=await req({path:url.slice(prefix.length),body:JSON.parse(opts.body)});
  return new Response(JSON.stringify(r.body),{status:200,headers:{'Content-Type':'application/json'}});
 };
 const args={projectId:'demo-sa-primary-generation',identity,getUser:()=>current,isIdentityCurrent:()=>true,isReadCurrent:()=>true,fetcher,readLimits:{pageSize:5}};
 const h=await p.captureMigratedCoherentPrimaryPlanForLab(args),entry=p.readMigratedCoherentPrimaryPlanForLab(h,identity);
 assert.equal(entry.plan.proof.proofVersion,4);assert.equal(entry.plan.proof.migrationEvidenceCount,1);
 assert.equal(entry.plan.writeAuthorized,false);assert.equal(entry.plan.adoptionAuthorized,false);assert.equal(entry.plan.prepared.attendance['e1-2026-12-21'].hoursWorked,8);
 assert.throws(()=>p.readVersionedCoherentPrimaryPlan(h,identity));assert.throws(()=>p.readCoherentPrimaryPlan(h,identity));
 assert.throws(()=>p.readMigratedCoherentPrimaryPlanForLab({},identity));
 assert.equal(p.readMigratedCoherentPrimaryPlanForLab(h,identity,{consume:true}),entry);
 assert.throws(()=>p.readMigratedCoherentPrimaryPlanForLab(h,identity));
 console.log('PASS private migrated handle minted from bounded exact same-account pinned source, isolated from v3/legacy and single-use');
 const second=await p.captureMigratedCoherentPrimaryPlanForLab(args);cache.set('asistencia_canonical_'+uid,'p-other');
 assert.throws(()=>p.readMigratedCoherentPrimaryPlanForLab(second,identity));cache.set('asistencia_canonical_'+uid,'p1');
 assert.throws(()=>p.readMigratedCoherentPrimaryPlanForLab(second,identity));
 const third=await p.captureMigratedCoherentPrimaryPlanForLab(args);current={...user};assert.throws(()=>p.readMigratedCoherentPrimaryPlanForLab(third,identity));
 await assert.rejects(p.captureVersionedCoherentPrimaryPlan(args));
 console.log('PASS cache or original user change permanently revokes handle; ordinary route holds, no fallback. Read-only, requests='+requests);
})().catch(e=>{console.error(e.stack);process.exitCode=1});
