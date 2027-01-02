import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import {webcrypto} from 'node:crypto';
import {TextEncoder,TextDecoder} from 'node:util';
import {ReadableStream} from 'node:stream/web';
import {encodePrimarySourceDocuments,decodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {createInitialPrimaryMigrationManifest,verifySealedPrimaryMigrationManifest} from 'actual/services/PrimaryInitialMigrationManifest.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.TextDecoder)globalThis.TextDecoder=TextDecoder;
const accountRoot='projects/demo-sa/databases/(default)/documents/users/fixture',generation='g-migrate',operation='op-migrate',revision=1,targetRoot=accountRoot+'/primaryGenerationsV1/'+generation,
 first='2027-01-01T12:00:00.123000Z',sourceTime='2027-01-01T12:01:00.123456Z',targetTime='2027-01-01T12:02:00.123456Z',day='2026-12-21';
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),d=doubleValue=>({doubleValue}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}});
const doc=(path,fields)=>({name:accountRoot+'/'+path,fields,createTime:first,updateTime:first});
function documents(){
 return [
 doc('data/current',{schemaVersion:i(4)}),doc('data/settings',{settings:m({schemaVersion:i(4),businessName:s('Fixture')})}),
 doc('employees/e1',{id:s('e1'),name:s('Synthetic'),projectId:s('p1'),number:s('005'),loans:a([m({id:s('loan'),amount:i(250),payments:a([m({amount:i(25)})])})])}),
 doc('positions/pos',{id:s('pos'),name:s('Puesto'),projectId:s('p1'),hourlyRate:i(12)}),
 doc('leaders/l',{id:s('l'),name:s('Líder'),projectId:s('p1')}),
 doc('attendance/'+day,{date:s(day),records:m({['e1-'+day]:m({employeeId:s('e1'),date:s(day),projectId:s('p1'),hoursWorked:i(8)})})}),
 doc('projectsV1/p1',{id:s('p1'),name:s('Obra'),status:s('active')}),
 doc('projectRegistryV1/default',{canonicalProjectId:s('p1')})];
}
function capture(docs,root=accountRoot,readTime=sourceTime,versioned=false){
 const coverage={employees:0,positions:0,leaders:0,attendance:0,projectsV1:0,projectAliasesV1:0,'data/current':0,'data/settings':0,'projectRegistryV1/default':0};
 for(const doc of docs){const p=doc.name.slice(root.length+1);coverage[p in coverage?p:p.split('/')[0]]++;}
 return {root,readTime,count:docs.length,coverage,encoded:encodePrimarySourceDocuments(docs,{root,...(versioned?{generation}:{})}),...(versioned?{generation}:{})};
}
function evidence(readTime,phase='staging',hash='',count=0){
 return {control:{document:accountRoot+'/primaryControlV1/control',readTime,exists:true,data:{active:'legacy',activeKind:'legacy',target:generation,operation,revision,kind:'replace',phase,hash,count,result:'pending'}},
  reservation:{document:targetRoot,readTime,generation,operation,revision,createTime:first,updateTime:first}};
}
const prepare=(docs=documents(),extra={})=>createInitialPrimaryMigrationManifest({source:capture(docs),accountRoot,generation,operation,revision,...evidence(sourceTime),...extra});
function targets(manifest){
 return decodePrimarySourceDocuments(manifest.intendedDocuments,{root:targetRoot,generation}).map(doc=>({...doc,createTime:targetTime,updateTime:targetTime}));
}
const verify=(p,docs=targets(p),extra={})=>verifySealedPrimaryMigrationManifest({manifest:p,targetCapture:capture(docs,targetRoot,targetTime,true),...evidence(targetTime,'sealed',p.intendedDigest,p.count),...extra});
test('freeze evidence creates independent intended canonical fields, preserves finance and requires exact sealed readback (metadata may differ)',async()=>{
 const original=documents(),manifest=await prepare(original);
 expect(manifest).toMatchObject({accountRoot,targetRoot,generation,operation,revision,count:8,sourceDigest:expect.stringMatching(/^[a-f0-9]{64}$/),intendedDigest:expect.stringMatching(/^[a-f0-9]{64}$/)});
 const staged=decodePrimarySourceDocuments(manifest.intendedDocuments,{root:targetRoot,generation});
 expect(staged.find(x=>x.name.endsWith('/employees/e1')).fields.loans).toEqual(original[2].fields.loans);
 expect(staged.every(x=>!x.createTime&&!x.updateTime)).toBe(true);
 expect(await verify(manifest)).toMatchObject({matches:true,digest:manifest.intendedDigest,publicationAuthorized:false,writeAuthorized:false});
 expect(Object.isFrozen(manifest.coverage)).toBe(true);
});
test.each([
 docs=>docs.splice(2,1),
 docs=>docs.push({...docs[2],name:targetRoot+'/employees/extra'}),
 docs=>{const pos=docs.find(x=>x.name.endsWith('/positions/pos'));pos.fields.hourlyRate=d(12);},
 docs=>{const employee=docs.find(x=>x.name.endsWith('/employees/e1'));employee.fields.loans=a([]);}
])('missing, extra or changed intended typed fields cannot publish even if logical value/count looks same %#',async change=>{
 const manifest=await prepare(),docs=targets(manifest);change(docs);
 expect(await verify(manifest,docs)).toMatchObject({matches:false,publicationAuthorized:false,writeAuthorized:false});
});
test.each([
 ev=>{ev.control.data.phase='staging';},
 ev=>{ev.control.data.operation='op-other';},
 ev=>{ev.control.data.hash='b'.repeat(64);},
 ev=>{ev.control.data.count++;},
 ev=>{ev.reservation.generation='g-other';},
 ev=>{ev.reservation.updateTime=targetTime;}
])('sealed control/reservation/expected manifest must match at actual read time %#',async change=>{
 const p=await prepare(),ev=evidence(targetTime,'sealed',p.intendedDigest,p.count);change(ev);
 expect(await verify(p,targets(p),ev)).toMatchObject({matches:false,publicationAuthorized:false});
});
test.each([
 list=>{list[0].fields.employees=a([]);},
 list=>{list[0].fields.schemaVersion=i(3);},
 list=>{list[5].fields.deviceId=s('legacy metadata needs explicit policy');},
 list=>{list[5].fields.records=m({['e1_'+day]:m({employeeId:s('e1'),date:s(day),projectId:s('p1'),hoursWorked:i(8)})});},
 list=>{list.splice(7,1);},
 list=>{list[2].updateTime=targetTime;}
])('unknown legacy normalization, incomplete coverage or later timestamp is explicitly held %#',async change=>{
 const list=documents();change(list);await expect(prepare(list)).rejects.toThrow();
});
test('frozen initial control must match exact reservation and no publication has occurred',async()=>{
 const ev=evidence(sourceTime);ev.control.data.active=generation;
 await expect(prepare(documents(),ev)).rejects.toThrow();
});
test('manifest tamper cannot turn a received subset into its own intended source',async()=>{
 const original=await prepare(),docs=targets(original);docs.splice(2,1);
 expect(await verify({...original,count:original.count-1,coverage:{...original.coverage,employees:0}},docs)).toMatchObject({matches:false});
 expect(await verify({...original,intendedDigest:'f'.repeat(64)})).toMatchObject({matches:false});
});
test('a later physical reservation with the same identifiers cannot satisfy the original immutable manifest',async()=>{
 const p=await prepare(),ev=evidence(targetTime,'sealed',p.intendedDigest,p.count);
 ev.reservation.createTime='2027-01-01T12:01:30.000000Z';ev.reservation.updateTime=ev.reservation.createTime;
 expect(await verify(p,targets(p),ev)).toMatchObject({matches:false,publicationAuthorized:false});
});
test('real legacy SA daily header preserves timestamp and device identifier exactly during migration',async()=>{
 const original=documents(),attendance=original.find(d=>d.name.endsWith('/'+day));
 attendance.fields.updatedAt={timestampValue:first};attendance.fields.deviceId=s('asistencia-erlin-do_fixture-tab');
 const manifest=await prepare(original),target=targets(manifest).find(d=>d.name.endsWith('/'+day));
 expect(target.fields).toEqual(attendance.fields);
 expect(await verify(manifest)).toMatchObject({matches:true,publicationAuthorized:false});
});
test.each([
 f=>{delete f.deviceId;},f=>{delete f.updatedAt;},f=>{f.updatedAt=s(first);},
 f=>{f.updatedAt={timestampValue:targetTime};},f=>{f.deviceId=s('');},
 f=>{f.extra=s('retain for manual review');}
])('partial, contradictory, or unknown legacy day metadata is held without conversion %#',async change=>{
 const original=documents(),attendance=original.find(d=>d.name.endsWith('/'+day));
 attendance.fields.updatedAt={timestampValue:first};attendance.fields.deviceId=s('fixture-tab');change(attendance.fields);
 await expect(prepare(original)).rejects.toThrow();
});

