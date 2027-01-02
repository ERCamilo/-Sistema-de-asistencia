/** Read-only proof roundtrip of the preceding synthetic restart lifecycle. No actual local adoption. */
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
 const {captureVersionedPrimarySourceAtSnapshot}=await import(mod('PrimaryVersionedSourceCapture')),{projectVersionedPrimarySource}=await import(mod('PrimarySourceProjection')),
 proofModule=await import(mod('PrimaryVersionedSourceProof'));
 const time=(await req({path:base+':batchGet',body:{documents:[control]}})).body[0].readTime;
 const captured=await captureVersionedPrimarySourceAtSnapshot({accountRoot:root,readTime:time,request:req,isCurrent:()=>true,pageSize:5});
 const projected=await projectVersionedPrimarySource({source:captured,request:req,isCurrent:()=>true,migrationOrigin:'lab-chunked-manifest'});
 const plan={prepared:{employees:projected.records.employees,positions:projected.records.positions,leaders:projected.records.leaders,
 attendance:Object.fromEntries(projected.records.attendance.map(x=>[x.key,x])),settings:projected.records.settings[0]},catalog:projected.catalog,tombstoneIds:projected.tombstoneIds,mirrorEntityShadows:projected.mirrorEntityShadows},
 cacheText='["p1",[]]',proof=await proofModule.createMigratedVersionedProofForLab({source:projected.source,plan,cacheText,uid});
 assert.equal(proof.proofVersion,4);assert.equal(proof.migrationEvidenceCount,1);assert.equal(proof.receiptCount,0);assert.equal(projected.adoptionAuthorized,false);
 const identity={revision:'fixture-local-revision',localCommitId:'fixture-local-operation'},payload=createHash('sha256').update(JSON.stringify(plan)).digest('hex');
 const bound=await proofModule.bindMigratedVersionedProofForLab(proof,payload,uid,identity);
 assert(await proofModule.verifyMigratedVersionedProofBindingForLab(bound,payload,uid,root,identity));
 assert.equal(await proofModule.verifyMigratedVersionedProofBindingForLab(bound,'f'.repeat(64),uid,root,identity),false);
 assert.equal(await proofModule.verifyMigratedVersionedProofBindingForLab(bound,payload,uid,root,{...identity,localCommitId:'different'}),false);
 assert.equal(proofModule.validVersionedSourceProof(bound,uid),false);
 assert.throws(()=>proofModule.versionedSourceMarker(bound,uid,{bound:true}));
 console.log('PASS real pinned migrated source/receipt/index/chunks bind separate v4 evidence to exact local payload and identity; v3 rejects it. Read-only, no IndexedDB or adoption writes.');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
