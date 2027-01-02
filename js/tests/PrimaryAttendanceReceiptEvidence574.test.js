import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {preparePrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
import {inspectPrimaryAttendanceReceiptEvidenceForLab} from 'actual/services/PrimaryAttendanceReceiptEvidence.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const root='projects/demo-fixture/databases/(default)/documents/users/fixture-owner',owner='fixture-owner',date='2027-01-01';
const t0='2027-01-01T10:00:00.000000Z',t1='2027-01-01T10:00:01.000000Z',t2='2027-01-01T10:00:02.000000Z';
const stamp={protocol:1,state:'bound',intentId:'intent-test',ownerUid:owner,ownerRevision:'owner-revision',datasetRevision:'dataset-revision',
 generation:'g-origin',activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:3,controlCount:5};
const wire=x=>typeof x==='number'?{integerValue:String(x)}:{stringValue:x};
const wireFields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,wire(v)]));
const document=(name,data)=>({readTime:t2,found:{name,createTime:t1,updateTime:t1,fields:wireFields(data)}});
async function fixture(){
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',primaryIntent:{...stamp},
  originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:'worksite',defaultProjectId:'worksite'},status:'pending',ts:100,
   records:{['emp-'+date]:{employeeId:'emp',date,projectId:'worksite',present:true,hoursWorked:8,overtimeHours:2,updatedAt:100}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});
 const control=document(root+'/primaryControlV1/control',{active:stamp.generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:'op-origin',revision:3,hash:stamp.controlHash,count:5});
 const reservation=document(root+'/primaryGenerationsV1/'+stamp.generation,{generation:stamp.generation,revision:3,operation:'op-origin'});
 const receipt=document(root+'/primaryIntentReceiptsV1/'+stamp.intentId,{intentId:stamp.intentId,kind:'daily',date,generation:stamp.generation,revision:3,operation:'op-origin',payloadDigest:prepared.digest});
 receipt.found.fields.committedAt={timestampValue:t1};
 control.found.createTime=control.found.updateTime=t0;reservation.found.createTime=reservation.found.updateTime=t0;
 return {row,expectedRoot:root,expectedOwnerUid:owner,expectedOperation:'op-origin',expectedReservationVersion:t0,originalReadTime:t0,observations:[receipt,control,reservation]};
}
const run=opts=>inspectPrimaryAttendanceReceiptEvidenceForLab(opts);
test('exact immutable receipt and same original control at one fresh instant are evidence only',async()=>{
 const options=await fixture(),before=JSON.stringify(options),result=await run(options);
 expect(result).toMatchObject({matches:true,reason:'receipt-evidence-matches',writeAuthorized:false,retirementAuthorized:false});
 expect(JSON.stringify(options)).toBe(before);
});
test.each([
 ['receipt wrong path',o=>o.observations[0].found.name=root+'/primaryIntentReceiptsV1/intent-other'],
 ['receipt wrong owner',o=>o.observations[0].found.name=o.observations[0].found.name.replace(owner,'other-owner')],
 ['receipt absent',o=>o.observations[0]={missing:o.observations[0].found.name,readTime:t2}],
 ['duplicate observation',o=>o.observations[2]=o.observations[1]],
 ['missing reservation',o=>o.observations.pop()],
 ['split readTime',o=>o.observations[1].readTime='2027-01-01T10:00:03.000000Z'],
 ['changed payload',o=>o.row.originalEntry.records['emp-'+date].hoursWorked=9],
 ['wrong date',o=>o.observations[0].found.fields.date={stringValue:'2027-01-02'}],
 ['wrong receipt revision',o=>o.observations[0].found.fields.revision={integerValue:'4'}],
 ['wrong reservation version',o=>o.expectedReservationVersion='2027-01-01T09:59:59.000000Z'],
 ['missing reservation version',o=>delete o.expectedReservationVersion],
 ['reservation changed with identical fields',o=>o.observations[2].found.updateTime=t1],
 ['reservation recreated with identical fields',o=>o.observations[2].found.createTime=o.observations[2].found.updateTime=t1],
 ['control changed since origin with identical fields',o=>o.observations[1].found.updateTime=t1],
 ['wrong reservation operation',o=>o.observations[2].found.fields.operation={stringValue:'op-other'}],
 ['rotated generation',o=>o.observations[1].found.fields.active={stringValue:'g-new'}],
 ['unknown control field',o=>o.observations[1].found.fields.unexpected={booleanValue:true}],
 ['wrong control hash',o=>o.observations[1].found.fields.hash={stringValue:'c'.repeat(64)}],
 ['receipt modified after creation',o=>o.observations[0].found.updateTime=t2],
 ['wrong timestamp type',o=>o.observations[0].found.fields.committedAt={stringValue:t1}],
 ['future commit',o=>o.observations[0].found.fields.committedAt={timestampValue:'2027-01-01T10:00:10.000000Z'}],
 ['stale receipt',o=>o.originalReadTime=t1],
 ['incorrect expected root',o=>o.expectedRoot=root.replace(owner,'other-owner')],
 ['wrong intended operation',o=>o.expectedOperation='op-other'],
 ['unsupported legacy',o=>Object.assign(o.row.primaryIntent,{generation:'legacy',activeKind:'legacy',controlHash:null,controlCount:null,controlRevision:null})]
])('%s holds without write or retirement permission',async(_name,change)=>{
 const options=await fixture();change(options);const before=JSON.stringify(options);
 expect(await run(options)).toMatchObject({matches:false,writeAuthorized:false,retirementAuthorized:false});
 expect(JSON.stringify(options)).toBe(before);
});