const migrationCreated='2027-01-01T12:01:10.000000Z',stagedAt='2027-01-01T12:01:20.000000Z',committedAt='2027-01-01T12:01:30.000000Z';
async function migratedFixture(note='',minimal=false,modelReady=false){
 const original=documents(),legacyDay=original.find(x=>x.name.endsWith('/'+day));
 if(!minimal){legacyDay.fields.updatedAt={timestampValue:first};legacyDay.fields.deviceId=s('fixture-tab');}
 if(note)legacyDay.fields.records.mapValue.fields['e1-'+day].mapValue.fields.notes=s(note);
 if(modelReady){
  const emp=original.find(x=>x.name.endsWith('/employees/e1')).fields;emp.loans=a([]);emp.updatedAt=i(100);emp.hireDate=s('2026-12-01');emp.createdDate=s('2026-12-01T00:00:00Z');
  const pos=original.find(x=>x.name.endsWith('/positions/pos')).fields;pos.updatedAt=i(100);
  const leader=original.find(x=>x.name.endsWith('/leaders/l')).fields;leader.updatedAt=i(100);leader.createdDate=s('2026-12-01T00:00:00Z');leader.number=s('01');
  const row=legacyDay.fields.records.mapValue.fields['e1-'+day].mapValue.fields;row.present={booleanValue:true};row.overtimeHours=i(0);row.updatedAt=i(120);
 }
 const manifest=await prepare(original),rawDocs=targets(manifest).map(x=>({...x,createTime:stagedAt,updateTime:stagedAt}));
 const active={active:generation,activeKind:'replace',target:'',operation,revision,kind:'replace',phase:'idle',hash:manifest.intendedDigest,count:manifest.count,result:'committed'};
 const source={...capture(rawDocs,targetRoot,targetTime,true),accountRoot,sourceKind:'versioned',generationControl:{document:accountRoot+'/primaryControlV1/control',readTime:targetTime,exists:true,data:active},
 reservation:evidence(targetTime).reservation,writeAuthorized:false,adoptionAuthorized:false};
 const manifestDoc={name:accountRoot+'/primaryMigrationManifestsV1/'+operation,createTime:migrationCreated,updateTime:migrationCreated,fields:{canonical:s(JSON.stringify(manifest))}};
 const controlDoc={name:accountRoot+'/primaryControlV1/control',createTime:first,updateTime:committedAt,fields:Object.fromEntries(Object.entries(active).map(([k,v])=>[k,typeof v==='number'?i(v):s(v)]))};
 const state={source,manifestDoc,controlDoc,rawDocs};
 const request=jest.fn(async({body})=>{
  const name=body.documents[0],found=name===state.manifestDoc.name?state.manifestDoc:name===state.controlDoc.name?state.controlDoc:null;
  return {status:200,server:true,body:[found?{found,readTime:body.readTime}:{missing:name,readTime:body.readTime}]};
 });
 return {...state,request};
}
async function projectMigrated(f,enabled=true){
 const {projectVersionedPrimarySource}=await import('actual/services/PrimarySourceProjection.js');
 return projectVersionedPrimarySource({source:f.source,request:f.request,isCurrent:()=>true,...(enabled?{migrationOrigin:'lab-single-manifest'}:{})});
}
test('explicit lab projection verifies physically immutable manifest and committed control at the source instant; ordinary projection remains held',async()=>{
 const f=await migratedFixture();await expect(projectMigrated(f,false)).rejects.toThrow();
 const result=await projectMigrated(f);
 expect(result.records.attendance).toMatchObject([{employeeId:'e1',hoursWorked:8}]);
 expect(result.source.initialMigrationEvidence).toMatchObject({kind:'lab-initial-migration-origin-v1',days:[{name:targetRoot+'/attendance/'+day}],adoptionAuthorized:false,writeAuthorized:false});
 expect(result.adoptionAuthorized).toBe(false);
});
test.each([
 f=>{f.manifestDoc.updateTime=stagedAt;},
 f=>{f.manifestDoc.name=f.manifestDoc.name+'-missing';},
 f=>{f.source.reservation.createTime='2027-01-01T12:00:30.000000Z';f.source.reservation.updateTime=f.source.reservation.createTime;},
 f=>{f.controlDoc.updateTime=migrationCreated;},
 f=>{f.controlDoc.fields.hash=s('e'.repeat(64));},
 f=>{f.manifestDoc.fields.canonical=s('not JSON');},
 f=>{const doc=f.rawDocs.find(x=>x.name.endsWith('/'+day));doc.fields.records.mapValue.fields['e1-'+day].mapValue.fields.hoursWorked=i(9);},
 f=>{const doc=f.rawDocs.find(x=>x.name.endsWith('/'+day));doc.updateTime=committedAt;},
 f=>{const doc=f.rawDocs.find(x=>x.name.endsWith('/'+day));doc.createTime=targetTime;doc.updateTime=targetTime;},
 f=>{const doc=f.rawDocs.find(x=>x.name.endsWith('/'+day));doc.fields.updatedAt=s(first);}
])('modified manifest, mismatching control, changed or late unmarked day cannot project %#',async change=>{
 const f=await migratedFixture();change(f);f.source.encoded=encodePrimarySourceDocuments(f.rawDocs,{root:targetRoot,generation});
 await expect(projectMigrated(f)).rejects.toThrow();
});

