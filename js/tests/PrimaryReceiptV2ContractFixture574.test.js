import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {preparePrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
import {inspectPrimaryReceiptV2ContractForFixture} from '../../qa/primary-generation-migration/receipt-v2-contract-fixture.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const owner='fixture-owner',root='projects/demo-fixture/databases/(default)/documents/users/'+owner,date='2027-01-01';
const times=n=>'2027-01-01T10:00:'+String(n).padStart(2,'0')+'.000000Z',t0=times(0),t1=times(1),t2=times(2),t3=times(3);
const sha=x=>x.repeat(64);
const stamp={protocol:1,state:'bound',intentId:'intent-v2',ownerUid:owner,ownerRevision:'fixture-owner-rev',datasetRevision:'fixture-dataset',
 generation:'g-original',activeKind:'replace',receiptDigest:sha('a'),controlHash:sha('b'),controlRevision:1,controlCount:2};
const wire=x=>typeof x==='number'?{integerValue:String(x)}:typeof x==='string'?{stringValue:x}:{mapValue:{fields:fields(x)}};
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,wire(v)]));
const document=(name,data,stamp=t0)=>({readTime:t3,found:{name,createTime:stamp,updateTime:stamp,fields:fields(data)}});
async function fixture(){
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',primaryIntent:{...stamp},
 originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:'worksite',defaultProjectId:'worksite'},status:'pending',ts:100,
 records:{['emp-'+date]:{employeeId:'emp',date,projectId:'worksite',present:true,hoursWorked:8,overtimeHours:0,updatedAt:100}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});
 const receipt=document(root+'/primaryIntentReceiptsV2/'+stamp.intentId,{protocol:'primary-attendance-receipt-v2',effectVersion:1,
 intentId:stamp.intentId,kind:'daily',date,projectId:'worksite',generation:stamp.generation,revision:1,operation:'op-original',
 payloadDigest:prepared.digest,effectDigest:sha('c'),targetedCount:1,outcome:{received:1,changed:1,keptRemote:0,added:0,untouched:2}},t1);
 receipt.found.fields.committedAt={timestampValue:t1};
 const control=document(root+'/primaryControlV1/control',{active:stamp.generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:'op-original',revision:1,hash:stamp.controlHash,count:2});
 const reservation=document(root+'/primaryGenerationsV1/'+stamp.generation,{generation:stamp.generation,revision:1,operation:'op-original'});
 return {row,expectedRoot:root,expectedOwnerUid:owner,expectedOperation:'op-original',expectedReservationVersion:t0,originalReadTime:t0,expectedEffectDigest:sha('c'),observations:[receipt,control,reservation]};
}
const check=o=>inspectPrimaryReceiptV2ContractForFixture(o);
const noAuthority=r=>expect(r).toMatchObject({writeAuthorized:false,resendAuthorized:false,retirementAuthorized:false});
const rotate=o=>{const d=o.observations[1].found;d.updateTime=t2;Object.assign(d.fields,fields({active:'g-next',operation:'op-next',revision:2,hash:sha('e'),count:3}));};
test('exact v2 candidate records input and result separately; never authority',async()=>{
 const o=await fixture(),before=JSON.stringify(o),r=await check(o);
 expect(r).toMatchObject({matches:true,status:'same-generation-effect-candidate',effectDigest:sha('c'),effectMatchesExpected:true,targetedCount:1});
 expect(r.inputDigest).not.toBe(r.effectDigest);noAuthority(r);expect(JSON.stringify(o)).toBe(before);
});
test('current generation rotated: exact old v2 receipt is historical only, no inclusion assertion',async()=>{
 const o=await fixture();rotate(o);const r=await check(o);
 expect(r).toMatchObject({matches:true,status:'historical-effect-candidate',inclusionProven:false,effectDigest:sha('c')});noAuthority(r);
});
test('original expected effect unknown is never reported as matched',async()=>{
 const o=await fixture();o.expectedEffectDigest=null;
 const r=await check(o);expect(r).toMatchObject({matches:true,effectMatchesExpected:null,inclusionProven:false});noAuthority(r);
});
test.each([
 ['legacy receipt path',o=>o.observations[0].found.name=o.observations[0].found.name.replace('V2','V1')],
 ['v1 shape on v2 path',o=>{for(const k of ['protocol','effectVersion','projectId','effectDigest','targetedCount','outcome'])delete o.observations[0].found.fields[k];}],
 ['wrong version',o=>o.observations[0].found.fields.effectVersion={integerValue:'2'}],
 ['unexpected extra',o=>o.observations[0].found.fields.extra={stringValue:'extra'}],
 ['wrong account',o=>o.expectedRoot=root.replace(owner,'other')],
 ['wrong worksite',o=>o.observations[0].found.fields.projectId={stringValue:'other'}],
 ['payload mismatch',o=>o.observations[0].found.fields.payloadDigest={stringValue:sha('d')}],
 ['effect mismatch',o=>o.observations[0].found.fields.effectDigest={stringValue:sha('d')}],
 ['target count mismatch',o=>o.observations[0].found.fields.targetedCount={integerValue:'2'}],
 ['outcome received mismatch',o=>o.observations[0].found.fields.outcome.mapValue.fields.received={integerValue:'2'}],
 ['invalid outcome changed+kept',o=>o.observations[0].found.fields.outcome.mapValue.fields.keptRemote={integerValue:'1'}],
 ['invalid outcome added greater than changed',o=>o.observations[0].found.fields.outcome.mapValue.fields.added={integerValue:'2'}],
 ['negative outcome',o=>o.observations[0].found.fields.outcome.mapValue.fields.untouched={integerValue:'-1'}],
 ['invalid numeric wire',o=>o.observations[0].found.fields.targetedCount={doubleValue:1}],
 ['receipt physically changed',o=>o.observations[0].found.updateTime=t2],
 ['invalid receipt timestamp',o=>o.observations[0].found.fields.committedAt={stringValue:t1}],
 ['receipt older than origin',o=>o.originalReadTime=t1],
 ['split snapshot',o=>o.observations[2].readTime=t2],
 ['reservation recreation',o=>o.observations[2].found.createTime=o.observations[2].found.updateTime=t1],
 ['same control rewritten after origin',o=>o.observations[1].found.updateTime=t2],
 ['rotated control before original receipt',o=>{rotate(o);o.observations[1].found.updateTime=t0;}],
 ['rotated control wrong revision',o=>{rotate(o);o.observations[1].found.fields.revision={integerValue:'1'};}],
 ['rotation not committed',o=>{rotate(o);o.observations[1].found.fields.phase={stringValue:'preparing'};}],
 ['missing receipt',o=>o.observations[0]={readTime:t3,missing:o.observations[0].found.name}]
])('%s requires review',async(_label,mutate)=>{
 const o=await fixture();mutate(o);const before=JSON.stringify(o),r=await check(o);
 expect(r.matches).toBe(false);expect(r.effectDigest).toBeUndefined();noAuthority(r);expect(JSON.stringify(o)).toBe(before);
});
