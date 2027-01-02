import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {preparePrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
import {encodePrimaryCanonicalValue} from 'actual/services/PrimaryIntentCanonicalCodec.js';
import {inspectCommittedEffectForFixture,fingerprintPlannedEffectForFixture} from '../../qa/primary-generation-migration/committed-effect-fixture.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const root='projects/demo-fixture/databases/(default)/documents/users/fixture-owner',owner='fixture-owner',date='2027-01-01';
const t0='2027-01-01T10:00:00.000000Z',t1='2027-01-01T10:00:01.000000Z',t2='2027-01-01T10:00:02.000000Z';
const stamp={protocol:1,state:'bound',intentId:'intent-fixture',ownerUid:owner,ownerRevision:'owner-rev',datasetRevision:'data-rev',
 generation:'g-origin',activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:1,controlCount:2};
const wire=x=>typeof x==='number'?{integerValue:String(x)}:typeof x==='boolean'?{booleanValue:x}:x===null?{nullValue:null}:typeof x==='string'?{stringValue:x}:{mapValue:{fields:fields(x)}};
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,wire(v)]));
const doc=(name,data,stamp=t1)=>({readTime:t2,found:{name,createTime:stamp,updateTime:stamp,fields:fields(data)}});
const key='emp-'+date;
async function fixture(){
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',primaryIntent:{...stamp},
 originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:'worksite',defaultProjectId:'worksite'},ts:100,status:'pending',
  records:{[key]:{employeeId:'emp',date,projectId:'worksite',present:true,hoursWorked:8,overtimeHours:0,updatedAt:100,notes:'local note'}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});
 const marker={intentId:stamp.intentId,generation:stamp.generation,revision:1,operation:'op-origin',payloadDigest:prepared.digest};
 const receipt=doc(root+'/primaryIntentReceiptsV1/'+stamp.intentId,{...marker,kind:'daily',date});receipt.found.fields.committedAt={timestampValue:t1};
 const control=doc(root+'/primaryControlV1/control',{active:stamp.generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:'op-origin',revision:1,hash:stamp.controlHash,count:2},t0);
 const reservation=doc(root+'/primaryGenerationsV1/'+stamp.generation,{generation:stamp.generation,revision:1,operation:'op-origin'},t0);
 const output=doc(root+'/primaryGenerationsV1/'+stamp.generation+'/attendance/'+date,{date,deviceId:'fictional',_primaryIntent:marker,records:{
  [key]:{employeeId:'emp',date,projectId:'worksite',present:true,hoursWorked:9,overtimeHours:0,updatedAt:200,notes:'local note'},
  ['other-'+date]:{employeeId:'other',date,projectId:'other-worksite',present:true,hoursWorked:7,overtimeHours:0,updatedAt:100}
 }});output.found.fields.updatedAt={timestampValue:t1};
 return {row,expectedRoot:root,expectedOwnerUid:owner,expectedOperation:'op-origin',expectedReservationVersion:t0,originalReadTime:t0,
 observations:[receipt,control,reservation],dayObservation:output};
}
const record=o=>o.dayObservation.found.fields.records.mapValue.fields[key].mapValue.fields;
const verify=opts=>inspectCommittedEffectForFixture(opts);
test('diagnostic effect derives actual targeted committed record rather than input digest or another employee',async()=>{
 const o=await fixture(),before=JSON.stringify(o),res=await verify(o);
 expect(res).toMatchObject({matches:true,status:'latest-effect-candidate',retirementAuthorized:false,writeAuthorized:false});
 expect(res.effectDigest).toMatch(/^[a-f0-9]{64}$/);
 expect(res.effectDigest).not.toBe(o.observations[0].found.fields.payloadDigest.stringValue);
 expect(JSON.stringify(o)).toBe(before);
 const other=await fixture();other.dayObservation.found.fields.records.mapValue.fields['other-'+date].mapValue.fields.hoursWorked={integerValue:'20'};
 expect((await verify(other)).effectDigest).toBe(res.effectDigest);
 const target=await fixture();record(target).hoursWorked={integerValue:'10'};
 expect((await verify(target)).effectDigest).not.toBe(res.effectDigest);
});
test.each([
 ['different day header',o=>o.dayObservation.found.fields.date={stringValue:'2027-01-02'}],
 ['unknown day path',o=>o.dayObservation.found.name+='x'],
 ['later overwrite marker',o=>o.dayObservation.found.fields._primaryIntent.mapValue.fields.intentId={stringValue:'intent-later'}],
 ['unpaired physical write',o=>o.dayObservation.found.updateTime=t2],
 ['unpaired server timestamp',o=>o.dayObservation.found.fields.updatedAt={timestampValue:t2}],
 ['different snapshot',o=>o.dayObservation.readTime='2027-01-01T10:00:03.000000Z'],
 ['missing target',o=>delete o.dayObservation.found.fields.records.mapValue.fields[key]],
 ['target wrong owner/worksite',o=>record(o).projectId={stringValue:'other-worksite'}],
 ['target employee mismatch',o=>record(o).employeeId={stringValue:'other'}],
 ['malformed wire type',o=>record(o).hoursWorked={integerValue:'9',doubleValue:9}],
 ['receipt conflict',o=>o.observations[0].found.fields.payloadDigest={stringValue:'d'.repeat(64)}],
 ['generation rotation',o=>o.observations[1].found.fields.active={stringValue:'g-rotated'}]
])('%s requires review without any effect proof',async(_label,change)=>{
 const o=await fixture();change(o);const before=JSON.stringify(o),out=await verify(o);
 expect(out).toMatchObject({matches:false,retirementAuthorized:false,writeAuthorized:false});expect(out.effectDigest).toBeUndefined();expect(JSON.stringify(o)).toBe(before);
});