async function chunkedOriginFixture(minimal=false,modelReady=false){
 const f=await migratedFixture('ñ🙂'.repeat(12000),minimal,modelReady);
 const {partitionPrimaryMigrationManifest}=await import('actual/services/PrimaryMigrationManifestChunks.js');
 const manifest=JSON.parse(f.manifestDoc.fields.canonical.stringValue),p=await partitionPrimaryMigrationManifest(manifest,{chunkBytes:65536});
 f.manifestDoc.fields={index:s(JSON.stringify(p.index)),digest:s(p.indexDigest)};
 const receipt={name:accountRoot+'/primaryMigrationReceiptsV1/'+operation,createTime:committedAt,updateTime:committedAt,fields:{
  generation:s(generation),operation:s(operation),revision:i(revision),reservationVersion:s(manifest.reservationVersion),sourceDigest:s(manifest.sourceDigest),
  intendedDigest:s(manifest.intendedDigest),indexDigest:s(p.indexDigest),count:i(manifest.count),committedAt:{timestampValue:'2027-01-01T12:01:29.999000Z'}}};
 const chunks=p.chunks.map(c=>({name:f.manifestDoc.name+'/chunks/'+String(c.index).padStart(4,'0'),createTime:'2027-01-01T12:01:11.000000Z',updateTime:'2027-01-01T12:01:11.000000Z',
  fields:{index:i(c.index),data:s(c.data)}}));
 const docs=[f.manifestDoc,f.controlDoc,receipt,...chunks];
 f.request=jest.fn(async({body})=>{const found=docs.find(d=>d.name===body.documents[0]);return {status:200,server:true,body:[found?{found,readTime:body.readTime}:{missing:body.documents[0],readTime:body.readTime}]}});
 return {...f,receipt,chunks,docs};
}
async function projectChunked(f){
 const {projectVersionedPrimarySource}=await import('actual/services/PrimarySourceProjection.js');
 return projectVersionedPrimarySource({source:f.source,request:f.request,isCurrent:()=>true,migrationOrigin:'lab-chunked-manifest'});
}
test('read-only chunk origin requires atomic committed receipt and reconstructs a multi-part intended manifest',async()=>{
 const f=await chunkedOriginFixture(),result=await projectChunked(f);
 expect(f.chunks.length).toBeGreaterThan(1);
 expect(result.records.attendance[0].notes).toBe('ñ🙂'.repeat(12000));
 expect(result.source.initialMigrationEvidence.chunkProof).toMatchObject({chunkCount:f.chunks.length,receiptName:f.receipt.name,indexDigest:f.receipt.fields.indexDigest.stringValue});
 expect(result.adoptionAuthorized).toBe(false);
});
test.each([
 f=>{f.docs.splice(f.docs.indexOf(f.receipt),1);},
 f=>{f.receipt.createTime=stagedAt;},
 f=>{f.receipt.fields.indexDigest=s('d'.repeat(64));},
 f=>{f.receipt.fields.committedAt={timestampValue:targetTime};},
 f=>{f.receipt.fields.committedAt={timestampValue:first};},
 f=>{f.manifestDoc.fields.digest=s('e'.repeat(64));},
 f=>{f.docs.splice(f.docs.indexOf(f.chunks[0]),1);},
 f=>{const d=f.chunks[0].fields.data;d.stringValue=(d.stringValue[0]==='A'?'B':'A')+d.stringValue.slice(1);},
 f=>{f.chunks[0].updateTime=stagedAt;},
 f=>{f.chunks[0].createTime='2027-01-01T12:01:25.000000Z';f.chunks[0].updateTime=f.chunks[0].createTime;}
])('missing, inconsistent, corrupted or late chunk receipt evidence holds whole projection %#',async change=>{
 const f=await chunkedOriginFixture();change(f);
 await expect(projectChunked(f)).rejects.toThrow();
});

const proofPlan=result=>({prepared:{employees:result.records.employees,positions:result.records.positions,leaders:result.records.leaders,
 attendance:Object.fromEntries(result.records.attendance.map(x=>[x.key,x])),settings:result.records.settings[0]},
 catalog:result.catalog,tombstoneIds:result.tombstoneIds,mirrorEntityShadows:result.mirrorEntityShadows});
