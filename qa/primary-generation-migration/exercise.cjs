/** Synthetic loopback-only initial migration lifecycle. No live administration route. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const chunked=process.argv[2]==='chunked',volume=Number(process.argv[3]||0);assert([0,95,560].includes(volume)&&(!volume||chunked));const started=performance.now();
const database='projects/demo-sa-primary-generation/databases/(default)',base=database+'/documents',
 root=base+'/users/fixture-migration-'+(chunked?'chunked':'only')+(volume?'-'+volume:''),g='g-initial',op='op-initial',revision=1,
 target=root+'/primaryGenerationsV1/'+g,control=root+'/primaryControlV1/control',manifestPath=root+'/primaryMigrationManifestsV1/'+op;
const singleton=['data/current','data/settings','projectRegistryV1/default'],collections=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1'];
const day='2026-12-21',s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}});
const records=[
 ['data/current',{schemaVersion:i(4)}],['data/settings',{settings:m({schemaVersion:i(4),businessName:s('Fixture')})}],
 ['employees/e1',{id:s('e1'),name:s('Synthetic'),projectId:s('p1'),number:s('005'),loans:a([m({id:s('loan'),amount:i(250),payments:a([m({amount:i(25)})])})])}],
 ['positions/pos',{id:s('pos'),name:s('Puesto'),projectId:s('p1'),hourlyRate:i(12)}],
 ['leaders/l',{id:s('l'),name:s('Leader'),projectId:s('p1')}],
 ['attendance/'+day,{date:s(day),deviceId:s('asistencia-erlin-do_fixture-tab'),updatedAt:{timestampValue:'2026-12-21T12:00:00.123456Z'},records:m({['e1-'+day]:m({employeeId:s('e1'),date:s(day),projectId:s('p1'),hoursWorked:i(8)})})}],
 ['projectsV1/p1',{id:s('p1'),name:s('Obra'),status:s('active')}],['projectRegistryV1/default',{canonicalProjectId:s('p1')}]
];
if(volume){
 records.length=0;
 const put=(p,f)=>records.push([p,f]),when='2026-12-21T12:00:00.123456Z';
 put('data/current',{schemaVersion:i(4)});put('data/settings',{settings:m({schemaVersion:i(4),businessName:s('Obra simulada')})});
 put('projectsV1/p1',{id:s('p1'),name:s('Obra simulada'),status:s('active')});put('projectRegistryV1/default',{canonicalProjectId:s('p1')});
 for(let j=1;j<=25;j++)put('positions/p'+j,{id:s('p'+j),name:s('Puesto '+j),projectId:s('p1'),hourlyRate:i(12)});
 for(let j=1;j<=8;j++)put('leaders/l'+j,{id:s('l'+j),name:s('Líder '+j),projectId:s('p1')});
 for(let j=1;j<=volume;j++)put('employees/e'+j,{id:s('e'+j),name:s('Empleado ficticio '+j),projectId:s('p1'),number:s(String(j)),positions:a([s('p'+(j%25+1))]),loans:a(j%9===0?[m({id:s('loan-'+j),amount:i(1000),payments:a([m({amount:i(100)})])})]:[])});
 for(let d=1;d<=31;d++){
  const day='2026-12-'+String(d).padStart(2,'0'),rows={};
  for(let j=1;j<=volume;j++)rows['e'+j+'-'+day]=m({employeeId:s('e'+j),date:s(day),projectId:s('p1'),selectedPosition:s('p'+(j%25+1)),hoursWorked:i(8),overtimeHours:i(d%3===0?1:0),present:{booleanValue:true},updatedAt:i(100),notes:s(d%7===0?'Observación ficticia, nómina 🙂':''),noteUpdatedAt:i(100)});
  put('attendance/'+day,{date:s(day),records:m(rows),deviceId:s('fixture-tab'),updatedAt:{timestampValue:when}});
 }
}
function byBudget(list,size,maxCount=40,maxBytes=1500000){
 const groups=[];let batch=[],bytes=0;
 for(const item of list){const n=size(item);assert(n<maxBytes,'single fixture item exceeds budget');if(batch.length&&(batch.length>=maxCount||bytes+n>maxBytes)){groups.push(batch);batch=[];bytes=0;}batch.push(item);bytes+=n;}
 if(batch.length)groups.push(batch);return groups;
}
const cash=root+'/pettyCash/cash-fixture',finance=root+'/payrollClosures/history-fixture';
const receiptName=root+'/primaryMigrationReceiptsV1/'+op;
const names=new Set([control,target,manifestPath,receiptName,cash,finance,...records.flatMap(([p])=>[root+'/'+p,target+'/'+p])]);
const mod=n=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',n+'.js')).href;
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==='number'?i(v):s(v)]));
const freezeControl={active:'legacy',activeKind:'legacy',target:g,operation:op,revision,kind:'replace',phase:'staging',hash:'',count:0,result:'pending'};
const reservationFields=fields({generation:g,operation:op,revision});
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const equal=(x,y)=>assert.equal(stable(x),stable(y));
const write=(name,fields,old)=>({update:{name,fields},currentDocument:old?{updateTime:old.updateTime}:{exists:false}});
async function req({path,body}){
 if(path===base+':batchGet')assert(body.documents.every(n=>names.has(n)));
 else if(path===base+':commit')assert(body.writes.every(w=>names.has(w.update.name)));
 else if(path===base+':beginTransaction'||path===base+':rollback'){}
 else {assert([root+':runQuery',target+':runQuery'].includes(path));assert(collections.includes(body.structuredQuery?.from?.[0]?.collectionId));assert(body.readTime);}
 const r=await fetch('http://'+host+'/v1/'+path,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(20000),body:JSON.stringify(body)});
 const result=await r.json();assert.equal(r.status,200,JSON.stringify(result));return {status:r.status,server:true,body:result};
}
async function batch(ns,opts={}){
 const r=await req({path:base+':batchGet',body:{documents:ns,...opts}});
 assert.equal(r.body.length,ns.length);const out=new Map();
 for(const row of r.body){const name=row.found?.name??row.missing;assert(ns.includes(name)&&!out.has(name));out.set(name,row);}
 return out;
}
async function tx(ns,fn){
 let t;
 try{
  t=(await req({path:base+':beginTransaction',body:{options:{readWrite:{}}}})).body.transaction;
  assert(t);const rows=await batch(ns,{transaction:t}),writes=await fn(rows);
  if(!writes.length)return false;
  await req({path:base+':commit',body:{writes,transaction:t}});t=null;return true;
 }finally{if(t)await req({path:base+':rollback',body:{transaction:t}});}
}
const found=(rows,n)=>rows.get(n)?.found,absent=(rows,n)=>assert.equal(rows.get(n)?.missing,n);
const clock=async()=> (await batch([control])).get(control).readTime;
const raw=async n=>found(await batch([n]),n);
const unchecked=async (n,f)=>req({path:base+':commit',body:{writes:[write(n,f)]}});
(async()=>{
 const {createPrimarySourceQueryReader}=await import(mod('PrimarySourceQueryReader')),
 {capturePrimarySource}=await import(mod('PrimarySourceCapture')),
 {readPrimaryGenerationControlAtSnapshot}=await import(mod('PrimaryGenerationControl')),
 {createInitialPrimaryMigrationManifest,verifySealedPrimaryMigrationManifest}=await import(mod('PrimaryInitialMigrationManifest')),
 {captureVersionedPrimarySourceAtSnapshot}=await import(mod('PrimaryVersionedSourceCapture')),
 {decodePrimarySourceDocuments,encodePrimarySourceDocuments}=await import(mod('PrimarySourceDocumentCodec'));
 const capture=async (r,t,generation=null)=>capturePrimarySource({root:r,readTime:t,...(generation?{generation}:{}),...createPrimarySourceQueryReader({root:r,readTime:t,request:req,isCurrent:()=>true,generation}),isCurrent:()=>true,pageSize:volume?50:1});
 const ev=async t=>{const ctl=await readPrimaryGenerationControlAtSnapshot({root,readTime:t,request:req,isCurrent:()=>true}),r=(await batch([target],{readTime:t})).get(target);
  equal(r.found.fields,reservationFields);return {control:ctl,reservation:{document:target,readTime:t,generation:g,operation:op,revision,createTime:r.found.createTime,updateTime:r.found.updateTime}};};
 for(const writes of byBudget([...records.map(([p,f])=>write(root+'/'+p,f)),write(cash,{amount:i(250)}),write(finance,{fixture:s('immutable history')})],w=>Buffer.byteLength(JSON.stringify(w))))await req({path:base+':commit',body:{writes}});
 const before=await batch(volume?[cash,finance]:[cash,finance,...records.map(([p])=>root+'/'+p)]);
 await tx([control,target],rows=>{absent(rows,control);absent(rows,target);return [write(control,fields(freezeControl)),write(target,reservationFields)];});
 const initialTime=await clock(),source=await capture(root,initialTime),initialEvidence=await ev(initialTime);
 const manifest=await createInitialPrimaryMigrationManifest({source,accountRoot:root,generation:g,operation:op,revision,...initialEvidence});
 assert.equal(manifest.count,records.length);console.log('PASS frozen legacy source and immutable reservation create independent typed intention at pinned time, including actual-shaped attendance timestamp and device ID');
 const assertReservation=rows=>{const r=found(rows,target);equal(r.fields,reservationFields);assert.equal(r.createTime,initialEvidence.reservation.createTime);assert.equal(r.updateTime,initialEvidence.reservation.updateTime);};
 const staging={...freezeControl,hash:manifest.intendedDigest,count:manifest.count},sealed={...staging,phase:'sealed'},committed={...sealed,active:g,activeKind:'replace',target:'',phase:'idle',result:'committed'};
 const {partitionPrimaryMigrationManifest}=await import(mod('PrimaryMigrationManifestChunks'));
 const pack=chunked?await partitionPrimaryMigrationManifest(manifest):null;
 const mf=pack?{index:s(JSON.stringify(pack.index)),digest:s(pack.indexDigest)}:{canonical:s(JSON.stringify(manifest))},
 docs=decodePrimarySourceDocuments(manifest.intendedDocuments,{root:target,generation:g});
 const chunkName=j=>manifestPath+'/chunks/'+String(j).padStart(4,'0');
 if(pack)for(const c of pack.chunks)names.add(chunkName(c.index));
 await tx([control,target,manifestPath],rows=>{equal(found(rows,control).fields,fields(freezeControl));assertReservation(rows);absent(rows,manifestPath);
 return [write(control,fields(staging),found(rows,control)),write(manifestPath,mf)];});
 const guard=(rows,expected)=>{equal(found(rows,control).fields,fields(expected));assertReservation(rows);equal(found(rows,manifestPath).fields,mf);};
 if(pack)for(const c of pack.chunks){
   await tx([control,target,manifestPath,chunkName(c.index)],rows=>{guard(rows,staging);absent(rows,chunkName(c.index));
     return [write(chunkName(c.index),{index:i(c.index),data:s(c.data)})];});
 }
 const stage=list=>tx([control,target,manifestPath,...list.map(d=>d.name)],rows=>{guard(rows,staging);return list.flatMap(d=>{
   const current=found(rows,d.name);if(current){equal(current.fields,d.fields);return [];}absent(rows,d.name);return [write(d.name,d.fields)];});});
 await stage(docs.slice(0,2));assert.equal(await stage(docs.slice(0,2)),false);
 const seal=async()=>{
  if(volume){
    // The lab's exclusive write helper refuses other authors and all sealed writes.
    // Independently enumerate the entire target; never rely on a count alone.
    let staged;try{staged=await capture(target,await clock(),g);}catch(_){throw Error('incomplete staging');}
    const stagedDocs=decodePrimarySourceDocuments(staged.encoded,{root:target,generation:g});
    assert.equal(stagedDocs.length,docs.length,'incomplete staging');
    assert.equal(encodePrimarySourceDocuments(stagedDocs.map(d=>({name:d.name,fields:d.fields})),{root:target,generation:g}),manifest.intendedDocuments,'incomplete staging');
    return tx([control,target,manifestPath],rows=>{guard(rows,staging);return [write(control,fields(sealed),found(rows,control))];});
  }
  return tx([control,target,manifestPath,...docs.map(d=>d.name)],rows=>{guard(rows,staging);
    for(const d of docs){assert(found(rows,d.name),'incomplete staging');equal(found(rows,d.name).fields,d.fields);}
    return [write(control,fields(sealed),found(rows,control))];});
 };
 await assert.rejects(seal(),/incomplete staging/);
 await assert.rejects(captureVersionedPrimarySourceAtSnapshot({accountRoot:root,readTime:await clock(),request:req,isCurrent:()=>true}),/control/i);
 assert.equal((await raw(control)).fields.active.stringValue,'legacy');
 console.log('PASS partial target cannot seal or become active; repeated exact stage is a no-op');
 for(const batch of byBudget(docs.slice(2),d=>Buffer.byteLength(JSON.stringify(d)),volume?40:2))await stage(batch);
 await seal();await assert.rejects(stage(docs.slice(0,2)));
 const sealedTime=await clock(),observed=await capture(target,sealedTime,g),proof=await verifySealedPrimaryMigrationManifest({manifest,targetCapture:observed,...await ev(sealedTime)});
 assert.equal(proof.matches,true);assert.equal(proof.publicationAuthorized,false);
 console.log('PASS seal rejects further staging; separately captured full typed target exactly matches independent source intent');
 // Actual trusted fixture CAS, recheck every intended document in same transaction.
 await tx([control,target,manifestPath,...(volume?[]:docs.map(d=>d.name)),...(pack?[receiptName]:[])],rows=>{
  guard(rows,sealed);assert.equal(proof.matches,true);assert.equal(proof.digest,manifest.intendedDigest);assert.equal(proof.count,manifest.count);
  if(!volume)for(const d of docs)equal(found(rows,d.name).fields,d.fields);
  const publication=[write(control,fields(committed),found(rows,control))];
  if(pack){absent(rows,receiptName);publication.push({...write(receiptName,fields({generation:g,operation:op,revision,reservationVersion:manifest.reservationVersion,
    sourceDigest:manifest.sourceDigest,intendedDigest:manifest.intendedDigest,indexDigest:pack.indexDigest,count:manifest.count})),updateTransforms:[{fieldPath:'committedAt',setToServerValue:'REQUEST_TIME'}]});}
  return publication;});
 const active=await captureVersionedPrimarySourceAtSnapshot({accountRoot:root,readTime:await clock(),request:req,isCurrent:()=>true,pageSize:volume?50:1});
 assert.equal(active.generation,g);assert.equal(active.count,records.length);
 const actual=decodePrimarySourceDocuments(active.encoded,{root:target,generation:g});for(const d of docs)equal(actual.find(x=>x.name===d.name).fields,d.fields);
 const after=await batch([...before.keys()]);for(const n of before.keys())equal(before.get(n).found,after.get(n).found);
 if(volume){const prior=await capture(root,await clock());assert.equal(prior.encoded,source.encoded);}
 console.log('PASS trusted fixture transaction activates exact complete target; previous source, cash and historical closure untouched');
 const {projectVersionedPrimarySource}=await import(mod('PrimarySourceProjection'));
 await assert.rejects(projectVersionedPrimarySource({source:active,request:req,isCurrent:()=>true}),/versioned-day-review/);
 const projected=await projectVersionedPrimarySource({source:active,request:req,isCurrent:()=>true,migrationOrigin:pack?'lab-chunked-manifest':'lab-single-manifest'});
 assert.equal(projected.records.attendance[0].hoursWorked,8);assert.equal(projected.adoptionAuthorized,false);
 assert.equal(projected.source.initialMigrationEvidence.days.length,volume?31:1);
 if(volume){assert.equal(projected.records.attendance.length,volume*31);assert.equal(projected.source.initialMigrationEvidence.chunkProof.chunkCount,pack.chunks.length);console.log(JSON.stringify({employees:volume,days:31,attendance:projected.records.attendance.length,manifestChunks:pack.chunks.length,manifestBytes:pack.index.totalBytes,elapsedMs:Math.round(performance.now()-started),peakNodeRssMiB:Math.round(process.resourceUsage().maxRSS/1024),legacyUnchanged:true,adoptionAuthorized:false}));}
 console.log('PASS explicit read-only projection recognizes untouched migrated legacy day using pinned manifest/control evidence; ordinary path still holds');

})().catch(e=>{console.error(e.stack);process.exitCode=1});
