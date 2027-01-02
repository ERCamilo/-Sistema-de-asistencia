import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue,canonicalPrimaryDigest} from 'actual/services/PrimaryIntentCanonicalCodec.js';
import {preparePrimaryAttendanceIntent,verifyPrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const owner='fixture-owner',date='2026-12-21',employee='employee-1';
function fixture(){
 const stamp={protocol:1,state:'bound',intentId:'intent-fixture',ownerUid:owner,ownerRevision:'owner-rev',datasetRevision:'dataset-rev',
  generation:'g-fixture',activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:3,controlCount:1};
 const record={employeeId:employee,date,projectId:'project-1',present:true,hoursWorked:8,overtimeHours:2,
  updatedAt:123,deletedAt:null,notes:'nota',positionHours:[{positionId:'pos1',hours:8,overtimeHours:2}],
  miniImportAudit:{source:'fictional',extra:undefined},noteCard:{createdAt:new Date('2026-12-21T09:00:00.000Z')}};
 return {key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:456,originalKind:'daily',
  originalEntry:{kind:'daily',dateKey:date,records:{[employee+'-'+date]:record},
    scope:{enabled:true,projectId:'project-1',defaultProjectId:'project-1'},ts:456,status:'pending'},primaryIntent:stamp};
}
const prepare=row=>preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});
const recordOf=row=>row.originalEntry.records[employee+'-'+date];
test('canonical encoding distinguishes null/undefined, Date/string, -0/0 and array/object; stable object order',async()=>{
 const value={z:undefined,a:[null,new Date('2026-12-21T00:00:00Z'),-0,'é',false]};
 const reordered={a:value.a,z:undefined};
 const x=encodePrimaryCanonicalValue(value),y=encodePrimaryCanonicalValue(reordered);
 expect(x).toBe(y);const round=decodePrimaryCanonicalValue(x);
 expect(round.z).toBeUndefined();expect(Object.hasOwn(round,'z')).toBe(true);
 expect(round.a[1]).toEqual(value.a[1]);expect(Object.is(round.a[2],-0)).toBe(true);
 for(const [a,b] of [[null,undefined],[new Date('2026-12-21T00:00:00Z'),'2026-12-21T00:00:00.000Z'],[-0,0],[[1],{'0':1}]])
    expect(encodePrimaryCanonicalValue(a)).not.toBe(encodePrimaryCanonicalValue(b));
 expect(await canonicalPrimaryDigest(x)).toMatch(/^[0-9a-f]{64}$/);
});
test('canonical decoder refuses equivalent but non-canonical text, duplicate keys and malformed values',()=>{
 const text=encodePrimaryCanonicalValue({a:1});
 for(const invalid of [' '+text,JSON.stringify(['o',[['a',['n','1']],['a',['n','1']]]]),JSON.stringify(['n','01']),JSON.stringify(['d','2026-02-30T00:00:00.000Z'])])
    expect(()=>decodePrimaryCanonicalValue(invalid)).toThrow();
});
test('unsupported, cyclic, accessor, sparse, unsafe, or over-budget values are rejected without executing getters',()=>{
 const get=jest.fn(()=>1),accessor={};Object.defineProperty(accessor,'x',{get,enumerable:true});
 const cycle={};cycle.self=cycle;
 for(const value of [accessor,cycle,[,1],new Map(),NaN,Infinity,Symbol('x'),JSON.parse('{"__proto__":1}')])
    expect(()=>encodePrimaryCanonicalValue(value)).toThrow();
 expect(get).not.toHaveBeenCalled();expect(()=>encodePrimaryCanonicalValue('x'.repeat(100),{maxBytes:32})).toThrow();
});
test('actual durable envelope preserves all original metadata, is independent of local queue key, and is re-verified from transmitted content',async()=>{
 const row=fixture(),prepared=await prepare(row);
 expect(prepared).toMatchObject({ok:true,writeAuthorized:false,digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
 row.key=777;expect((await prepare(row)).digest).toBe(prepared.digest);
 const verified=await verifyPrimaryAttendanceIntent({canonical:prepared.canonical,digest:prepared.digest,expectedOwnerUid:owner});
 expect(verified).toMatchObject({ok:true,writeAuthorized:false,digest:prepared.digest});
 const decoded=decodePrimaryCanonicalValue(verified.canonical);
 expect(decoded.originalEntry.records[employee+'-'+date]).toEqual(recordOf(row));
 expect(Object.hasOwn(decoded.originalEntry.records[employee+'-'+date].miniImportAudit,'extra')).toBe(true);
 expect(verified.envelope).toBeUndefined();
});
test('client digest must match the actual canonical content and account; changes to original hours or timestamp cannot pass',async()=>{
 const row=fixture(),a=await prepare(row);
 recordOf(row).hoursWorked=9;const b=await prepare(row);
 expect(b.digest).not.toBe(a.digest);
 expect(await verifyPrimaryAttendanceIntent({canonical:b.canonical,digest:a.digest,expectedOwnerUid:owner})).toMatchObject({ok:false,writeAuthorized:false});
 expect(await verifyPrimaryAttendanceIntent({canonical:a.canonical,digest:a.digest,expectedOwnerUid:'another-account'})).toMatchObject({ok:false,writeAuthorized:false});
 row.originalEntry.ts=457;row.ts=457;expect((await prepare(row)).digest).not.toBe(b.digest);
});
test('wrong worksite, impossible day, inconsistent employee key, invalid hours and unbound origin are held',async()=>{
 const variants=[
    row=>{recordOf(row).projectId='other-project';},
    row=>{row.originalEntry.dateKey='2026-02-30';},
    row=>{row.originalEntry.records['incorrect']=recordOf(row);delete row.originalEntry.records[employee+'-'+date];},
    row=>{recordOf(row).hoursWorked=-1;},
    row=>{row.primaryIntent.state='unverified';},
    row=>{row.originalEntry.scope=null;},
    row=>{recordOf(row).date='2026-12-22';}
 ];
 for(const change of variants){const row=fixture();change(row);expect(await prepare(row)).toMatchObject({ok:false,writeAuthorized:false});}
});
test('authoritative validation rejects forged valid hash over wrong scope, not just mismatched digest',async()=>{
 const row=fixture(),original=await prepare(row);expect(original.ok).toBe(true);
 const envelope=decodePrimaryCanonicalValue(original.canonical);
 envelope.originalEntry.records[employee+'-'+date].projectId='other-project';
 const text=encodePrimaryCanonicalValue(envelope),digest=await canonicalPrimaryDigest(text);
 expect(await verifyPrimaryAttendanceIntent({canonical:text,digest,expectedOwnerUid:owner})).toMatchObject({ok:false,writeAuthorized:false});
});

test('aggregate text budget and Date accessors are refused before assembling excessive content',()=>{
 const get=jest.fn(()=>()=>0),date=new Date('2026-12-21T00:00:00Z');
 Object.defineProperty(date,'getTime',{get});
 expect(()=>encodePrimaryCanonicalValue(date)).toThrow();expect(get).not.toHaveBeenCalled();
 expect(()=>encodePrimaryCanonicalValue(['x'.repeat(60),'y'.repeat(60)],{maxBytes:100})).toThrow();
});
test('absence/tombstone and explicit single-worksite legacy scope retain original evidence rather than substituting live scope',async()=>{
 const row=fixture();const rec=recordOf(row);
 rec.present=false;rec.hoursWorked=0;rec.overtimeHours=0;rec.deletedAt=456;
 row.originalEntry.scope={enabled:false,projectId:null,defaultProjectId:null};
 const prepared=await prepare(row);expect(prepared.ok).toBe(true);
 expect(decodePrimaryCanonicalValue(prepared.canonical).originalEntry.records[employee+'-'+date].deletedAt).toBe(456);
});