const identity={revision:'local-revision',localCommitId:'local-op'},payload='a'.repeat(64),cacheText='["p1",[]]';
async function buildV4(result){
 const {createMigratedVersionedProofForLab}=await import('actual/services/PrimaryVersionedSourceProof.js');
 return createMigratedVersionedProofForLab({source:result.source,plan:proofPlan(result),cacheText,uid:'fixture'});
}
test.each([false,true])('migration-specific v4 binds all unmarked historical origin including minimal shape %#',async minimal=>{
 const f=await chunkedOriginFixture(minimal),result=await projectChunked(f),proof=await buildV4(result);
 const v=await import('actual/services/PrimaryVersionedSourceProof.js');
 expect(proof).toMatchObject({proofVersion:4,migrationEvidenceCount:1,receiptCount:0,migrationIndexDigest:f.receipt.fields.indexDigest.stringValue});
 expect(v.validVersionedSourceProof(proof,'fixture',{bound:false})).toBe(false);
 expect(v.validMigratedVersionedProofForLab(proof,'fixture',{bound:false})).toBe(true);
 expect(()=>v.versionedSourceMarker(proof,'fixture')).toThrow();
 const bound=await v.bindMigratedVersionedProofForLab(proof,payload,'fixture',identity);
 expect(await v.verifyMigratedVersionedProofBindingForLab(bound,payload,'fixture',accountRoot,identity)).toBe(true);
 expect(await v.verifyMigratedVersionedProofBindingForLab(bound,'b'.repeat(64),'fixture',accountRoot,identity)).toBe(false);
 expect(await v.verifyMigratedVersionedProofBindingForLab(bound,payload,'fixture',accountRoot,{...identity,localCommitId:'different'})).toBe(false);
 expect(await v.verifyMigratedVersionedProofBindingForLab({...bound,migrationEvidenceDigest:'c'.repeat(64)},payload,'fixture',accountRoot,identity)).toBe(false);
 expect(await v.verifyVersionedSourceProofBinding(bound,payload,'fixture',accountRoot,identity)).toBe(false);
});
test.each([
 x=>{x.initialMigrationEvidence.days=[];},
 x=>{x.initialMigrationEvidence.days[0].fieldDigest='f'.repeat(64);},
 x=>{x.initialMigrationEvidence.days[0].createTime=targetTime;},
 x=>{x.initialMigrationEvidence.chunkProof.indexDigest='f'.repeat(64);},
 x=>{x.initialMigrationEvidence.chunkProof.receiptUpdateTime=targetTime;},
 x=>{x.initialMigrationEvidence.manifestReadyTime=targetTime;},
 x=>{x.initialMigrationEvidence.manifestName+='-other';}
])('v4 refuses missing/contradictory origin proof %#',async change=>{
 const result=await projectChunked(await chunkedOriginFixture()),source=JSON.parse(JSON.stringify(result.source));change(source);
 await expect(buildV4({...result,source})).rejects.toThrow();
});
test('migration-aware proof distinguishes marked day receipt from original untouched day evidence',async()=>{
 const f=await chunkedOriginFixture(),newDay='2026-12-22',newTime='2027-01-01T12:01:45.000000Z',intentId='intent-new-day',hash='d'.repeat(64);
 const newer={name:targetRoot+'/attendance/'+newDay,createTime:newTime,updateTime:newTime,fields:{date:s(newDay),records:m({['e1-'+newDay]:m({employeeId:s('e1'),date:s(newDay),projectId:s('p1'),hoursWorked:i(9)})}),deviceId:s('fixture-new'),updatedAt:{timestampValue:newTime},_primaryIntent:m({intentId:s(intentId),generation:s(generation),revision:i(revision),operation:s(operation),payloadDigest:s(hash)})}};
 const receipt={name:accountRoot+'/primaryIntentReceiptsV1/'+intentId,createTime:newTime,updateTime:newTime,fields:{intentId:s(intentId),kind:s('daily'),date:s(newDay),generation:s(generation),revision:i(revision),operation:s(operation),payloadDigest:s(hash),committedAt:{timestampValue:newTime}}};
 f.rawDocs.push(newer);f.docs.push(receipt);f.source.count++;f.source.coverage.attendance++;f.source.encoded=encodePrimarySourceDocuments(f.rawDocs,{root:targetRoot,generation});
 const result=await projectChunked(f),proof=await buildV4(result);
 expect(result.records.attendance.length).toBe(2);expect(proof).toMatchObject({migrationEvidenceCount:1,receiptCount:1});
});
test('new unmarked minimal day without original source proof is held',async()=>{
 const f=await chunkedOriginFixture(),newDay='2026-12-22',newTime='2027-01-01T12:01:45.000000Z';
 f.rawDocs.push({name:targetRoot+'/attendance/'+newDay,createTime:newTime,updateTime:newTime,fields:{date:s(newDay),records:m({})}});
 f.source.count++;f.source.coverage.attendance++;f.source.encoded=encodePrimarySourceDocuments(f.rawDocs,{root:targetRoot,generation});
 await expect(projectChunked(f)).rejects.toThrow();
});

async function migrationTransport(modelReady=false){
 const f=await chunkedOriginFixture(false,modelReady),map=new Map([...f.rawDocs,...f.docs,{name:targetRoot,createTime:first,updateTime:first,fields:{generation:s(generation),operation:s(operation),revision:i(revision)}}].map(d=>[d.name,d]));
 const user={uid:'fixture',getIdToken:async()=> 'synthetic-token-only'};let current=user,validOwner=true,validRead=true;
 const fetcher=jest.fn(async(url,options)=>{
  expect(url.startsWith('https://firestore.googleapis.com/v1/projects/demo-sa/databases/(default)/documents')).toBe(true);
  expect(options.headers.Authorization).toBe('Bearer synthetic-token-only');
  const p=url.slice('https://firestore.googleapis.com/v1/'.length),body=JSON.parse(options.body);let rows;
  if(p.endsWith(':batchGet'))rows=body.documents.map(name=>map.has(name)?{found:map.get(name),readTime:targetTime}:{missing:name,readTime:targetTime});
  else{const q=body.structuredQuery,prefix=targetRoot+'/'+q.from[0].collectionId+'/',cursor=q.startAt?.values?.[0]?.referenceValue??'';
   rows=[...map.values()].filter(d=>d.name.startsWith(prefix)&&d.name>cursor).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).slice(0,q.limit).map(document=>({document,readTime:targetTime}));
   if(!rows.length)rows=[{readTime:targetTime}];}
  const bytes=new Uint8Array(new TextEncoder().encode(JSON.stringify(rows)));
  return {status:200,ok:true,redirected:false,headers:{get:()=>null},body:new ReadableStream({start(c){c.enqueue(bytes);c.close();}})};
 });
 return {f,map,fetcher,getUser:()=>current,isIdentityCurrent:()=>validOwner,isReadCurrent:()=>validRead,switchUser:()=>{current={...user};},revokeOwner:()=>{validOwner=false;},revokeRead:()=>{validRead=false;}};
}
const owner={ownerUid:'fixture',revision:'fixture-local-revision'};
async function privateCapture(f,extra={}){
 const {captureMigratedCoherentPrimaryPlanForLab}=await import('actual/services/PrimaryCoherentSourcePlan.js');
 return captureMigratedCoherentPrimaryPlanForLab({projectId:'demo-sa',identity:owner,getUser:f.getUser,isIdentityCurrent:f.isIdentityCurrent,isReadCurrent:f.isReadCurrent,fetcher:f.fetcher,readLimits:{pageSize:5},...extra});
}
test('private migrated handle is minted only by explicit pinned bounded source, isolated from ordinary v3/legacy handle and single-use',async()=>{
 localStorage.clear();localStorage.setItem('asistencia_canonical_fixture','p1');const f=await migrationTransport();
 const handle=await privateCapture(f),p=await import('actual/services/PrimaryCoherentSourcePlan.js'),entry=p.readMigratedCoherentPrimaryPlanForLab(handle,owner);
 expect(entry.plan).toMatchObject({proof:{proofVersion:4,migrationEvidenceCount:1},writeAuthorized:false,adoptionAuthorized:false});
 expect(Object.isFrozen(entry.plan.prepared.attendance['e1-'+day])).toBe(true);
 expect(()=>p.readCoherentPrimaryPlan(handle,owner)).toThrow();expect(()=>p.readVersionedCoherentPrimaryPlan(handle,owner)).toThrow();
 expect(()=>p.readMigratedCoherentPrimaryPlanForLab({},owner)).toThrow();
 expect(()=>p.readMigratedCoherentPrimaryPlanForLab(handle,{...owner,revision:'wrong'})).toThrow();
 const accesses=f.fetcher.mock.calls.filter(([url])=>url.endsWith(':batchGet')).flatMap(([,options])=>JSON.parse(options.body).documents);
 expect(accesses).toContain(f.f.receipt.name);expect(accesses).toContain(f.f.chunks[0].name);
 expect(accesses.every(x=>x.startsWith(accountRoot+'/'))).toBe(true);
 expect(p.readMigratedCoherentPrimaryPlanForLab(handle,owner,{consume:true})).toBe(entry);
 expect(()=>p.readMigratedCoherentPrimaryPlanForLab(handle,owner)).toThrow();
});
test('missing migration receipt holds explicit route, ordinary v3 does not read manifest paths when four-field legacy day is held',async()=>{
 localStorage.clear();const f=await migrationTransport();f.map.delete(f.f.receipt.name);
 await expect(privateCapture(f)).rejects.toThrow();
 const normal=await migrationTransport(),p=await import('actual/services/PrimaryCoherentSourcePlan.js');
 await expect(p.captureVersionedCoherentPrimaryPlan({projectId:'demo-sa',identity:owner,getUser:normal.getUser,isIdentityCurrent:normal.isIdentityCurrent,isReadCurrent:normal.isReadCurrent,fetcher:normal.fetcher})).rejects.toThrow();
 const names=normal.fetcher.mock.calls.filter(([url])=>url.endsWith(':batchGet')).flatMap(([,o])=>JSON.parse(o.body).documents);
 expect(names.some(x=>x.includes('/primaryMigration'))).toBe(false);
});
test('identity, cached worksite and read scope changes revoke migration handle; no caller-supplied route or over-budget read',async()=>{
 localStorage.clear();localStorage.setItem('asistencia_canonical_fixture','p1');
 const p=await import('actual/services/PrimaryCoherentSourcePlan.js'),f=await migrationTransport(),handle=await privateCapture(f);
 localStorage.setItem('asistencia_canonical_fixture','different');expect(()=>p.readMigratedCoherentPrimaryPlanForLab(handle,owner)).toThrow();
 localStorage.setItem('asistencia_canonical_fixture','p1');expect(()=>p.readMigratedCoherentPrimaryPlanForLab(handle,owner)).toThrow();
 const o=await migrationTransport(),h=await privateCapture(o);o.switchUser();expect(()=>p.readMigratedCoherentPrimaryPlanForLab(h,owner)).toThrow();
 const x=await migrationTransport(),origin=x.fetcher.getMockImplementation();x.fetcher.mockImplementation(async(...args)=>{const r=await origin(...args);x.revokeRead();return r;});
 await expect(privateCapture(x)).rejects.toThrow();
 const q=await migrationTransport();await expect(privateCapture(q,{readLimits:{migrationOrigin:'other'}})).rejects.toThrow();expect(q.fetcher).not.toHaveBeenCalled();
 await expect(privateCapture(q,{readLimits:{maxWireBytes:128}})).rejects.toThrow();
});

