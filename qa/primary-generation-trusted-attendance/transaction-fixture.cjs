/**
 * Trusted server transaction experiment. Strictly the local Firestore
 * emulator, fictional context only. Admin emulator credentials simulate
 * trusted catalogue reads; production authentication is NOT implemented.
 */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const project='demo-sa-primary-generation',host=process.env.FIRESTORE_EMULATOR_HOST;
assert.equal(host,'127.0.0.1:9187');
const base='projects/'+project+'/databases/(default)/documents',url='http://'+host+'/v1/'+base;
const accounts=new Set(['fixture-transaction-a','fixture-transaction-b','fixture-transaction-race','fixture-migrated-local']);
const catalogAccounts=new Set(['fixture-catalog-a','fixture-catalog-b','fixture-catalog-race']);
const endpoint=new Set([':beginTransaction',':batchGet',':commit',':rollback']);
let requests=0;
const file=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const uidPath=uid=>'users/'+uid;
const controlPath=uid=>uidPath(uid)+'/primaryControlV1/control';
const generationPath=(uid,g)=>uidPath(uid)+'/primaryGenerationsV1/'+g;
const receiptPath=(uid,id)=>uidPath(uid)+'/primaryIntentReceiptsV1/'+id;
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=256&&!/[\/\u0000-\u001f]/.test(id)&&id.trim()===id;
const full=relative=>base+'/'+relative;
const status=(name,reason)=>Object.freeze({ok:false,status:name,reason,fixtureOnly:true});
async function request(suffix,body){
 if(!endpoint.has(suffix))throw Error('unsupported emulator endpoint');
 requests++;
 const r=await fetch(url+suffix,{method:'POST',signal:AbortSignal.timeout(20000),
   headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body)});
 return {status:r.status,body:await r.json()};
}
function wire(value){
 if(value===null)return {nullValue:null};
 if(typeof value==='string')return {stringValue:value};
 if(typeof value==='boolean')return {booleanValue:value};
 if(typeof value==='number'&&Number.isFinite(value)){
   return Number.isSafeInteger(value)?{integerValue:String(value)}:{doubleValue:value};
 }
 if(Array.isArray(value))return {arrayValue:{values:value.map(wire)}};
 if(value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null))
   return {mapValue:{fields:wireFields(value)}};
 throw Error('unsupported fixture wire value');
}
const safeKey=key=>typeof key==='string'&&!['__proto__','constructor','prototype'].includes(key);
const wireFields=value=>Object.fromEntries(Object.entries(value).map(([key,v])=>{if(!safeKey(key))throw Error('invalid field');return [key,wire(v)];}));
function decodeValue(value,allowTime=false){
 if(!value||typeof value!=='object'||Object.keys(value).length!==1)throw Error('invalid fixture field');
 if('nullValue' in value&&value.nullValue===null)return null;
 if(typeof value.stringValue==='string')return value.stringValue;
 if(typeof value.booleanValue==='boolean')return value.booleanValue;
 if(typeof value.integerValue==='string'&&/^-?(0|[1-9][0-9]*)$/.test(value.integerValue)&&Number.isSafeInteger(Number(value.integerValue)))return Number(value.integerValue);
 if(typeof value.doubleValue==='number'&&Number.isFinite(value.doubleValue))return value.doubleValue;
 if(allowTime&&typeof value.timestampValue==='string')return value.timestampValue;
 if(value.arrayValue&&Object.keys(value.arrayValue).every(k=>k==='values'))
   return (value.arrayValue.values||[]).map(v=>decodeValue(v));
 if(value.mapValue&&Object.keys(value.mapValue).every(k=>k==='fields'))return decodeFields(value.mapValue.fields||{},false);
 throw Error('unsupported server field; no lossy normalization');
}
function decodeFields(fields,top=true){
 if(!fields||typeof fields!=='object'||Array.isArray(fields))throw Error('invalid fixture fields');
 return Object.fromEntries(Object.entries(fields).map(([key,v])=>{
   if(!safeKey(key))throw Error('invalid fixture field');
   return [key,decodeValue(v,top&&['updatedAt','committedAt'].includes(key))];
 }));
}
function normalizeTime(time){
 const m=typeof time==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(time);
 if(!m||!Number.isFinite(Date.parse(time))||new Date(time).toISOString().slice(0,19)!==m[1])return null;
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
async function readBatch(relative,transaction){
 const documents=[...new Set(relative.map(full))];
 const response=await request(':batchGet',transaction?{documents,transaction}:{documents});
 if(response.status!==200||!Array.isArray(response.body)||response.body.length!==documents.length)
   throw Error('fixture snapshot unavailable');
 const result=new Map();
 for(const row of response.body){
   const name=row?.found?.name??row?.missing;
   if(!documents.includes(name)||result.has(name)||!normalizeTime(row.readTime))throw Error('unexpected fixture snapshot');
   if(row.found&&row.missing===undefined){
     if(!normalizeTime(row.found.updateTime))throw Error('missing document revision');
     result.set(name,{exists:true,data:decodeFields(row.found.fields||{}),rawFields:row.found.fields||{},updateTime:row.found.updateTime});
   }else if(row.missing===name&&!row.found)result.set(name,{exists:false,data:null});
   else throw Error('unverified document absence');
 }
 return Object.fromEntries(relative.map(p=>[p,result.get(full(p))]));
}
function positionIds(record,ids){
 if(!record)return;
 if(validId(record.selectedPosition))ids.add(record.selectedPosition);
 for(const item of Array.isArray(record.positionHours)?record.positionHours:[])if(validId(item?.positionId))ids.add(item.positionId);
}
const exactKeys=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&
 Object.keys(obj).length===keys.length&&keys.every(key=>Object.prototype.hasOwnProperty.call(obj,key));
function validateDayHeader(day,generation,date,reservation,remote){
 if(!day||day.date!==date||!day.records||typeof day.records!=='object'||Array.isArray(day.records))
   throw Object.assign(Error('existing day header needs review'),{code:'attendance-header-review'});
 // The trusted fixture accepts the explicit minimal migration shape or
 // the exact document emitted by this lab. Full-document replacement must
 // never discard an unknown header or malformed generation marker.
 if(exactKeys(day,['date','records']))return;
 if(exactKeys(day,['date','records','deviceId','updatedAt'])){
   const raw=remote?.rawFields,t=raw?.updatedAt,identity=raw?.deviceId;
   if(exactKeys(t,['timestampValue'])&&exactKeys(identity,['stringValue'])&&validId(day.deviceId)&&!/[\u007f]/.test(day.deviceId)&&
      identity.stringValue===day.deviceId&&normalizeTime(t.timestampValue)&&normalizeTime(t.timestampValue)===normalizeTime(day.updatedAt)&&
      normalizeTime(remote.updateTime)&&normalizeTime(t.timestampValue)<=normalizeTime(remote.updateTime))return;
   throw Object.assign(Error('legacy day metadata needs review'),{code:'attendance-header-review'});
 }
 const marker=day._primaryIntent;
 if(!exactKeys(day,['date','records','deviceId','updatedAt','_primaryIntent'])||
    !validId(day.deviceId)||!normalizeTime(day.updatedAt)||
    !exactKeys(marker,['intentId','generation','revision','operation','payloadDigest'])||
    typeof marker.intentId!=='string'||!/^intent-[A-Za-z0-9_-]{1,96}$/.test(marker.intentId)||
    marker.generation!==generation||marker.revision!==reservation?.revision||marker.operation!==reservation?.operation||
    typeof marker.payloadDigest!=='string'||! /^[a-f0-9]{64}$/.test(marker.payloadDigest))
      throw Object.assign(Error('existing day header needs review'),{code:'attendance-header-review'});
}
async function loadSnapshot(uid,envelope,transaction){
 const entry=envelope.originalEntry,stamp=envelope.primaryIntent,g=stamp.generation,root=generationPath(uid,g);
 const day=root+'/attendance/'+entry.dateKey,receipt=receiptPath(uid,stamp.intentId),projectDoc=root+'/projectsV1/'+entry.scope.projectId,
   registry=root+'/projectRegistryV1/default';
 const employeeIds=[...new Set(Object.values(entry.records).map(row=>row.employeeId))];
 if(employeeIds.length>100)throw Error('fixture transaction budget');
 const names=[controlPath(uid),root,day,receipt,projectDoc,registry,...employeeIds.map(id=>root+'/employees/'+id)];
 const first=await readBatch(names,transaction);
 const remote=first[day],current=remote.data;
 if(remote.exists)validateDayHeader(current,g,entry.dateKey,first[root].data,remote);
 const ids=new Set();
 for(const [key,record] of Object.entries(entry.records)){
   positionIds(record,ids);positionIds(current?.records?.[key],ids);
 }
 if(ids.size>100||names.length+ids.size>180)throw Error('fixture position read budget');
 const posNames=[...ids].map(id=>root+'/positions/'+id),second=posNames.length?await readBatch(posNames,transaction):{};
 const snapshot={ownerUid:uid,control:first[controlPath(uid)].data,reservation:first[root].data,
   defaultProjectId:first[registry].data?.canonicalProjectId??null,
   projects:first[projectDoc].exists?{[entry.scope.projectId]:first[projectDoc].data}:{},
   employees:Object.fromEntries(employeeIds.filter(id=>first[root+'/employees/'+id].exists).map(id=>[id,first[root+'/employees/'+id].data])),
   positions:Object.fromEntries([...ids].filter(id=>second[root+'/positions/'+id].exists).map(id=>[id,second[root+'/positions/'+id].data])),
   currentDay:{generation:g,dateKey:remote.exists?current.date:entry.dateKey,exists:remote.exists,records:remote.exists?current.records:null},
   receipt:{intentId:stamp.intentId,exists:first[receipt].exists,data:first[receipt].data}};
 return {snapshot,remote,day,receipt};
}
async function rollback(transaction){
 try{await request(':rollback',{transaction});}catch(_){/* no fallback writes */}
}
async function executeFixtureTransaction({canonical,digest},authenticatedFixtureOwner,{onPrepared,afterCommit}={}){
 if(!accounts.has(authenticatedFixtureOwner))return status('held','fixture-authentication-required');
 const validator=await import(file('PrimaryCanonicalAttendanceIntent')),
   codec=await import(file('PrimaryIntentCanonicalCodec')),planner=await import(file('PrimaryTrustedAttendancePlan'));
 const verified=await validator.verifyPrimaryAttendanceIntent({canonical,digest,expectedOwnerUid:authenticatedFixtureOwner});
 if(!verified.ok)return status('held',verified.reason);
 const envelope=codec.decodePrimaryCanonicalValue(verified.canonical),entry=envelope.originalEntry,stamp=envelope.primaryIntent;
 if(!entry.scope.enabled||stamp.generation==='legacy')return status('held','fixture-versioned-scope-required');
 let transaction,acknowledged=false,attemptedCommit=false;
 try{
   const start=await request(':beginTransaction',{options:{readWrite:{}}});
   if(start.status!==200||typeof start.body?.transaction!=='string'||!start.body.transaction)
     return status('held','transaction-unavailable');
   transaction=start.body.transaction;
   const loaded=await loadSnapshot(authenticatedFixtureOwner,envelope,transaction);
   const planned=await planner.prepareTrustedPrimaryAttendancePlan({canonical:verified.canonical,digest:verified.digest,
      authenticatedOwnerUid:authenticatedFixtureOwner,snapshot:loaded.snapshot});
   if(!planned.ok)return status('held',planned.reason);
   if(planned.status==='already-recorded')return Object.freeze({ok:true,status:'already-recorded',fixtureOnly:true});
   if(planned.status!=='prepared'||planned.writeAuthorized!==false||typeof planned.planCanonical!=='string')
      return status('held','plan-unverified');
   const plan=codec.decodePrimaryCanonicalValue(planned.planCanonical);
   if(plan.ownerUid!==authenticatedFixtureOwner||plan.generation!==stamp.generation||plan.revision!==stamp.controlRevision||
      plan.intentId!==stamp.intentId||plan.payloadDigest!==digest||plan.dateKey!==entry.dateKey)
      return status('held','plan-scope-changed');
   if(typeof onPrepared==='function')await onPrepared(Object.freeze({planCanonical:planned.planCanonical})); // isolated fixture observation/concurrency only
   const marker={intentId:plan.intentId,generation:plan.generation,revision:plan.revision,operation:plan.operation,payloadDigest:plan.payloadDigest};
   const receipt={...marker,kind:'daily',date:plan.dateKey};
   const writes=[
     {update:{name:full(loaded.day),fields:wireFields({date:plan.dateKey,records:plan.records,deviceId:'trusted-emulator-fixture',_primaryIntent:marker})},
      updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}],
      currentDocument:loaded.remote.exists?{updateTime:loaded.remote.updateTime}:{exists:false}},
     {update:{name:full(loaded.receipt),fields:wireFields(receipt)},
      updateTransforms:[{fieldPath:'committedAt',setToServerValue:'REQUEST_TIME'}],currentDocument:{exists:false}}
   ];
   attemptedCommit=true;
   const committed=await request(':commit',{writes,transaction});
   if(committed.status===409||committed.body?.error?.status==='ABORTED')return status('retry-required','transaction-conflict');
   if(committed.status!==200){
      if([400,401,403,404,412].includes(committed.status))return status('held','transaction-rejected');
      return status('commit-unverified','commit-outcome-unknown');
   }
   acknowledged=true;
   if(typeof afterCommit==='function')await afterCommit(); // emulate a lost response/readback
   const results=committed.body?.writeResults;
   if(!normalizeTime(committed.body?.commitTime)||results?.length!==2)
     return status('commit-unverified','commit-response-unverified');
   // REQUEST_TIME is returned as a transform result; it is not
   // necessarily the exact server commitTime. Verify the actual transform
   // evidence and document version returned by the acknowledgement.
   const receiptTime=results[1]?.transformResults?.[0]?.timestampValue;
   const dayTime=results[0]?.transformResults?.[0]?.timestampValue;
   if(!normalizeTime(receiptTime)||normalizeTime(dayTime)!==normalizeTime(receiptTime)||
      !normalizeTime(results[1]?.updateTime))return status('commit-unverified','commit-response-unverified');
   const confirmed=(await readBatch([loaded.receipt]))[loaded.receipt];
   if(!confirmed.exists||Object.keys(confirmed.data).length!==Object.keys(receipt).length+1||
      Object.entries(receipt).some(([k,v])=>confirmed.data[k]!==v)||
      normalizeTime(confirmed.data.committedAt)!==normalizeTime(receiptTime)||
      normalizeTime(confirmed.updateTime)!==normalizeTime(results[1].updateTime))
      return status('commit-unverified','receipt-unverified');
   return Object.freeze({ok:true,status:'committed',commitTime:committed.body.commitTime,receiptTime,fixtureOnly:true,summary:planned.summary});
 }catch(error){
   if(!attemptedCommit&&error?.code==='attendance-header-review')return status('held','attendance-header-review');
   // No alternate writer: an uncertain commit must be checked via receipt.
   return status(attemptedCommit?'commit-unverified':'held',attemptedCommit?'commit-outcome-unknown':'transaction-unavailable');
 }finally{if(transaction&&!acknowledged)await rollback(transaction);}
}
async function seedFixture(uid,relativeRows){
 if((!accounts.has(uid)&&!catalogAccounts.has(uid))||!Array.isArray(relativeRows)||relativeRows.some(([p])=>!p.startsWith(uidPath(uid)+'/')))throw Error('fixture account only');
 const writes=relativeRows.map(([relative,data])=>({update:{name:full(relative),fields:wireFields(data)}}));
 const result=await request(':commit',{writes});
 assert.equal(result.status,200);return result.body;
}
// Simulate the documented legacy writer using an actual emulator server Timestamp.
async function seedFixtureLegacyDaily(uid,relative,data){
 if(!accounts.has(uid)||!relative.startsWith(uidPath(uid)+'/primaryGenerationsV1/')||!relative.includes('/attendance/'))throw Error('fixture account only');
 const result=await request(':commit',{writes:[{update:{name:full(relative),fields:wireFields(data)},updateTransforms:[{fieldPath:'updatedAt',setToServerValue:'REQUEST_TIME'}]}]});
 assert.equal(result.status,200);return result.body;
}
async function inspectFixture(uid,relative){
 if((!accounts.has(uid)&&!catalogAccounts.has(uid))||!relative.startsWith(uidPath(uid)+'/'))throw Error('fixture account only');
 const {rawFields,...view}=(await readBatch([relative]))[relative];return view;
}
// Catalog-only receipt experiment. This is a separate synthetic contract,
// not an active owner rule or a newly installed server endpoint.
const cosmeticFields={positions:['color','icon'],leaders:['icon','phone','email','notes']};
function catalogReceiptMatches(data,stamp,scope,reservation,digest,maxChanges){
 return exactKeys(data,['intentId','kind','projectId','generation','revision','operation','payloadDigest','changeCount','committedAt'])&&
   data.intentId===stamp.intentId&&data.kind==='catalog-cosmetic'&&data.projectId===scope.projectId&&
   data.generation===stamp.generation&&data.revision===stamp.controlRevision&&data.payloadDigest===digest&&
   exactKeys(reservation,['generation','revision','operation'])&&reservation.generation===stamp.generation&&
   reservation.revision===stamp.controlRevision&&typeof reservation.operation==='string'&&
   /^op-[A-Za-z0-9_-]{1,64}$/.test(reservation.operation)&&data.operation===reservation.operation&&
   Number.isSafeInteger(data.changeCount)&&data.changeCount>=0&&data.changeCount<=maxChanges&&!!normalizeTime(data.committedAt);
}
async function executeCatalogFixtureTransaction({canonical,digest},authenticatedFixtureOwner,{onPrepared,afterCommit}={}){
 if(!catalogAccounts.has(authenticatedFixtureOwner))return status('held','fixture-authentication-required');
 const planner=await import(file('PrimaryCatalogIntentPlan')),codec=await import(file('PrimaryIntentCanonicalCodec'));
 const verified=await planner.verifyPrimaryCatalogIntent({canonical,digest,expectedOwnerUid:authenticatedFixtureOwner});
 if(!verified.ok)return status('held',verified.reason);
 const envelope=codec.decodePrimaryCanonicalValue(verified.canonical),entry=envelope.originalEntry,stamp=envelope.primaryIntent;
 const count=entry.positions.length+entry.leaders.length;
 if(count>100)return status('held','fixture-catalog-budget');
 const uid=authenticatedFixtureOwner,gRoot=generationPath(uid,stamp.generation),control=controlPath(uid),
   receipt=receiptPath(uid,stamp.intentId),project=gRoot+'/projectsV1/'+entry.scope.projectId,
   registry=gRoot+'/projectRegistryV1/default';
 const docPath=(kind,id)=>gRoot+'/'+kind+'/'+id;
 let transaction,acknowledged=false,attemptedCommit=false;
 try{
   const start=await request(':beginTransaction',{options:{readWrite:{}}});
   if(start.status!==200||typeof start.body?.transaction!=='string'||!start.body.transaction)
     return status('held','transaction-unavailable');
   transaction=start.body.transaction;
   const first=await readBatch([control,gRoot,receipt],transaction);
   const prior=first[receipt];
   if(prior.exists){
     if(!catalogReceiptMatches(prior.data,stamp,entry.scope,first[gRoot].data,digest,count))
       return status('held','catalog-receipt-conflict');
     // The immutable old reservation is required even after rotation. No
     // write/retirement is inferred from an unrelated or missing receipt.
     return Object.freeze({ok:true,status:'already-recorded',fixtureOnly:true,changeCount:prior.data.changeCount});
   }
   const targets=Object.keys(cosmeticFields).flatMap(kind=>entry[kind].map(record=>docPath(kind,record.id)));
   const rest=await readBatch([registry,project,...targets],transaction);
   if(!rest[registry].exists||!Object.prototype.hasOwnProperty.call(rest[registry].data,'canonicalProjectId'))
     return status('held','catalog-trusted-scope-review');
   const observed={ownerUid:uid,control:first[control].data,reservation:first[gRoot].data,
      project:rest[project].data,defaultProjectId:rest[registry].data.canonicalProjectId,
      receipt:{intentId:stamp.intentId,exists:false,data:null},positions:{},leaders:{}};
   for(const kind of Object.keys(cosmeticFields)){
     observed[kind]=Object.fromEntries(entry[kind].filter(record=>rest[docPath(kind,record.id)].exists)
       .map(record=>[record.id,rest[docPath(kind,record.id)].data]));
   }
   const planned=await planner.prepareTrustedPrimaryCatalogPlan({canonical:verified.canonical,digest:verified.digest,
      authenticatedOwnerUid:uid,observed});
   if(!planned.ok)return status('held',planned.reason);
   if(!['proposed','unchanged'].includes(planned.status)||planned.writeAuthorized!==false||
      planned.digest!==digest||typeof planned.canonicalChanges!=='string')return status('held','catalog-plan-unverified');
   const changes=codec.decodePrimaryCanonicalValue(planned.canonicalChanges),writes=[];
   if(!exactKeys(changes,['positions','leaders']))return status('held','catalog-plan-unverified');
   for(const kind of Object.keys(cosmeticFields)){
     if(!Array.isArray(changes[kind]))return status('held','catalog-plan-unverified');
     const seen=new Set();
     for(const next of changes[kind]){
       const original=entry[kind].find(record=>record.id===next.id),target=docPath(kind,next.id),previous=rest[target];
       if(seen.has(next.id)||!original||!previous?.exists||codec.encodePrimaryCanonicalValue(original)!==codec.encodePrimaryCanonicalValue(next))
         return status('held','catalog-plan-unverified');
       seen.add(next.id);
       const fields=Object.keys(next).filter(key=>codec.encodePrimaryCanonicalValue(next[key])!==codec.encodePrimaryCanonicalValue(previous.data[key]));
       if(!fields.includes('updatedAt')||fields.length<2||fields.some(key=>!['updatedAt',...cosmeticFields[kind]].includes(key)))
         return status('held','catalog-plan-unverified');
       // Patch only the reviewed cosmetic fields and numeric revision. No
       // full replacement or marker insertion into salary/history records.
       const updates=Object.fromEntries(fields.map(key=>[key,next[key]]));
       writes.push({update:{name:full(target),fields:wireFields(updates)},updateMask:{fieldPaths:fields},
          currentDocument:{updateTime:previous.updateTime}});
     }
   }
   if((planned.status==='unchanged'&&writes.length!==0)||(planned.status==='proposed'&&writes.length===0)||writes.length>count)
     return status('held','catalog-plan-unverified');
   const evidence={intentId:stamp.intentId,kind:'catalog-cosmetic',projectId:entry.scope.projectId,
      generation:stamp.generation,revision:stamp.controlRevision,operation:first[gRoot].data.operation,payloadDigest:digest,changeCount:writes.length};
   writes.push({update:{name:full(receipt),fields:wireFields(evidence)},
      updateTransforms:[{fieldPath:'committedAt',setToServerValue:'REQUEST_TIME'}],currentDocument:{exists:false}});
   if(typeof onPrepared==='function')await onPrepared(); // isolated concurrency fixture only
   attemptedCommit=true;
   const committed=await request(':commit',{writes,transaction});
   if(committed.status===409||committed.body?.error?.status==='ABORTED')return status('retry-required','transaction-conflict');
   if(committed.status!==200){
      if([400,401,403,404,412].includes(committed.status))return status('held','transaction-rejected');
      return status('commit-unverified','commit-outcome-unknown');
   }
   acknowledged=true;
   if(typeof afterCommit==='function')await afterCommit();
   const results=committed.body?.writeResults,receiptResult=results?.[writes.length-1],receiptTime=receiptResult?.transformResults?.[0]?.timestampValue;
   if(!normalizeTime(committed.body?.commitTime)||results?.length!==writes.length||
      results.some(result=>!normalizeTime(result?.updateTime))||!normalizeTime(receiptTime))
      return status('commit-unverified','commit-response-unverified');
   const confirmed=(await readBatch([receipt]))[receipt];
   if(!confirmed.exists||!catalogReceiptMatches(confirmed.data,stamp,entry.scope,first[gRoot].data,digest,count)||
      Object.entries(evidence).some(([key,value])=>confirmed.data[key]!==value)||
      normalizeTime(confirmed.data.committedAt)!==normalizeTime(receiptTime)||
      normalizeTime(confirmed.updateTime)!==normalizeTime(receiptResult.updateTime))
      return status('commit-unverified','receipt-unverified');
   return Object.freeze({ok:true,status:'committed',fixtureOnly:true,changeCount:evidence.changeCount,
      commitTime:committed.body.commitTime,receiptTime});
 }catch(_){
   return status(attemptedCommit?'commit-unverified':'held',attemptedCommit?'commit-outcome-unknown':'transaction-unavailable');
 }finally{if(transaction&&!acknowledged)await rollback(transaction);}
}
module.exports={executeFixtureTransaction,executeCatalogFixtureTransaction,seedFixture,seedFixtureLegacyDaily,inspectFixture,requestCount:()=>requests};
