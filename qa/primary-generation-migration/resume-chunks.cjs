/** Separate processes interrupted before anchor and before complete chunks; loopback-only. No actual app writer. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const phase=process.argv[2],fault=process.argv[3]||'';assert(['prepare','restage','publish','check','freeze-only','prepare-partial','resume-chunks','check-empty'].includes(phase));assert(!fault||phase==='restage'&&['missing-anchor','missing-chunk','wrong-reservation','altered-stage','wrong-read-time'].includes(fault));
const base='projects/demo-sa-primary-generation/databases/(default)/documents',root=base+'/users/fixture-durable-resume',g='g-resume',op='op-resume',revision=1,
 target=root+'/primaryGenerationsV1/'+g,control=root+'/primaryControlV1/control',indexName=root+'/primaryMigrationManifestsV1/'+op,anchorName=root+'/primaryMigrationStagingAnchorsV1/'+op,receiptName=root+'/primaryMigrationReceiptsV1/'+op;
const day='2026-12-21',s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),m=fields=>({mapValue:{fields}}),fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==='number'?i(v):s(v)]));
const records=[['data/current',{schemaVersion:i(4)}],['data/settings',{settings:m({schemaVersion:i(4)})}],['employees/e1',{id:s('e1'),name:s('Fixture'),number:s('005'),projectId:s('p1')}],['positions/p',{id:s('p'),name:s('Puesto'),projectId:s('p1')}],['leaders/l',{id:s('l'),name:s('Leader'),projectId:s('p1')}],['projectsV1/p1',{id:s('p1'),name:s('Obra'),status:s('active')}],['projectRegistryV1/default',{canonicalProjectId:s('p1')}],
 ['attendance/'+day,{date:s(day),deviceId:s('fixture-tab'),updatedAt:{timestampValue:'2026-12-21T12:00:00.123456Z'},records:m({['e1-'+day]:m({employeeId:s('e1'),date:s(day),projectId:s('p1'),hoursWorked:i(8),notes:s('ñ🙂'.repeat(12000))})})}]];
const cash=root+'/pettyCash/cash',finance=root+'/payrollClosures/history',names=new Set([control,target,indexName,anchorName,receiptName,cash,finance,...records.flatMap(([p])=>[root+'/'+p,target+'/'+p])]);
const allowed=n=>names.has(n)||(n.startsWith(indexName+'/chunks/')&&/^\d{4}$/.test(n.slice((indexName+'/chunks/').length)));
const collections=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1'];
const mod=n=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',n+'.js')).href;
const stable=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const eq=(a,b)=>assert(stable(a)===stable(b),'fixture document evidence mismatch');
const exact=(o,ks)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.prototype.hasOwnProperty.call(o,k));
const time=x=>{const t=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);assert(t&&!t[1].startsWith('0000-')&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,19)===t[1]);return t[1]+'.'+(t[2]||'').padEnd(9,'0')+'Z';};
const immutable=d=>{assert(d&&time(d.createTime)===time(d.updateTime),'immutable evidence required');};
const w=(name,fields,old)=>({update:{name,fields},currentDocument:old?{updateTime:old.updateTime}:{exists:false}});
const freeze={active:'legacy',activeKind:'legacy',target:g,operation:op,revision,kind:'replace',phase:'staging',hash:'',count:0,result:'pending'},resFields=fields({generation:g,operation:op,revision});
async function req({path,body}){
 if(path===base+':batchGet')assert(body.documents.every(allowed));
 else if(path===base+':commit')assert(body.writes.every(x=>allowed(x.update.name)));
 else if(path===base+':beginTransaction'||path===base+':rollback'){}
 else {assert([root+':runQuery',target+':runQuery'].includes(path));assert(collections.includes(body.structuredQuery.from[0].collectionId));assert(body.readTime);}
 const r=await fetch('http://'+host+'/v1/'+path,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
 const out=await r.json();assert.equal(r.status,200,JSON.stringify(out));
 // Read adapter fault cases only modify fictitious response copies; no database write.
 if(fault&&path===base+':batchGet'&&Array.isArray(out)){
  for(let j=0;j<out.length;j++){const row=out[j],n=row.found?.name;
   if(n&&((fault==='missing-anchor'&&n===anchorName)||(fault==='missing-chunk'&&n===indexName+'/chunks/0000')))out[j]={missing:n,readTime:row.readTime};
   if(n===target&&fault==='wrong-reservation'&&body.readTime)row.found.fields.generation=s('g-contradiction');
   if(n===target+'/attendance/'+day&&fault==='altered-stage'&&body.transaction)row.found.fields.records.mapValue.fields['e1-'+day].mapValue.fields.hoursWorked=i(9);
   if(n===anchorName&&fault==='wrong-read-time'&&body.readTime)row.readTime='2026-12-21T00:00:00.000Z';
  }
 }
 return {status:r.status,server:true,body:out};
}
async function batch(ns,options={}){
 assert(new Set(ns).size===ns.length);
 const r=await req({path:base+':batchGet',body:{documents:ns,...options}}),rows=new Map();assert.equal(r.body.length,ns.length);
 for(const x of r.body){
  const n=x.found?.name??x.missing,t=time(x.readTime);
  assert(ns.includes(n)&&!rows.has(n)&&(!options.readTime||t===time(options.readTime)),'unverified pinned response');
  if(x.found){assert(exact(x,['found','readTime'])&&exact(x.found,['name','fields','createTime','updateTime'])&&time(x.found.createTime)<=time(x.found.updateTime)&&time(x.found.updateTime)<=t,'invalid found document');}
  else assert(exact(x,['missing','readTime'])&&x.missing===n,'absence must be explicit');
  rows.set(n,x);
 }
 return rows;
}
const found=(rows,n)=>rows.get(n)?.found,absent=(rows,n)=>assert.equal(rows.get(n)?.missing,n);
const clock=async()=> (await batch([control])).get(control).readTime;
async function tx(ns,fn){
 let t;try{t=(await req({path:base+':beginTransaction',body:{options:{readWrite:{}}}})).body.transaction;const rows=await batch(ns,{transaction:t}),writes=await fn(rows);if(!writes.length)return false;
 await req({path:base+':commit',body:{writes,transaction:t}});t=null;return true;}finally{if(t)await req({path:base+':rollback',body:{transaction:t}});}
}
(async()=>{
 if(phase==='check'||phase==='check-empty'){
  const rows=await batch([control,receiptName,...records.map(([p])=>target+'/'+p)]);
  assert.equal(found(rows,control).fields.active.stringValue,'legacy');assert.equal(found(rows,control).fields.phase.stringValue,'staging');absent(rows,receiptName);
  const present=records.filter(([p])=>found(rows,target+'/'+p));
  assert.equal(present.length,phase==='check'?2:0);for(const [p,f] of present)eq(found(rows,target+'/'+p).fields,f);
  console.log('PASS legacy pointer retained, no publication receipt, staged documents='+present.length);return;
 }
 const {createPrimarySourceQueryReader}=await import(mod('PrimarySourceQueryReader')),{capturePrimarySource}=await import(mod('PrimarySourceCapture')),
 {readPrimaryGenerationControlAtSnapshot}=await import(mod('PrimaryGenerationControl')),{createInitialPrimaryMigrationManifest,verifySealedPrimaryMigrationManifest}=await import(mod('PrimaryInitialMigrationManifest')),
 {partitionPrimaryMigrationManifest,inspectPrimaryMigrationChunkIndex,reconstructPrimaryMigrationManifest}=await import(mod('PrimaryMigrationManifestChunks')),
 {decodePrimarySourceDocuments}=await import(mod('PrimarySourceDocumentCodec')),{captureVersionedPrimarySourceAtSnapshot}=await import(mod('PrimaryVersionedSourceCapture')),
 {projectVersionedPrimarySource}=await import(mod('PrimarySourceProjection'));
 const capture=(r,t,generation=null)=>capturePrimarySource({root:r,readTime:t,...(generation?{generation}:{}),...createPrimarySourceQueryReader({root:r,readTime:t,request:req,isCurrent:()=>true,generation}),isCurrent:()=>true,pageSize:5});
 const ev=async t=>{const r=found(await batch([target],{readTime:t}),target);eq(r.fields,resFields);return {control:await readPrimaryGenerationControlAtSnapshot({root,readTime:t,request:req,isCurrent:()=>true}),reservation:{document:target,readTime:t,generation:g,operation:op,revision,createTime:r.createTime,updateTime:r.updateTime}};};
 const chunkName=j=>indexName+'/chunks/'+String(j).padStart(4,'0');
 const anchorFor=(manifest,indexDigest)=>fields({generation:g,operation:op,revision,reservationVersion:manifest.reservationVersion,sourceDigest:manifest.sourceDigest,intendedDigest:manifest.intendedDigest,indexDigest,count:manifest.count,sourceReadTime:manifest.sourceReadTime});
 let manifest,initialEvidence,original,anchor,index,pack;
 if(phase==='prepare'||phase==='freeze-only'){
  await req({path:base+':commit',body:{writes:[...records.map(([p,f])=>w(root+'/'+p,f)),w(cash,{amount:i(250)}),w(finance,{fixture:s('history')})]}});
  await tx([control,target],rows=>{absent(rows,control);absent(rows,target);return [w(control,fields(freeze)),w(target,resFields)];});
  if(phase==='freeze-only'){console.log('PASS process exits immediately after durable freeze/reservation, before manifest exists');return;}
 }
 if(phase==='prepare'||phase==='prepare-partial'){
  const t=await clock();
  if(phase==='prepare-partial'){
    const snapshot=await batch([control,target,anchorName,indexName,receiptName],{readTime:t});
    eq(found(snapshot,control).fields,fields(freeze));immutable(found(snapshot,target));eq(found(snapshot,target).fields,resFields);
    absent(snapshot,anchorName);absent(snapshot,indexName);absent(snapshot,receiptName);
  }original=await capture(root,t);initialEvidence=await ev(t);
  manifest=await createInitialPrimaryMigrationManifest({source:original,accountRoot:root,generation:g,operation:op,revision,...initialEvidence});
  pack=await partitionPrimaryMigrationManifest(manifest,{chunkBytes:65536});assert(pack.chunks.length>1);
  await tx([control,target,anchorName,indexName],rows=>{eq(found(rows,control).fields,fields(freeze));eq(found(rows,target).fields,resFields);absent(rows,anchorName);absent(rows,indexName);
   return [w(control,fields({...freeze,hash:manifest.intendedDigest,count:manifest.count}),found(rows,control)),w(anchorName,anchorFor(manifest,pack.indexDigest)),w(indexName,{index:s(JSON.stringify(pack.index)),digest:s(pack.indexDigest)})];});
  const initial=await batch([anchorName,indexName]);const immutableAnchor=found(initial,anchorName),immutableIndex=found(initial,indexName);
  immutable(immutableAnchor);immutable(immutableIndex);assert.equal(time(immutableAnchor.createTime),time(immutableIndex.createTime));
  for(const c of (phase==='prepare-partial'?pack.chunks.slice(0,1):pack.chunks))await tx([control,target,anchorName,indexName,chunkName(c.index)],rows=>{
   eq(found(rows,control).fields,fields({...freeze,hash:manifest.intendedDigest,count:manifest.count}));
   const rr=found(rows,target);eq(rr.fields,resFields);assert.equal(time(rr.createTime),time(initialEvidence.reservation.createTime));assert.equal(time(rr.updateTime),time(initialEvidence.reservation.updateTime));
   eq(found(rows,anchorName),immutableAnchor);eq(found(rows,indexName),immutableIndex);eq(immutableAnchor.fields,anchorFor(manifest,pack.indexDigest));
   eq(immutableIndex.fields,{index:s(JSON.stringify(pack.index)),digest:s(pack.indexDigest)});
   absent(rows,chunkName(c.index));return [w(chunkName(c.index),{index:i(c.index),data:s(c.data)})];});
  if(phase==='prepare-partial'){console.log('PASS fresh process recovered pre-anchor freeze, bound exact original intent, stored only first chunk and exited');return;}
 }
 // Every phase, including subsequent fresh processes, independently reconstructs from persisted anchor and chunks.
 let now=await clock(),snapshot=await batch([control,target,anchorName,indexName],{readTime:now});
 anchor=found(snapshot,anchorName);index=found(snapshot,indexName);immutable(anchor);immutable(index);assert.equal(time(anchor.createTime),time(index.createTime));
 const currentReservation=found(snapshot,target);immutable(currentReservation);eq(currentReservation.fields,resFields);
 const expectedDigest=anchor.fields.indexDigest.stringValue;assert.equal(index.fields.digest.stringValue,expectedDigest);
 const v=await inspectPrimaryMigrationChunkIndex({index:JSON.parse(index.fields.index.stringValue),expectedIndexDigest:expectedDigest});
 if(phase==='resume-chunks'){
  // Recover independently from the frozen original, not from the received
  // partial subset or a new intent. No target doc can be staged before all
  // exact expected chunks are reconstructed.
  const sourceTime=anchor.fields.sourceReadTime.stringValue;
  original=await capture(root,sourceTime);initialEvidence=await ev(sourceTime);
  manifest=await createInitialPrimaryMigrationManifest({source:original,accountRoot:root,generation:g,operation:op,revision,...initialEvidence});
  pack=await partitionPrimaryMigrationManifest(manifest,{chunkBytes:v.index.chunkBytes});
  eq(anchor.fields,anchorFor(manifest,pack.indexDigest));eq(index.fields,{index:s(JSON.stringify(pack.index)),digest:s(pack.indexDigest)});
  assert.equal(pack.indexDigest,expectedDigest);assert.equal((await capture(root,now)).encoded,original.encoded);
  const staging={...freeze,hash:manifest.intendedDigest,count:manifest.count};
  eq(found(snapshot,control).fields,fields(staging));
  let existing=0,missing=0;
  for(const c of pack.chunks){
   const wrote=await tx([control,target,anchorName,indexName,chunkName(c.index)],rows=>{
    eq(found(rows,control).fields,fields(staging));const rr=found(rows,target);eq(rr.fields,resFields);assert.equal(time(rr.createTime),time(initialEvidence.reservation.createTime));assert.equal(time(rr.updateTime),time(initialEvidence.reservation.updateTime));
    eq(found(rows,anchorName),anchor);eq(found(rows,indexName),index);
    const old=found(rows,chunkName(c.index)),expected={index:i(c.index),data:s(c.data)};
    if(old){immutable(old);eq(old.fields,expected);assert(time(old.createTime)>=time(index.createTime));return [];}
    absent(rows,chunkName(c.index));return [w(chunkName(c.index),expected)];
   });if(wrote)missing++;else existing++;
  }
  assert(existing>=1&&missing>=1);console.log('PASS fresh process regenerated exact immutable manifest from pinned legacy source; retained '+existing+' chunk(s), filled '+missing+' missing chunk(s)');
  now=await clock();snapshot=await batch([control,target,anchorName,indexName],{readTime:now});eq(found(snapshot,anchorName),anchor);eq(found(snapshot,indexName),index);
 }
 const chunks=[];for(const d of v.index.descriptors){const rr=found(await batch([chunkName(d.index)],{readTime:now}),chunkName(d.index));immutable(rr);assert(time(rr.createTime)>=time(index.createTime));assert.equal(rr.fields.index.integerValue,String(d.index));chunks.push({index:d.index,data:rr.fields.data.stringValue});}
 const recovered=(await reconstructPrimaryMigrationManifest({index:v.index,chunks,expectedIndexDigest:expectedDigest})).manifest;
 eq(anchor.fields,anchorFor(recovered,expectedDigest));
 original=await capture(root,recovered.sourceReadTime);initialEvidence=await ev(recovered.sourceReadTime);
 manifest=await createInitialPrimaryMigrationManifest({source:original,accountRoot:root,generation:g,operation:op,revision,...initialEvidence});
 eq(recovered,manifest);assert.equal((await capture(root,now)).encoded,original.encoded);
 assert.equal(time(currentReservation.createTime),time(initialEvidence.reservation.createTime));assert.equal(time(currentReservation.updateTime),time(initialEvidence.reservation.updateTime));
 assert(time(anchor.createTime)>time(manifest.sourceReadTime));
 const staging={...freeze,hash:manifest.intendedDigest,count:manifest.count},sealed={...staging,phase:'sealed'},committed={...sealed,active:g,activeKind:'replace',target:'',phase:'idle',result:'committed'};
 eq(found(snapshot,control).fields,fields(phase==='publish'?sealed:staging));
 const guard=(rows,expected)=>{eq(found(rows,control).fields,fields(expected));eq(found(rows,target).fields,resFields);assert.equal(found(rows,target).createTime,initialEvidence.reservation.createTime);assert.equal(found(rows,target).updateTime,initialEvidence.reservation.updateTime);eq(found(rows,anchorName),anchor);eq(found(rows,indexName),index);};
 const docs=decodePrimarySourceDocuments(manifest.intendedDocuments,{root:target,generation:g});
 const keys=[control,target,anchorName,indexName],stage=list=>tx([...keys,...list.map(d=>d.name)],rows=>{guard(rows,staging);return list.flatMap(d=>{const old=found(rows,d.name);if(old){eq(old.fields,d.fields);return [];}absent(rows,d.name);return [w(d.name,d.fields)];});});
 if(phase==='prepare'||phase==='resume-chunks'){await stage(docs.slice(0,2));console.log('PASS process 1 persisted original manifest and only two target documents; exits without publication');return;}
 if(phase==='restage'){
  assert.equal(await stage(docs.slice(0,2)),false);console.log('PASS process 2 reconstructed exact original from durable chunks and resumed without rewriting first two documents');
  for(let j=2;j<docs.length;j+=2)await stage(docs.slice(j,j+2));
  await tx([...keys,...docs.map(d=>d.name)],rows=>{guard(rows,staging);for(const d of docs)eq(found(rows,d.name).fields,d.fields);return [w(control,fields(sealed),found(rows,control))];});
  await assert.rejects(stage(docs.slice(0,2)));console.log('PASS process 2 sealed complete target, no late staging; exits before publication');return;
 }
 const t=await clock(),proof=await verifySealedPrimaryMigrationManifest({manifest,targetCapture:await capture(target,t,g),...await ev(t)});
 assert.equal(proof.matches,true);
 await tx([...keys,receiptName],rows=>{guard(rows,sealed);absent(rows,receiptName);return [w(control,fields(committed),found(rows,control)),{...w(receiptName,fields({generation:g,operation:op,revision,reservationVersion:manifest.reservationVersion,sourceDigest:manifest.sourceDigest,intendedDigest:manifest.intendedDigest,indexDigest:expectedDigest,count:manifest.count})),updateTransforms:[{fieldPath:'committedAt',setToServerValue:'REQUEST_TIME'}]}];});
 const active=await captureVersionedPrimarySourceAtSnapshot({accountRoot:root,readTime:await clock(),request:req,isCurrent:()=>true,pageSize:5}),
 projected=await projectVersionedPrimarySource({source:active,request:req,isCurrent:()=>true,migrationOrigin:'lab-chunked-manifest'});
 assert.equal(projected.records.attendance[0].hoursWorked,8);assert.equal(projected.adoptionAuthorized,false);assert.equal((await capture(root,await clock())).encoded,original.encoded);
 const history=await batch([cash,finance]);eq(found(history,cash).fields,{amount:i(250)});eq(found(history,finance).fields,{fixture:s('history')});
 console.log('PASS process 3 reconstructed sealed evidence, published once, projected exact historical day and kept original source/cash/closure unchanged');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