async function localMigrationReceipt(){
 const result=await projectChunked(await chunkedOriginFixture()),p=await buildV4(result),v=await import('actual/services/PrimaryVersionedSourceProof.js');
 const bound=await v.bindMigratedVersionedProofForLab(p,payload,'fixture',identity),marker=v.migratedSourceMarkerForLab(bound,'fixture',{bound:true});
 const previousToken=null,preparationDigest=await v.migratedPreparationDigestForLab('b'.repeat(64),previousToken,marker);
 const context={uid:'fixture',owner:'fixture',revision:identity.revision,localCommitId:identity.localCommitId,preparationDigest,sourceRequired:true,sourcePreviousReadyToken:previousToken,...marker};
 const replacementToken=JSON.stringify({reason:'cloud-download-preparing',downloadContext:context,cloudDownloadRevision:null}),sealedRevision='fixture-revision-2';
 const local={key:'primaryCloudLocalCommitReceiptV1',status:'local-committed',ownerUid:'fixture',revision:identity.revision,replacementToken,localCommitId:identity.localCommitId,
 payloadDigest:payload,sourceProof:bound,counts:{employees:1,positions:1,leaders:1,attendance:1}};
 const sealed={...local,status:'ready-to-publish',sealedRevision,sealedToken:JSON.stringify({reason:'cloud-download-in-progress',cloudDownloadRevision:sealedRevision,downloadContext:context})};
 const published={...sealed,status:'published',publishedToken:JSON.stringify({reason:'full-replace',atomicCommitId:identity.localCommitId,cloudDownloadRevision:sealedRevision,versionedSource:marker})};
 return {v,marker,local,sealed,published};
}
test('migration-aware marker and durable receipt evidence bind all three lifecycle stages without authorizing adoption',async()=>{
 const {v,marker,local,sealed,published}=await localMigrationReceipt();
 for(const r of [local,sealed,published]){
  expect(v.validMigratedLocalReceiptShapeForLab(r)).toBe(true);
  expect(v.validVersionedLocalReceiptShape(r)).toBe(false);
  expect(await v.verifyMigratedLocalReceiptEvidenceForLab(r,{ownerUid:'fixture',ownerRevision:identity.revision,expectedRoot:accountRoot})).toEqual({verified:true,adoptionAuthorized:false,writeAuthorized:false});
  expect(await v.verifyMigratedLocalReceiptEvidenceForLab(r,{ownerUid:'other',ownerRevision:identity.revision,expectedRoot:accountRoot})).toMatchObject({verified:false});
 }
 expect(v.readVersionedSourceMarker(JSON.parse(local.replacementToken).downloadContext)).toBeNull();
 expect(v.migratedPublishedMarkerMatchesForLab(published,published.publishedToken)).toBe(true);
 expect(await v.migratedPreparationDigestForLab('b'.repeat(64),null,marker)).not.toBe(await v.migratedPreparationDigestForLab('b'.repeat(64),'previous-ready',marker));
 const {classifyPrimaryCommitStartup}=await import('actual/services/PrimaryReceiptStartup.js');
 expect(classifyPrimaryCommitStartup({receipt:published,marker:published.publishedToken,revision:published.sealedRevision,ownerUid:'fixture',ownerRevision:identity.revision})).toMatchObject({blocked:true});
});
test.each([
 r=>{const t=JSON.parse(r.replacementToken);t.downloadContext.sourceMigrationEvidenceDigest='c'.repeat(64);r.replacementToken=JSON.stringify(t);},
 r=>{const t=JSON.parse(r.sealedToken);t.downloadContext.sourceMigrationIndexDigest='c'.repeat(64);r.sealedToken=JSON.stringify(t);},
 r=>{const t=JSON.parse(r.publishedToken);t.versionedSource.sourceMigrationReceiptUpdateTime=targetTime;r.publishedToken=JSON.stringify(t);},
 r=>{r.localCommitId='other';},
 r=>{const t=JSON.parse(r.publishedToken);t.versionedSource.sourceKind='versioned';r.publishedToken=JSON.stringify(t);}
])('mixed or modified migrated local token/marker must be held %#',async mutate=>{
 const {v,published}=await localMigrationReceipt(),copy=JSON.parse(JSON.stringify(published));mutate(copy);
 expect(v.validMigratedLocalReceiptShapeForLab(copy)).toBe(false);
 expect(await v.verifyMigratedLocalReceiptEvidenceForLab(copy,{ownerUid:'fixture',ownerRevision:identity.revision,expectedRoot:accountRoot})).toMatchObject({verified:false});
});
test('migration marker remnants or a changed kind cannot be interpreted as ordinary v3 or legacy',async()=>{
 const {v,marker}=await localMigrationReceipt();
 expect(v.hasVersionedSourceMarker({sourceMigrationEvidenceDigest:marker.sourceMigrationEvidenceDigest})).toBe(true);
 expect(v.readVersionedSourceMarker({...marker,sourceKind:'versioned',sourceRequired:true})).toBeNull();
});

