import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {encodePrimaryCanonicalValue as encode,decodePrimaryCanonicalValue as decode,canonicalPrimaryDigest} from 'actual/services/PrimaryIntentCanonicalCodec.js';
import {preparePrimaryCatalogIntent,verifyPrimaryCatalogIntent,prepareTrustedPrimaryCatalogPlan} from 'actual/services/PrimaryCatalogIntentPlan.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const owner='fixture-owner',project='worksite-a';
function fixture(){
 const position={id:'position-a',name:'Ayudante',projectId:project,active:true,updatedAt:50,color:'blue',icon:null,
   salaryConfig:{amount:100,period:'day',workDays:[1,2]},baseSalary:100,hourlyRate:12.5,leaderId:'leader-a',
   restDayFactor:2,statusHistory:[],customMetadata:{preserve:'yes'}};
 const leader={id:'leader-a',number:'01',name:'Líder',projectId:project,active:true,updatedAt:50,phone:'',email:'',notes:'',icon:null,restDayFactor:2};
 const stamp={protocol:1,state:'bound',intentId:'intent-example',ownerUid:owner,ownerRevision:'o',datasetRevision:'d',generation:'g-demo',activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:2,controlCount:4};
 const entry={kind:'entities',employees:[],positions:[{...position,updatedAt:60,color:'green'}],leaders:[{...leader,updatedAt:60,notes:'nota nueva'}],schemaVersion:4,
  ts:70,status:'pending',scope:{enabled:true,projectId:project,defaultProjectId:project}};
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:70,originalKind:'entities',originalEntry:entry,primaryIntent:stamp};
 const observed={ownerUid:owner,control:{active:'g-demo',activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:'op-demo',revision:2,hash:'b'.repeat(64),count:4},
  reservation:{generation:'g-demo',revision:2,operation:'op-demo'},project:{id:project,status:'active'},defaultProjectId:project,
  receipt:{intentId:'intent-example',exists:false,data:null},positions:{'position-a':position},leaders:{'leader-a':leader}};
 return decode(encode({row,observed}));
}
const prepare=row=>preparePrimaryCatalogIntent({row,expectedOwnerUid:owner});
async function plan(f){
 const prepared=await prepare(f.row);
 expect(prepared.ok).toBe(true);
 return prepareTrustedPrimaryCatalogPlan({...prepared,authenticatedOwnerUid:owner,observed:f.observed});
}
test('exact catalog envelope preserves whole original and independent local queue key',async()=>{
 const f=fixture(),p=await prepare(f.row);expect(p.ok).toBe(true);f.row.key=9;
 expect((await prepare(f.row)).digest).toBe(p.digest);
 expect(decode(p.canonical).originalEntry).toEqual(f.row.originalEntry);
 expect(await verifyPrimaryCatalogIntent({...p,expectedOwnerUid:owner})).toMatchObject({ok:true,writeAuthorized:false});
 expect(await verifyPrimaryCatalogIntent({...p,expectedOwnerUid:'other'})).toMatchObject({ok:false,writeAuthorized:false});
});
test('only existing cosmetic changes are proposed, with full unaltered financial content; inputs unchanged',async()=>{
 const f=fixture(),before=encode(f),result=await plan(f);
 expect(result).toMatchObject({ok:true,status:'proposed',writeAuthorized:false});
 expect(decode(result.canonicalChanges)).toEqual({positions:f.row.originalEntry.positions,leaders:f.row.originalEntry.leaders});
 expect(encode(f)).toBe(before);expect(Object.isFrozen(result)).toBe(true);
});
test('mixed employee batch is held as a whole rather than silently stripping employee rows',async()=>{
 const f=fixture();f.row.originalEntry.employees=[{id:'employee',loanLedger:[]}];
 expect(await prepare(f.row)).toMatchObject({ok:false,reason:'catalog-mixed-entities-review',writeAuthorized:false});
});
test.each([
 e=>delete e.scope,e=>e.scope.enabled=false,e=>e.scope.defaultProjectId='',e=>e.schemaVersion=999,
 e=>e.positions[0].projectId='worksite-b',e=>delete e.leaders[0].projectId,
 e=>e.positions.push(e.positions[0]),e=>{e.positions=[];e.leaders=[];},
 e=>e.positions[0].unknown=undefined,e=>e.leaders[0].updatedAt=-1,e=>e.leaders[0].deleted=true
])('unscoped, malformed, duplicate, or non-wire entities fail without normalization %#',async change=>{
 const f=fixture();change(f.row.originalEntry);expect(await prepare(f.row)).toMatchObject({ok:false,writeAuthorized:false});
});
test.each([
 f=>f.row.originalEntry.positions[0].salaryConfig.amount=200,
 f=>f.row.originalEntry.positions[0].hourlyRate=20,
 f=>f.row.originalEntry.positions[0].leaderId='different',
 f=>f.row.originalEntry.positions[0].name='Otro puesto',
 f=>f.row.originalEntry.positions[0].active=false,
 f=>f.row.originalEntry.leaders[0].restDayFactor=3,
 f=>f.row.originalEntry.leaders[0].number='02',
 f=>delete f.row.originalEntry.positions[0].customMetadata,
 f=>f.row.originalEntry.positions[0].customMetadata.preserve='no',
 f=>f.row.originalEntry.positions[0].icon={name:'ambiguous'}
])('changes beyond cosmetic allowlist hold the entire bundle %#',async change=>{
 const f=fixture();change(f);expect(await plan(f)).toMatchObject({ok:false,reason:'catalog-field-review',writeAuthorized:false});
});
test.each([
 f=>delete f.observed.positions['position-a'],
 f=>f.observed.leaders['leader-a'].projectId='worksite-b',
 f=>f.observed.positions['position-a'].updatedAt=60,
 f=>f.observed.positions['position-a'].updatedAt=70,
 f=>f.observed.project.status='paused',
 f=>f.observed.control.hash='c'.repeat(64),
 f=>f.observed.control.phase='staging',
 f=>f.observed.reservation.operation='op-other',
 f=>f.observed.defaultProjectId='worksite-b',
 f=>f.observed.receipt.exists=true,
 f=>f.observed.ownerUid='other'
])('missing target, concurrent remote change, stale scope, or ambiguous receipt hold %#',async change=>{
 const f=fixture();change(f);expect(await plan(f)).toMatchObject({ok:false,writeAuthorized:false});
});
test('exact unchanged rows are identified but never acknowledged or written',async()=>{
 const f=fixture();f.row.originalEntry.positions=[f.observed.positions['position-a']];f.row.originalEntry.leaders=[f.observed.leaders['leader-a']];
 const p=await plan(f);expect(p).toMatchObject({ok:true,status:'unchanged',writeAuthorized:false});expect(decode(p.canonicalChanges)).toEqual({positions:[],leaders:[]});
});
test('valid digest of mixed scope is still held; altered content with prior digest is not accepted',async()=>{
 const f=fixture(),p=await prepare(f.row);const changed=decode(p.canonical);
 changed.originalEntry.leaders[0].notes='different';
 const text=encode(changed);
 expect(await verifyPrimaryCatalogIntent({canonical:text,digest:p.digest,expectedOwnerUid:owner})).toMatchObject({ok:false,writeAuthorized:false});
 changed.originalEntry.employees=[{id:'employee'}];const mixed=encode(changed);
 expect(await verifyPrimaryCatalogIntent({canonical:mixed,digest:await canonicalPrimaryDigest(mixed),expectedOwnerUid:owner})).toMatchObject({ok:false,writeAuthorized:false});
});
test('snapshot is taken before async hashing, later user mutation cannot change selected plan',async()=>{
 const f=fixture(),p=await prepare(f.row);
 const promise=prepareTrustedPrimaryCatalogPlan({...p,authenticatedOwnerUid:owner,observed:f.observed});
 f.observed.positions['position-a'].hourlyRate=999;
 const result=await promise;expect(result.ok).toBe(true);expect(decode(result.canonicalChanges).positions[0].hourlyRate).toBe(12.5);
});