function logicalPlan(o){
 return {ownerUid:owner,generation:stamp.generation,revision:1,operation:'op-origin',intentId:stamp.intentId,
 payloadDigest:o.observations[0].found.fields.payloadDigest.stringValue,dateKey:date,records:{
 [key]:{employeeId:'emp',date,projectId:'worksite',present:true,hoursWorked:9,overtimeHours:0,updatedAt:200,notes:'local note'},
 ['other-'+date]:{employeeId:'other',date,projectId:'other-worksite',present:true,hoursWorked:7,overtimeHours:0,updatedAt:100}}};
}
const planned=(o,p)=>fingerprintPlannedEffectForFixture({row:o.row,expectedRoot:o.expectedRoot,expectedOwnerUid:o.expectedOwnerUid,
 expectedOperation:o.expectedOperation,planCanonical:encodePrimaryCanonicalValue(p)});
test('exact hypothetical plan fingerprint matches committed typed effect, not original input',async()=>{
 const o=await fixture(),p=logicalPlan(o),expected=await planned(o,p),actual=await verify(o);
 expect(expected).toMatchObject({matches:true,status:'planned-effect-candidate',effectDigest:actual.effectDigest,writeAuthorized:false,retirementAuthorized:false});
 expect(expected.effectDigest).not.toBe(p.payloadDigest);
 p.records['other-'+date].hoursWorked=20;expect((await planned(o,p)).effectDigest).toBe(expected.effectDigest);
 p.records[key].hoursWorked=10;expect((await planned(o,p)).effectDigest).not.toBe(expected.effectDigest);
});
test.each([
 ['other owner',p=>p.ownerUid='other'],['wrong original payload',p=>p.payloadDigest='f'.repeat(64)],
 ['wrong date',p=>p.dateKey='2027-01-02'],['wrong operation',p=>p.operation='op-other'],
 ['missing target',p=>delete p.records[key]],['wrong worksite',p=>p.records[key].projectId='other'],
 ['unsupported value',p=>p.records[key].extra=undefined]
])('planned %s holds without permission',async(_label,change)=>{
 const o=await fixture(),p=logicalPlan(o);change(p);expect(await planned(o,p)).toMatchObject({matches:false,writeAuthorized:false,retirementAuthorized:false});
});