async function withMigratedLocalFixture(fn){
 const {IndexedDBService}=await import('actual/services/IndexedDBService.js');
 const own=await import('actual/services/LocalDataOwner.js'),cross=await import('actual/services/CrossTabDatasetGuard.js'),c=await import('actual/services/PrimaryCloudLocalCommit.js');
 if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
 localStorage.clear();cross.setPrimaryCommitStartupHold(null);own.claimLocalOwnership('fixture');
 const identity={ownerUid:'fixture',revision:own.getLocalOwnerRevision()};
 localStorage.setItem('asistencia_canonical_fixture','p1');const scope={enabled:true,projectId:'p1',defaultProjectId:'p1'};
 const guard=()=>own.getLocalOwnerUid()===identity.ownerUid&&own.getLocalOwnerRevision()===identity.revision;
 let db=new IndexedDBService('migrated-v4-fixture-'+Math.random());await db.init();
 try{
  await db.update('employees',{id:'e1',number:'005',name:'Synthetic',projectId:'p1',updatedAt:100,hireDate:'2026-12-01',createdDate:'2026-12-01T00:00:00Z',loans:[]});
  await db.update('positions',{id:'pos',name:'Puesto',projectId:'p1',updatedAt:100,hourlyRate:12});
  await db.update('leaders',{id:'l',name:'Líder',number:'01',projectId:'p1',updatedAt:100,createdDate:'2026-12-01T00:00:00Z'});
  await db.update('projects',{id:'p1',name:'Obra',status:'active'});
  await db.update('attendance',{key:'e1-'+day,employeeId:'e1',date:day,projectId:'p1',hoursWorked:5,overtimeHours:0,present:true,updatedAt:100});
  await db.update('settings',{key:'app',schemaVersion:4,businessName:'Prior'});await db.update('settings',{key:'independent',value:9});
  await db.update('pettyCashMovements',{id:'cash',amount:250});await db.update('payrollClosures',{id:'closure',periodKey:'fixture',closedAt:123});
  const src=async()=>privateCapture(await migrationTransport(true),{identity,isIdentityCurrent:guard,isReadCurrent:guard});
  const baseline=()=>c.captureLocalCloudDownload({db:db.db,identity,isCurrent:guard});
  const prep=async()=>{
   const sourcePlan=await src(),plan=await baseline();
   c.preflightMigratedLocalCloudDownloadForLab({plan,sourcePlan,entityScope:scope,isCurrent:guard});
   const previousToken=cross.readDatasetReplacement(),proof=await c.createMigratedPrimaryPreparationProofForLab({plan,sourcePlan,localCommitId:'local-migrated-op',previousToken,isCurrent:guard,sourceRoot:accountRoot});
   const context={uid:'fixture',owner:'fixture',revision:identity.revision,sourceRequired:true,localCommitId:proof.localCommitId,preparationDigest:proof.digest,sourcePreviousReadyToken:proof.previousReadyToken,...proof.versionedContext};
   return {plan,sourcePlan,previousToken,context};
  };
  const fence=(p,context=p.context)=>{let token;expect(cross.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:p.previousToken,downloadContext:context,onPublished:v=>token=v})).toBe(true);return token;};
  const commit=(p,token,fn=c.commitMigratedLocalCloudDownloadForLab)=>fn({plan:p.plan,sourcePlan:p.sourcePlan,entityScope:scope,cloudDownloadToken:token,isCurrent:()=>guard()&&cross.readDatasetReplacement()===token});
  const receipt=()=>db.get('settings',c.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
  await fn({get db(){return db;},identity,scope,guard,c,cross,src,baseline,prep,fence,commit,receipt,reopen:async()=>{const name=db.dbName;db.db.close();db=new IndexedDBService(name);await db.init();}});
 }finally{db.db.close();cross.setPrimaryCommitStartupHold(null);own.clearLocalOwnership();localStorage.clear();}
}
test('explicit migrated v4 first local transaction commits rows+durable receipt atomically and ordinary routes remain held',async()=>{
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p),result=await f.commit(p,token);
  expect(result).toMatchObject({ok:true,committed:true,receipt:{status:'local-committed',sourceProof:{proofVersion:4,migrationEvidenceCount:1}}});
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:8});
  expect(await f.db.get('pettyCashMovements','cash')).toMatchObject({amount:250});expect(await f.db.get('payrollClosures','closure')).toMatchObject({periodKey:'fixture'});
  expect(await f.db.get('settings','independent')).toEqual({key:'independent',value:9});
  expect(await f.db.getAll('mainSyncOutbox')).toEqual([]);expect(await f.db.getAll('sync_queue')).toEqual([]);
  await f.reopen();const opts={db:f.db.db,identity:f.identity,cloudDownloadToken:token,isCurrent:f.guard,sourceRoot:accountRoot};
  expect(await f.c.verifyMigratedLocalCloudCommitForLab(opts)).toMatchObject({verified:true,snapshotOnly:true,adoptionAuthorized:false});
  expect(await f.c.verifyLocalCloudCommit(opts)).toMatchObject({verified:false});
  expect(await f.c.sealVersionedLocalCloudCommit(opts)).toMatchObject({ok:false});
  const {classifyPrimaryCommitStartup}=await import('actual/services/PrimaryReceiptStartup.js');
  expect(classifyPrimaryCommitStartup({receipt:await f.receipt(),marker:token,revision:null,ownerUid:'fixture',ownerRevision:f.identity.revision})).toMatchObject({blocked:true});
  expect(f.cross.readDatasetReplacement()).toBe(token);
 });
});
test('v4 local transaction refuses modified migration marker or late baseline data without replacing anything',async()=>{
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p,{...p.context,sourceMigrationEvidenceDigest:'f'.repeat(64)});
  expect((await f.commit(p,token)).ok).toBe(false);
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:5});expect(await f.receipt()).toBeFalsy();
 });
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),old=await f.db.get('attendance','e1-'+day);await f.db.update('attendance',{...old,hoursWorked:7});
  const token=f.fence(p);expect(await f.commit(p,token)).toMatchObject({ok:false,reason:'primary-baseline-changed'});
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:7});expect(await f.receipt()).toBeFalsy();
 });
});
test('v4 first local transaction keeps financial differences blocked and aborts atomically on write failure',async()=>{
 await withMigratedLocalFixture(async f=>{
  const emp=await f.db.get('employees','e1');await f.db.update('employees',{...emp,loans:[{id:'l-original',amount:25}]});
  const src=await f.src(),plan=await f.baseline();
  expect(()=>f.c.preflightMigratedLocalCloudDownloadForLab({plan,sourcePlan:src,entityScope:f.scope,isCurrent:f.guard})).toThrow();
  expect(await f.db.get('employees','e1')).toMatchObject({loans:[{id:'l-original',amount:25}]});expect(await f.receipt()).toBeFalsy();
 });
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p),add=IDBObjectStore.prototype.add;
  const spy=jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(v,...args){if(this.name==='attendance')throw Error('fixture write interruption');return add.call(this,v,...args);});
  try{expect(await f.commit(p,token)).toMatchObject({ok:false,committed:false});}finally{spy.mockRestore();}
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:5});expect(await f.receipt()).toBeFalsy();
  expect(await f.db.get('settings','app')).toMatchObject({businessName:'Prior'});
 });
});

