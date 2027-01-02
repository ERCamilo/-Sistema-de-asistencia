import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {preparePrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
import {decodePrimaryCanonicalValue} from 'actual/services/PrimaryIntentCanonicalCodec.js';
import {prepareTrustedPrimaryAttendancePlan} from 'actual/services/PrimaryTrustedAttendancePlan.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const owner='owner-fixture',project='project-a',day='2026-12-21',employee='employee-a',key=employee+'-'+day;
const generation='g-first',operation='op-first';
const stamp={protocol:1,state:'bound',intentId:'intent-fixture',ownerUid:owner,ownerRevision:'rev-owner',datasetRevision:'rev-dataset',
 generation,activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:1,controlCount:2};
const record=(hours=8,at=10)=>({employeeId:employee,date:day,projectId:project,present:true,hoursWorked:hours,overtimeHours:0,
 updatedAt:at,deletedAt:null,notes:'fixture',selectedPosition:'pos-a',multiPosition:false,positionHours:[]});
function row(rec=record()){
 return {key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:123,originalKind:'daily',primaryIntent:{...stamp},
 originalEntry:{kind:'daily',dateKey:day,scope:{enabled:true,projectId:project,defaultProjectId:project},records:{[key]:rec},status:'pending',ts:123}};
}
const otherRecord={employeeId:'employee-b',date:day,projectId:'project-b',present:true,hoursWorked:7,overtimeHours:0,updatedAt:1,deletedAt:null,notes:'preserve'};
const otherKey=otherRecord.employeeId+'-'+day;
function snapshot(remote=record(4,5)){
 return {ownerUid:owner,control:{active:generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',
 operation,revision:1,hash:stamp.controlHash,count:2},reservation:{generation,revision:1,operation},defaultProjectId:project,
 projects:{[project]:{id:project,status:'active'}},employees:{[employee]:{id:employee,projectId:project,positions:['pos-a']}},
 positions:{'pos-a':{id:'pos-a',projectId:project}},
 currentDay:{generation,dateKey:day,exists:true,records:{...(remote?{[key]:remote}:{}),[otherKey]:otherRecord}},
 receipt:{intentId:stamp.intentId,exists:false,data:null}
 };
}
async function run(rec=record(),snap=snapshot(),changeRow){
 const r=row(rec);changeRow?.(r);
 const prepared=await preparePrimaryAttendanceIntent({row:r,expectedOwnerUid:owner});
 expect(prepared.ok).toBe(true);
 return prepareTrustedPrimaryAttendancePlan({canonical:prepared.canonical,digest:prepared.digest,authenticatedOwnerUid:owner,snapshot:snap});
}
test('validated authoritative scope and generation produce a full immutable plan without touching another employee or authorizing writes',async()=>{
 const snap=snapshot(),before=JSON.stringify(snap);
 const result=await run(record(),snap);
 expect(result).toMatchObject({ok:true,status:'prepared',writeAuthorized:false,summary:{received:1,changed:1,untouched:1}});
 const plan=decodePrimaryCanonicalValue(result.planCanonical);
 expect(plan.records[key].hoursWorked).toBe(8);expect(plan.records[otherKey]).toEqual(otherRecord);
 expect(JSON.stringify(snap)).toBe(before);
});
test('a newer server record wins hours, independently newer original note survives, unmatched worksite records remain exact',async()=>{
 const local={...record(8,5),notes:'newer note',noteUpdatedAt:20};
 const remote={...record(9,10),notes:'old note',noteUpdatedAt:10};
 const result=await run(local,snapshot(remote));
 expect(result).toMatchObject({ok:true,writeAuthorized:false});
 const plan=decodePrimaryCanonicalValue(result.planCanonical);
 expect(plan.records[key]).toMatchObject({hoursWorked:9,updatedAt:10,notes:'newer note',noteUpdatedAt:20});
 expect(plan.records[otherKey]).toEqual(otherRecord);
});
test('equal revision but divergent hours or equal note revision with different text requires explicit review',async()=>{
 expect(await run(record(8,10),snapshot(record(9,10)))).toMatchObject({ok:false,reason:'same-generation-conflict',writeAuthorized:false});
 expect(await run({...record(8,10),noteUpdatedAt:12,notes:'a'},snapshot({...record(8,10),noteUpdatedAt:12,notes:'b'})))
   .toMatchObject({ok:false,reason:'same-generation-conflict'});
});
test('remote tombstone newer than original retains deletion; tombstone from original keeps prior hours without reviving',async()=>{
 const tomb={...record(7,20),present:false,deletedAt:20};
 const result=await run(record(8,10),snapshot(tomb));
 expect(decodePrimaryCanonicalValue(result.planCanonical).records[key]).toEqual(tomb);
 const pending={...record(8,21),present:false,deletedAt:21};
 expect(decodePrimaryCanonicalValue((await run(pending,snapshot(record(5,10)))).planCanonical).records[key]).toEqual(pending);
});
test('untrusted project membership, cross-worksite collision, stale generation, missing scope authority or closed worksite all hold',async()=>{
 for(const mutate of [
   s=>{s.employees[employee].projectId='project-b';},
   s=>{s.currentDay.records[key].projectId='project-b';},
   s=>{s.control.revision=2;},
   s=>{s.defaultProjectId='different';},
   s=>{s.projects[project].status='closed';},
   s=>{s.positions['pos-a'].projectId='project-b';}
 ]){
   const s=snapshot();mutate(s);expect(await run(record(),s)).toMatchObject({ok:false,writeAuthorized:false});
 }
});
test('same exact immutable receipt is recognized without planning another write; mismatched receipt holds',async()=>{
 const prepared=await preparePrimaryAttendanceIntent({row:row(),expectedOwnerUid:owner});
 const snap=snapshot();
 snap.receipt={intentId:stamp.intentId,exists:true,data:{intentId:stamp.intentId,kind:'daily',date:day,generation,revision:1,operation,payloadDigest:prepared.digest,committedAt:'2027-01-01T12:00:00.123456Z'}};
 const compare=()=>prepareTrustedPrimaryAttendancePlan({canonical:prepared.canonical,digest:prepared.digest,authenticatedOwnerUid:owner,snapshot:snap});
 const same=await compare();expect(same).toMatchObject({ok:true,status:'already-recorded',writeAuthorized:false});
 expect(same.planCanonical).toBeUndefined();snap.receipt.data.payloadDigest='c'.repeat(64);
 expect(await compare()).toMatchObject({ok:false,reason:'intent-receipt-conflict'});
});
test('missing real server snapshots, unscoped original and prior legacy generation do not produce a new-generation plan',async()=>{
 const s=snapshot();delete s.currentDay;expect(await run(record(),s)).toMatchObject({ok:false});
 expect(await run(record(),snapshot(),r=>{r.originalEntry.scope={enabled:false,projectId:null,defaultProjectId:null};}))
    .toMatchObject({ok:false,reason:'attendance-scope-review'});
 expect(await run(record(),snapshot(),r=>{Object.assign(r.primaryIntent,{generation:'legacy',activeKind:'legacy',controlHash:null,controlRevision:null,controlCount:null});}))
    .toMatchObject({ok:false,reason:'server-generation-needs-review'});
});
test('inconsistent distribution and values not representable by the trusted day wire format are held, never silently repaired',async()=>{
 const multi={...record(8,10),multiPosition:true,positionHours:[{positionId:'pos-a',hours:7,overtimeHours:0}]};
 expect(await run(multi)).toMatchObject({ok:false,reason:'attendance-content-review'});
 const absent={...record(8,10),present:false};
 expect(await run(absent)).toMatchObject({ok:false,reason:'attendance-content-review'});
 const typed={...record(8,10),miniImportAudit:{createdAt:new Date('2026-12-21T00:00:00Z')}};
 expect(await run(typed)).toMatchObject({ok:false,reason:'attendance-wire-review'});
});

test('an exact receipt must also match its original reservation and normalized server commit time',async()=>{
 const prepared=await preparePrimaryAttendanceIntent({row:row(),expectedOwnerUid:owner});
 const snap=snapshot();
 snap.receipt={intentId:stamp.intentId,exists:true,data:{intentId:stamp.intentId,kind:'daily',date:day,generation,revision:1,operation,
 payloadDigest:prepared.digest,committedAt:'2027-01-01T12:00:00.123456Z'}};
 const compare=()=>prepareTrustedPrimaryAttendancePlan({canonical:prepared.canonical,digest:prepared.digest,authenticatedOwnerUid:owner,snapshot:snap});
 snap.receipt.data.operation='op-wrong';expect(await compare()).toMatchObject({ok:false,reason:'intent-receipt-conflict'});
 snap.receipt.data.operation=operation;snap.receipt.data.committedAt='not-server-time';expect(await compare()).toMatchObject({ok:false,reason:'intent-receipt-conflict'});
});
test('malformed targeted remote hours or loss of original audit/financial metadata requires review',async()=>{
 expect(await run(record(),snapshot({...record(7,20),hoursWorked:'9'}))).toMatchObject({ok:false,reason:'remote-attendance-review'});
 expect(await run(record(8,20),snapshot({...record(7,10),miniImportAudit:{fixture:true}})))
   .toMatchObject({ok:false,reason:'attendance-audit-metadata-review'});
 expect(await run(record(8,20),snapshot({...record(7,10),positionAssignments:{'pos-a':{fictional:1}}})))
   .toMatchObject({ok:false,reason:'attendance-financial-metadata-review'});
});

test('a newer note must not silently drop a prior pending voice request',async()=>{
 const prior={...record(7,10),noteUpdatedAt:11,notes:'old',voiceNoteRequests:[{id:'voice-pending',status:'pending'}]};
 const newer={...record(8,20),noteUpdatedAt:22,notes:'new'};
 expect(await run(newer,snapshot(prior))).toMatchObject({ok:false,reason:'attendance-note-metadata-review',writeAuthorized:false});
 const retained=await run({...record(7,9),noteUpdatedAt:9,notes:'older'},snapshot(prior));
 expect(retained).toMatchObject({ok:true,writeAuthorized:false});
 expect(decodePrimaryCanonicalValue(retained.planCanonical).records[key].voiceNoteRequests).toEqual(prior.voiceNoteRequests);
});
test('a new Mini import cannot erase or replace an existing worksite override history',async()=>{
 const override={fromProjectId:'project-b',toProjectId:project,actorUid:owner,confirmedAt:10,previous:{hoursWorked:7}};
 const prior={...record(7,10),miniImportAudit:{source:'old',worksiteOverride:override}};
 const newer={...record(8,20),miniImportAudit:{source:'new'}};
 expect(await run(newer,snapshot(prior))).toMatchObject({ok:false,reason:'attendance-audit-metadata-review'});
 const preserved={...newer,miniImportAudit:{source:'new',worksiteOverride:{...override}}};
 const result=await run(preserved,snapshot(prior));expect(result.ok).toBe(true);
 expect(decodePrimaryCanonicalValue(result.planCanonical).records[key].miniImportAudit.worksiteOverride).toEqual(override);
});
test('a remote winner with malformed distribution, positions or note-card cannot become an approved day plan',async()=>{
 const older=record(8,10);
 for(const remote of [
   {...record(9,20),multiPosition:true,positionHours:[{positionId:'pos-a',hours:7,overtimeHours:0}]},
   {...record(9,20),selectedPosition:'unverified-pos'},
   {...record(9,20),noteCard:{folder:'active',pinned:false,updatedAt:20,unexpected:'keep'}}
 ]){
   expect(await run(older,snapshot(remote))).toMatchObject({ok:false,writeAuthorized:false});
 }
});

test('targeted remote and merged day use the same optional scalar types as original evidence',async()=>{
 for(const remote of [
   {...record(9,20),notes:123},
   {...record(9,20),multiPosition:'false'},
   {...record(9,20),isHoliday:'yes'},
   {...record(9,20),selectedPosition:0}
 ]){
   expect(await run(record(8,10),snapshot(remote))).toMatchObject({ok:false,reason:'remote-attendance-review',writeAuthorized:false});
 }
});
