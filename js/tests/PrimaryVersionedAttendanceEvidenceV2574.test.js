import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {encodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {encodePrimaryCanonicalValue,canonicalPrimaryDigest} from 'actual/services/PrimaryIntentCanonicalCodec.js';
import {verifyVersionedAttendanceSource,verifyVersionedAttendanceSourceV2ForLab} from 'actual/services/PrimaryVersionedAttendanceEvidence.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const accountRoot='projects/demo-sa/databases/(default)/documents/users/fixture',generation='g-original',root=accountRoot+'/primaryGenerationsV1/'+generation;
const readTime='2027-01-01T12:34:56.123456Z',originalReadTime='2027-01-01T12:20:00.123456Z',reserved='2027-01-01T12:10:00.123456Z',physical='2027-01-01T12:30:56.123456Z',committed='2027-01-01T12:30:56.123000Z';
const date='2026-12-21',intentId='intent-fixture',payloadDigest='a'.repeat(64),operation='op-original',projectId='p1',key='e1-'+date;
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),d=doubleValue=>({doubleValue}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}}),t=timestampValue=>({timestampValue});
const raw=m({employeeId:s('e1'),date:s(date),projectId:s(projectId),hoursWorked:d(5.5)});
const marker={intentId:s(intentId),generation:s(generation),revision:i(2),operation:s(operation),payloadDigest:s(payloadDigest)};
const control={active:generation,activeKind:'replace',target:'',operation,revision:2,kind:'replace',phase:'idle',hash:'b'.repeat(64),count:1,result:'committed'};
const typed=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==='number'?i(v):s(v)]));
const name=(coll)=>accountRoot+'/'+coll+'/'+intentId;
const doc=(name,fields,at=physical)=>({name,fields,createTime:at,updateTime:at});
async function fixture(){
 const day=doc(root+'/attendance/'+date,{date:s(date),records:m({[key]:raw}),deviceId:s('fixture'),updatedAt:t(committed),_primaryIntent:m(marker)});
 const effectDigest=await canonicalPrimaryDigest(encodePrimaryCanonicalValue({protocol:'fixture-original-attendance-effect-v1',root:accountRoot,ownerUid:'fixture',intentId,inputDigest:payloadDigest,date,projectId,records:[[key,raw]]}));
 const receipt=doc(name('primaryIntentReceiptsV2'),{...marker,protocol:s('primary-attendance-receipt-v2'),effectVersion:i(1),kind:s('daily'),date:s(date),projectId:s(projectId),effectDigest:s(effectDigest),targetedCount:i(1),outcome:m({received:i(1),changed:i(1),keptRemote:i(0),added:i(1),untouched:i(0)}),committedAt:t(committed)});
 const common={ownerUid:s('fixture'),intentId:s(intentId),payloadDigest:s(payloadDigest),projectId:s(projectId),date:s(date)};
 const origin=doc(name('primaryIntentOriginsFixtureV1'),{...common,protocol:s('fixture-intent-origin-v1'),targetedCount:i(1),generation:s(generation),revision:i(2),operation:s(operation),controlHash:s(control.hash),controlCount:i(1),reservationVersion:t(reserved),originalReadTime:t(originalReadTime)});
 const targets=doc(name('statusDispositionTargetsFixtureV1'),{...common,protocol:s('fixture-intent-targets-v1'),keys:a([s(key)])});
 const controlDoc=doc(accountRoot+'/primaryControlV1/control',typed(control),reserved),reservationDoc=doc(root,typed({generation,revision:2,operation}),reserved);
 const coverage={employees:0,positions:0,leaders:0,attendance:1,projectsV1:0,projectAliasesV1:0,'data/current':0,'data/settings':0,'projectRegistryV1/default':0};
 const captured=()=>({root,accountRoot,generation,sourceKind:'versioned',readTime,count:1,coverage,encoded:encodePrimarySourceDocuments([day],{root,generation}),generationControl:{document:controlDoc.name,readTime,exists:true,data:control},reservation:{document:root,readTime,generation,revision:2,operation,createTime:reserved,updateTime:reserved},writeAuthorized:false,adoptionAuthorized:false});
 const docs=[receipt,origin,targets,controlDoc,reservationDoc];
 const request=jest.fn(async ({body})=>({status:200,server:true,body:body.documents.map(n=>({found:docs.find(d=>d.name===n),readTime}))}));
 return {day,receipt,origin,targets,controlDoc,reservationDoc,docs,captured,request,effectDigest};
}
const run=(f,more={})=>verifyVersionedAttendanceSourceV2ForLab({source:f.captured(),request:f.request,isCurrent:()=>true,...more});
test('same-snapshot V2 day, receipt, origin and target key evidence yields compact diagnostic only',async()=>{
 const f=await fixture(),result=await run(f);
 expect(result).toMatchObject({protocol:'versioned-attendance-evidence-v2-fixture',receipts:[{intentId,date,projectId,payloadDigest,effectDigest:f.effectDigest,targetedCount:1}],writeAuthorized:false,adoptionAuthorized:false,retirementAuthorized:false});
 expect(JSON.stringify(result.receipts)).not.toContain('hoursWorked');
 expect(Object.isFrozen(result.receipts)).toBe(true);
 expect(f.request.mock.calls.every(([q])=>q.body.readTime===readTime)).toBe(true);
 await expect(verifyVersionedAttendanceSource({source:f.captured(),request:f.request,isCurrent:()=>true})).rejects.toThrow();
});
test.each([
 f=>f.receipt.fields.payloadDigest=s('c'.repeat(64)),
 f=>f.receipt.fields.effectDigest=s('c'.repeat(64)),
 f=>f.origin.fields.ownerUid=s('other'),
 f=>f.origin.fields.controlHash=s('c'.repeat(64)),
 f=>f.origin.fields.originalReadTime=t(physical),
 f=>f.targets.fields.keys=a([s(key),s(key)]),
 f=>f.targets.fields.keys=a([s('other-'+date)]),
 f=>f.targets.updateTime=readTime,
 f=>f.receipt.fields.outcome=m({received:i(1),changed:i(0),keptRemote:i(0),added:i(0),untouched:i(0)}),
 f=>f.day.fields.records=m({[key]:m({...raw.mapValue.fields,hoursWorked:d(7.5)})}),
 f=>f.day.fields.records=m({[key]:m({...raw.mapValue.fields,projectId:s('other')})}),
 f=>f.day.updateTime=readTime,
 f=>f.controlDoc.updateTime=physical,
 f=>f.reservationDoc.updateTime=physical,
 f=>f.docs.splice(1,1)
])('incomplete or contradictory evidence is held %#',async change=>{
 const f=await fixture();change(f);await expect(run(f)).rejects.toThrow();
});
test('maximum receipt budget prevents marker reads and context loss blocks evidence',async()=>{
 const f=await fixture();await expect(run(f,{maxReceipts:0})).rejects.toThrow();expect(f.request).not.toHaveBeenCalled();
 let current=true;const request=async q=>{const result=await f.request(q);current=false;return result;};await expect(run(f,{request,isCurrent:()=>current})).rejects.toThrow();
});
test('each validated response is an immutable snapshot across subsequent batches',async()=>{
 const f=await fixture();
 let turns=0;
 const request=async q=>{
  const result=await f.request(q);
  // Subsequent read changes the live object returned for an earlier read.
  if(++turns===3)f.controlDoc.updateTime=physical;
  if(turns===5)f.receipt.fields.effectDigest=s('c'.repeat(64));
  return result;
 };
 const result=await run(f,{request,batchSize:1});
 expect(result.receipts[0].effectDigest).toBe(f.effectDigest);
 expect(turns).toBe(5);
});

test('response accessor is held without executing it',async()=>{
 const f=await fixture(),get=jest.fn(()=>[]);
 await expect(run(f,{request:async()=>Object.defineProperty({status:200,server:true},'body',{enumerable:true,get})})).rejects.toThrow();
 expect(get).not.toHaveBeenCalled();
});