async function migrateSealFixture(f){
 const p=await f.prep(),token=f.fence(p);expect((await f.commit(p,token)).ok).toBe(true);
 let inProgress;
 expect(f.cross.announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:token,downloadContext:JSON.parse(token).downloadContext,onPublished:v=>inProgress=v})).toBe(true);
 const opts={db:f.db.db,identity:f.identity,cloudDownloadToken:inProgress,isCurrent:f.guard,sourceRoot:accountRoot};
 expect(await f.c.sealVersionedLocalCloudCommit(opts)).toMatchObject({ok:false});
 const sealed=await f.c.sealMigratedLocalCloudCommitForLab(opts);expect(sealed).toMatchObject({ok:true,sealed:true,receipt:{status:'ready-to-publish',sourceProof:{proofVersion:4}}});
 expect(f.c.isSealedMigratedCloudCommitReceiptForLab(sealed.receipt,inProgress)).toBe(true);
 return {inProgress,sealed:sealed.receipt};
}
test('explicit private v4 seal, ready marker and durable confirmation cannot be replaced by old publication paths',async()=>{
 await withMigratedLocalFixture(async f=>{
  const {inProgress,sealed}=await migrateSealFixture(f);
  expect(f.cross.announceDatasetReplaced('full-replace',{expectedReplacementToken:inProgress})).toBe(false);
  expect(f.c.publishMigratedReadyMarkerForLab({sealed:{...sealed},token:inProgress,isOwnerCurrent:f.guard})).toMatchObject({ok:false});
  const ready=f.c.publishMigratedReadyMarkerForLab({sealed,token:inProgress,isOwnerCurrent:f.guard});
  expect(ready).toMatchObject({ok:true,confirmed:false});expect(JSON.parse(ready.token).versionedSource.sourceKind).toBe('versioned-migrated');
  expect(f.cross.getPrimaryCommitStartupHold()).toMatchObject({reason:'primary-migrated-publication-pending',localCommitId:sealed.localCommitId});
  expect((await f.receipt()).status).toBe('ready-to-publish');
  const {classifyPrimaryCommitStartup}=await import('actual/services/PrimaryReceiptStartup.js');
  expect(classifyPrimaryCommitStartup({receipt:await f.receipt(),marker:ready.token,revision:sealed.sealedRevision,ownerUid:'fixture',ownerRevision:f.identity.revision})).toMatchObject({blocked:true});
  const opts={db:f.db.db,sealed,token:ready.token,isOwnerCurrent:f.guard};
  expect(await f.c.confirmVersionedCloudPublication(opts)).toMatchObject({ok:false});
  const result=await f.c.confirmMigratedCloudPublicationForLab(opts);
  expect(result).toMatchObject({ok:true,receipt:{status:'published',sourceProof:{proofVersion:4}}});
  expect(f.c.isConfirmedMigratedPublicationForLab(result.receipt,ready.token)).toBe(true);
  expect(f.c.isConfirmedVersionedPublication(result.receipt,ready.token)).toBe(false);
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:8});
  expect(await f.db.get('payrollClosures','closure')).toMatchObject({periodKey:'fixture'});
 });
});
test('unconfirmed migrated marker does not count as success if receipt write fails or pending queue appears',async()=>{
 await withMigratedLocalFixture(async f=>{
  const {inProgress,sealed}=await migrateSealFixture(f),ready=f.c.publishMigratedReadyMarkerForLab({sealed,token:inProgress,isOwnerCurrent:f.guard});
  expect(ready.ok).toBe(true);
  const put=IDBObjectStore.prototype.put,spy=jest.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(v,...args){if(this.name==='settings'&&v.status==='published')throw Error('simulated publication receipt failure');return put.call(this,v,...args);});
  try{expect(await f.c.confirmMigratedCloudPublicationForLab({db:f.db.db,sealed,token:ready.token,isOwnerCurrent:f.guard})).toMatchObject({ok:false});}finally{spy.mockRestore();}
  expect((await f.receipt()).status).toBe('ready-to-publish');
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:8});
 });
 await withMigratedLocalFixture(async f=>{
  const {inProgress,sealed}=await migrateSealFixture(f),ready=f.c.publishMigratedReadyMarkerForLab({sealed,token:inProgress,isOwnerCurrent:f.guard});
  await new Promise((resolve,reject)=>{const tx=f.db.db.transaction(['mainSyncOutbox'],'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.objectStore('mainSyncOutbox').add({kind:'daily',status:'pending',dateKey:day,records:{}});});
  expect(await f.c.confirmMigratedCloudPublicationForLab({db:f.db.db,sealed,token:ready.token,isOwnerCurrent:f.guard})).toMatchObject({ok:false});
  expect((await f.receipt()).status).toBe('ready-to-publish');expect(await f.db.getAll('mainSyncOutbox')).toHaveLength(1);
 });
});
test('low-level migrated ready marker cannot skip exact in-progress operation and continuous publication hold',async()=>{
 await withMigratedLocalFixture(async f=>{
  const {inProgress,sealed}=await migrateSealFixture(f);
  expect(f.cross.announceMigratedDatasetReadyForLab({expectedReplacementToken:inProgress})).toBe(false);
  expect(f.cross.readDatasetReplacement()).toBe(inProgress);
  f.cross.setPrimaryCommitStartupHold({blocked:true,reason:'primary-migrated-publication-pending',localCommitId:'other'});
  expect(f.cross.announceMigratedDatasetReadyForLab({expectedReplacementToken:inProgress})).toBe(false);
  expect(f.cross.readDatasetReplacement()).toBe(inProgress);
  const ready=f.c.publishMigratedReadyMarkerForLab({sealed,token:inProgress,isOwnerCurrent:f.guard});
  expect(ready).toMatchObject({ok:true,confirmed:false});
  expect(f.cross.getPrimaryCommitStartupHold()).toMatchObject({localCommitId:sealed.localCommitId});
 });
});

test('explicit migrated startup restores only the exact missing preparing fence and holds until local publication',async()=>{
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p);expect((await f.commit(p,token)).ok).toBe(true);
  localStorage.removeItem(f.cross.DATASET_REPLACED_LS_KEY);
  const {inspectMigratedPrimaryCommitStartupForLab}=await import('actual/services/PrimaryReceiptStartup.js');
  const review=await inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:f.receipt});
  expect(review).toMatchObject({blocked:true,reason:'primary-receipt-pending',fenceRestored:true});
  expect(f.cross.readDatasetReplacement()).toBe(token);expect((await f.receipt()).status).toBe('local-committed');
 });
});
test('unconfirmed migrated ready marker recovers exact sealed fence; durable confirmation then reviewed startup releases hold',async()=>{
 await withMigratedLocalFixture(async f=>{
  const {inProgress,sealed}=await migrateSealFixture(f),ready=f.c.publishMigratedReadyMarkerForLab({sealed,token:inProgress,isOwnerCurrent:f.guard});
  expect(ready.ok).toBe(true);
  const startup=await import('actual/services/PrimaryReceiptStartup.js');
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:f.receipt})).toMatchObject({blocked:true,fenceRestored:true});
  expect(f.cross.readDatasetReplacement()).toBe(inProgress);expect((await f.receipt()).status).toBe('ready-to-publish');
  const resealed=await f.c.sealMigratedLocalCloudCommitForLab({db:f.db.db,identity:f.identity,cloudDownloadToken:inProgress,isCurrent:f.guard,sourceRoot:accountRoot});
  expect(resealed.ok).toBe(true);
  const proposed=f.c.publishMigratedReadyMarkerForLab({sealed:resealed.receipt,token:inProgress,isOwnerCurrent:f.guard});
  const published=await f.c.confirmMigratedCloudPublicationForLab({db:f.db.db,sealed:resealed.receipt,token:proposed.token,isOwnerCurrent:f.guard});
  expect(published.ok).toBe(true);
  expect(await startup.inspectPrimaryCommitStartup({readReceipt:f.receipt})).toMatchObject({blocked:true});
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot+'-wrong',readReceipt:f.receipt})).toMatchObject({blocked:true});
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({readReceipt:f.receipt})).toMatchObject({blocked:true});
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:f.receipt,locks:{}})).toMatchObject({blocked:true,reason:'primary-receipt-lock-unavailable'});
  const changed={...published.receipt,sourceProof:{...published.receipt.sourceProof,bindingDigest:'f'.repeat(64)}};
  const staleRead=jest.fn().mockResolvedValueOnce(published.receipt).mockResolvedValueOnce(changed);
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:staleRead})).toMatchObject({blocked:true});
  const actualBefore=await f.db.get('attendance','e1-'+day);
  // A later legitimate row change must not invalidate the historical
  // publication receipt, nor be overwritten by startup verification.
  await new Promise((resolve,reject)=>{const tx=f.db.db.transaction(['attendance'],'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.objectStore('attendance').put({...actualBefore,hoursWorked:10});});
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:f.receipt})).toMatchObject({blocked:false,state:'ready'});
  expect(f.cross.getPrimaryCommitStartupHold()).toBeNull();
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:10});
  expect((await f.receipt()).publishedToken).toBe(proposed.token);
 });
});
test('missing migrated receipt or unrelated ready marker never clears the explicit startup hold',async()=>{
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p);expect((await f.commit(p,token)).ok).toBe(true);
  const startup=await import('actual/services/PrimaryReceiptStartup.js');
  expect(await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:async()=>null})).toMatchObject({blocked:true});
  const other=JSON.stringify({at:Date.now(),tab:'other',nonce:'other',reason:'full-replace'});
  localStorage.setItem(f.cross.DATASET_REPLACED_LS_KEY,other);
  const review=await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:accountRoot,readReceipt:f.receipt});
  expect(review).toMatchObject({blocked:true,fenceRestored:false});expect(f.cross.readDatasetReplacement()).toBe(other);
 });
});
test.each([null,'{broken','null'])('explicit migrated classifier holds without a readable marker or receipt %#',async marker=>{
 const {classifyMigratedPrimaryCommitStartupForLab}=await import('actual/services/PrimaryReceiptStartup.js');
 expect(classifyMigratedPrimaryCommitStartupForLab({receipt:null,marker})).toMatchObject({blocked:true,reason:'primary-versioned-receipt-missing'});
});

test('explicit migrated no-op cancellation proves unchanged baseline and restores prior marker without writing or accepting old cancellation route',async()=>{
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p),opts={db:f.db.db,identity:f.identity,token,isCurrent:f.guard,sourceRoot:accountRoot};
  expect(await f.c.verifyUncommittedPrimaryPreparation(opts)).toMatchObject({verified:false});
  const verified=await f.c.verifyUncommittedMigratedPreparationForLab(opts);expect(verified.verified).toBe(true);
  expect(await f.c.cancelVersionedUncommittedPreparation({proof:verified.proof})).toMatchObject({ok:false});
  expect(await f.c.cancelMigratedUncommittedPreparationForLab({proof:verified.proof})).toMatchObject({ok:true,token:null});
  expect(f.cross.readDatasetReplacement()).toBeNull();expect(await f.receipt()).toBeFalsy();
  expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:5});
  expect(await f.c.cancelMigratedUncommittedPreparationForLab({proof:verified.proof})).toMatchObject({ok:false});
 });
});
test('migrated cancellation cannot reopen synchronization after baseline changes or durable local commit',async()=>{
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p),opts={db:f.db.db,identity:f.identity,token,isCurrent:f.guard,sourceRoot:accountRoot};
  const verified=await f.c.verifyUncommittedMigratedPreparationForLab(opts);expect(verified.verified).toBe(true);
  const row=await f.db.get('attendance','e1-'+day);
  await new Promise((resolve,reject)=>{const tx=f.db.db.transaction(['attendance'],'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.objectStore('attendance').put({...row,hoursWorked:7});});
  expect(await f.c.cancelMigratedUncommittedPreparationForLab({proof:verified.proof})).toMatchObject({ok:false});
  expect(f.cross.readDatasetReplacement()).toBe(token);expect(await f.db.get('attendance','e1-'+day)).toMatchObject({hoursWorked:7});
 });
 await withMigratedLocalFixture(async f=>{
  const p=await f.prep(),token=f.fence(p);expect((await f.commit(p,token)).ok).toBe(true);
  expect(await f.c.verifyUncommittedMigratedPreparationForLab({db:f.db.db,identity:f.identity,token,isCurrent:f.guard,sourceRoot:accountRoot})).toMatchObject({verified:false});
  expect((await f.receipt()).status).toBe('local-committed');
 });
});
