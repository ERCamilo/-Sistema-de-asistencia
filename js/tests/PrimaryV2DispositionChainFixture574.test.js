import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {preparePrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
import {buildDispositionManifestForFixture} from '../../qa/primary-generation-migration/disposition-manifest-fixture.js';
import {inspectV2DispositionChainForFixture} from '../../qa/primary-generation-migration/v2-disposition-chain-fixture.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const owner='fixture-owner',root='projects/demo-fixture/databases/(default)/documents/users/'+owner,date='2027-01-01';
const ts=n=>'2027-01-01T10:00:'+String(n).padStart(2,'0')+'.000000Z',sha=x=>x.repeat(64),intentId='intent-origin';
const gen=(generation,revision,operation,reservationVersion)=>({generation,revision,operation,reservationVersion});
const a=gen('g-a',1,'op-a',ts(0)),b=gen('g-b',2,'op-b',ts(3)),c=gen('g-c',3,'op-c',ts(7));
const wire=x=>typeof x==='number'?{integerValue:String(x)}:typeof x==='string'?{stringValue:x}:{mapValue:{fields:fields(x)}};
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,wire(v)]));
const doc=(name,data,created=ts(0),updated=created)=>({readTime:ts(12),found:{name,createTime:created,updateTime:updated,fields:fields(data)}});
const controlFor=g=>({active:g.generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:g.operation,revision:g.revision,
 hash:g.generation==='g-a'?sha('b'):sha('f'),count:2});
async function fixture({kind='retained',firstKind='retained'}={}){
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',
 primaryIntent:{protocol:1,state:'bound',intentId,ownerUid:owner,ownerRevision:'owner-rev',datasetRevision:'dataset',
 generation:a.generation,activeKind:'replace',receiptDigest:sha('a'),controlHash:sha('b'),controlRevision:1,controlCount:2},
 originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:'worksite',defaultProjectId:'worksite'},status:'pending',ts:100,
 records:{['emp-'+date]:{employeeId:'emp',date,projectId:'worksite',present:true,hoursWorked:8,overtimeHours:0,updatedAt:100}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});
 const receipt=doc(root+'/primaryIntentReceiptsV2/'+intentId,{protocol:'primary-attendance-receipt-v2',effectVersion:1,intentId,kind:'daily',date,projectId:'worksite',
 generation:a.generation,revision:1,operation:a.operation,payloadDigest:prepared.digest,effectDigest:sha('c'),targetedCount:1,
 outcome:{received:1,changed:1,keptRemote:0,added:0,untouched:1}},ts(1));receipt.found.fields.committedAt={timestampValue:ts(1)};
 const control=doc(root+'/primaryControlV1/control',controlFor(c),ts(0),ts(9));
 const reservation=doc(root+'/primaryGenerationsV1/'+a.generation,{generation:a.generation,revision:a.revision,operation:a.operation});
 const currentReservation=doc(root+'/primaryGenerationsV1/'+c.generation,{generation:c.generation,revision:c.revision,operation:c.operation},ts(7));
 const receiptOptions={row,expectedRoot:root,expectedOwnerUid:owner,expectedOperation:a.operation,expectedReservationVersion:ts(0),originalReadTime:ts(0),
 expectedEffectDigest:sha('c'),observations:[receipt,control,reservation]};
 const h=(from,to,f,p,u,targetDigest)=>({root,ownerUid:owner,from,to,freezeAt:ts(f),pinnedAt:ts(p),sealedAt:ts(p),sourceDigest:sha('d'),targetDigest});
 const entry=k=>({intentId,payloadDigest:prepared.digest,originalReceiptVersion:ts(1),sourceEffectDigest:sha('c'),
 targetEffectDigest:k==='retained'?sha('c'):k==='superseded'?sha('e'):null,kind:k,resolutionId:k==='retained'||k==='unknown'?null:'resolution-fixture'});
 const make=async(header,k,physical)=>{
  const entries=[entry(k),{...entry('retained'),intentId:'intent-other'}],built=await buildDispositionManifestForFixture({header,entries,requestedIntentId:intentId});
  expect(built.ok).toBe(true);
  const publicationObservation=doc(root+'/primaryDispositionManifestsV1/'+header.to.operation,
   {protocol:'fixture-disposition-publication-v1',ownerUid:owner,generation:header.to.generation,revision:header.to.revision,operation:header.to.operation,
    headerDigest:built.headerDigest,manifestDigest:built.manifestDigest,count:built.count},physical);
  publicationObservation.found.fields.committedAt={timestampValue:header.sealedAt};
  return {header,publicationObservation,proof:built.proof};
 };
 const transitionProofs=[await make(h(a,b,2,4,5,sha('e')),firstKind,ts(5)),await make(h(b,c,6,8,9,sha('f')),kind,ts(9))];
 return JSON.parse(JSON.stringify({receiptOptions,currentReservation,transitionProofs}));
}
const noAuth=r=>expect(r).toMatchObject({inclusionAuthorized:false,retirementAuthorized:false,resendAuthorized:false,writeAuthorized:false});
const check=o=>inspectV2DispositionChainForFixture(o);
test('exact v2 historical result linked to two hypothetical presence proofs and physical current reservation is retained candidate only',async()=>{
 const o=await fixture(),before=JSON.stringify(o),r=await check(o);
 expect(r).toMatchObject({status:'retained-candidate',hops:2});noAuth(r);expect(JSON.stringify(o)).toBe(before);
});
test('explicit excluded or superseded history remains review through further hops',async()=>{
 for(const [options,status] of [[{firstKind:'excluded'},'excluded-needs-review'],[{kind:'superseded'},'superseded-needs-review']]){
  const r=await check(await fixture(options));expect(r.status).toBe(status);noAuth(r);
 }
});
test('same generation has no transition proof and remains diagnostic',async()=>{
 const o=await fixture();o.receiptOptions.observations[1]=doc(root+'/primaryControlV1/control',controlFor(a));
 o.currentReservation=null;o.transitionProofs=[];
 const r=await check(o);expect(r.status).toBe('same-generation-observation');noAuth(r);
});
test.each([
 ['missing link',o=>o.transitionProofs.shift()],
 ['false manifest digest',o=>o.transitionProofs[1].publicationObservation.found.fields.manifestDigest={stringValue:sha('a')}],
 ['publication header digest mismatch',o=>o.transitionProofs[1].publicationObservation.found.fields.headerDigest={stringValue:sha('a')}],
 ['publication wrong path',o=>o.transitionProofs[1].publicationObservation.found.name=root+'/primaryDispositionManifestsV1/op-other'],
 ['publication physical rewrite',o=>o.transitionProofs[1].publicationObservation.found.updateTime=ts(10)],
 ['publication wrong owner',o=>o.transitionProofs[1].publicationObservation.found.fields.ownerUid={stringValue:'other-owner'}],
 ['publication split snapshot',o=>o.transitionProofs[0].publicationObservation.readTime=ts(11)],
 ['publication committedAt wrong type',o=>o.transitionProofs[0].publicationObservation.found.fields.committedAt={stringValue:ts(4)}],
 ['publication timestamp after physical commit',o=>o.transitionProofs[0].publicationObservation.found.fields.committedAt={timestampValue:ts(6)}],
 ['publication predates sealed header',o=>o.transitionProofs[0].publicationObservation.found.fields.committedAt={timestampValue:ts(3)}],
 ['entry changed',o=>o.transitionProofs[0].proof.entry.payloadDigest=sha('a')],
 ['another receipt',o=>o.receiptOptions.observations[0].found.fields.effectDigest={stringValue:sha('a')}],
 ['wrong current reservation path',o=>o.currentReservation.found.name=root+'/primaryGenerationsV1/g-other'],
 ['current reservation physically changed',o=>o.currentReservation.found.updateTime=ts(8)],
 ['current reservation wrong revision',o=>o.currentReservation.found.fields.revision={integerValue:'2'}],
 ['split snapshot',o=>o.currentReservation.readTime=ts(11)],
 ['target hash not current control',o=>o.receiptOptions.observations[1].found.fields.hash={stringValue:sha('e')}],
 ['publication version not current control',o=>o.receiptOptions.observations[1].found.updateTime=ts(10)],
 ['current receipt missing',o=>o.receiptOptions.observations[0]={readTime:ts(12),missing:root+'/primaryIntentReceiptsV2/'+intentId}],
 ['current reservation absent',o=>o.currentReservation=null]
])('%s holds',async(_name,change)=>{
 const o=await fixture();change(o);const r=await check(o);expect(r.status).toBe('unknown-needs-review');noAuth(r);
});

test('presealed header uses known time, publication physical commit assigned separately',async()=>{
 const o=await fixture();
 expect(o.transitionProofs[1].header.sealedAt).toBe(ts(8));
 expect(o.transitionProofs[1].publicationObservation.found.createTime).toBe(ts(9));
 const r=await check(o);expect(r.status).toBe('retained-candidate');noAuth(r);
});

// Boundary composition: actual R25 synthetic evidence, not a real service.
test('status endpoint returns a compact diagnostic and checks the exact original receipt scope',async()=>{
 const {createReceiptStatusEndpointFixture}=await import('../../qa/primary-generation-migration/receipt-status-endpoint-fixture.js');
 const evidence=await fixture();
 const payloadDigest=evidence.receiptOptions.observations[0].found.fields.payloadDigest.stringValue;
 const principal={uid:owner,accountUid:owner,role:'owner',app:'SA',revision:'fixture-revision'};
 const body={items:[{intentId,payloadDigest}]};
 const metadata={ownerUid:owner,intentId,payloadDigest,projectId:'worksite'};
 const repo={metadata:async()=>metadata,hasWorksite:async()=>true,evidence:async()=>evidence};
 const endpoint=createReceiptStatusEndpointFixture({fixtureProject:'demo-fixture',auth:async()=>principal,repo});
 expect(await endpoint(body)).toEqual({status:'diagnostic-only',items:[{intentId,status:'retained-candidate'}]});
 metadata.projectId='different-fixture-site';
 expect(await endpoint(body)).toEqual({status:'diagnostic-only',items:[{intentId,status:'unknown-needs-review'}]});
 metadata.projectId='worksite';evidence.transitionProofs[1].publicationObservation.found.updateTime=ts(10);
 expect(await endpoint(body)).toEqual({status:'diagnostic-only',items:[{intentId,status:'unknown-needs-review'}]});
});
test('status evidence evaluator uses one bounded copy through asynchronous validation',async()=>{
 const {inspectReceiptStatusEvidenceFixture}=await import('../../qa/primary-generation-migration/receipt-status-endpoint-fixture.js');
 const evidence=await fixture(),payloadDigest=evidence.receiptOptions.observations[0].found.fields.payloadDigest.stringValue;
 const result=inspectReceiptStatusEvidenceFixture(evidence,{root,ownerUid:owner,intentId,payloadDigest,projectId:'worksite'});
 evidence.transitionProofs[1].publicationObservation.found.updateTime=ts(10);
 expect((await result).status).toBe('retained-candidate');
});

// R27: independent synthetic source metadata captured without keeping the row.
// The actual repository would have to provide trustworthy immutable metadata.
async function compactFixture(options={}){
 const original=await fixture(options);
 if(options.sameGeneration){original.receiptOptions.observations[1]=doc(root+'/primaryControlV1/control',controlFor(a));original.currentReservation=null;original.transitionProofs=[];}
 const {row,observations,expectedOperation,expectedReservationVersion,originalReadTime}=original.receiptOptions;
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});
 const stamp=row.primaryIntent,e=row.originalEntry;
 const source=doc(root+'/primaryIntentOriginsFixtureV1/'+intentId,{
  protocol:'fixture-intent-origin-v1',ownerUid:owner,intentId,payloadDigest:prepared.digest,projectId:e.scope.projectId,date:e.dateKey,
  targetedCount:Object.keys(e.records).length,generation:stamp.generation,revision:stamp.controlRevision,operation:expectedOperation,
  controlHash:stamp.controlHash,controlCount:stamp.controlCount},ts(1));
 source.found.fields.reservationVersion={timestampValue:expectedReservationVersion};
 source.found.fields.originalReadTime={timestampValue:originalReadTime};
 const evidence={sourceObservation:source,observations,currentReservation:original.currentReservation,transitionProofs:original.transitionProofs};
 const expected={root,ownerUid:owner,intentId,payloadDigest:prepared.digest,projectId:e.scope.projectId};
 return {original,evidence,expected};
}
test.each([{}, {sameGeneration:true},{kind:'superseded'},{firstKind:'excluded'}])('compact metadata without attendance row matches full-row diagnostic: %j',async options=>{
 const {inspectCompactReceiptStatusEvidenceFixture}=await import('../../qa/primary-generation-migration/compact-receipt-status-fixture.js');
 const {original,evidence,expected}=await compactFixture(options),before=JSON.stringify(evidence);
 expect(before).not.toContain('hoursWorked');expect(before).not.toContain('employeeId');
 expect(await inspectCompactReceiptStatusEvidenceFixture(evidence,expected)).toEqual(await check(original));
 expect(JSON.stringify(evidence)).toBe(before);
});
test.each([
 ['missing origin',x=>delete x.evidence.sourceObservation],
 ['origin not immutable',x=>x.evidence.sourceObservation.found.updateTime=ts(2)],
 ['origin split observation',x=>x.evidence.sourceObservation.readTime=ts(11)],
 ['origin not same commit as receipt',x=>{x.evidence.sourceObservation.found.createTime=ts(2);x.evidence.sourceObservation.found.updateTime=ts(2)}],
 ['inconsistent requested digest',x=>x.expected.payloadDigest=sha('f')],
 ['wrong expected site',x=>x.expected.projectId='other'],
 ['missing expected owner',x=>delete x.expected.ownerUid],
 ['origin wrong date',x=>x.evidence.sourceObservation.found.fields.date={stringValue:'2027-02-30'}],
 ['origin missing count',x=>delete x.evidence.sourceObservation.found.fields.targetedCount],
 ['origin wrong worksite',x=>x.evidence.sourceObservation.found.fields.projectId={stringValue:'other'}],
 ['origin wrong owner',x=>x.evidence.sourceObservation.found.fields.ownerUid={stringValue:'other'}],
 ['origin wrong digest',x=>x.evidence.sourceObservation.found.fields.payloadDigest={stringValue:sha('f')}],
 ['origin unexpected row',x=>x.evidence.sourceObservation.found.fields.row={stringValue:'fictional'}],
 ['origin wrong physical reservation',x=>x.evidence.sourceObservation.found.fields.reservationVersion={timestampValue:ts(1)}],
 ['receipt differs from origin',x=>x.evidence.observations[0].found.fields.targetedCount={integerValue:'2'}],
 ['publication version changed',x=>x.evidence.transitionProofs[1].publicationObservation.found.updateTime=ts(10)],
 ['origin wrong generation',x=>x.evidence.sourceObservation.found.fields.generation={stringValue:'g-other'}],
 ['origin unexpected payload',x=>x.evidence.row={fictional:true}]
])('compact metadata: %s holds',async(_label,mutate)=>{
 const {inspectCompactReceiptStatusEvidenceFixture}=await import('../../qa/primary-generation-migration/compact-receipt-status-fixture.js');
 const x=await compactFixture();mutate(x);
 const r=await inspectCompactReceiptStatusEvidenceFixture(x.evidence,x.expected);
 expect(r.status).toBe('unknown-needs-review');noAuth(r);
});
test('mock endpoint has no stored attendance row and uses compact proof only',async()=>{
 const {inspectCompactReceiptStatusEvidenceFixture}=await import('../../qa/primary-generation-migration/compact-receipt-status-fixture.js');
 const {createReceiptStatusEndpointFixture}=await import('../../qa/primary-generation-migration/receipt-status-endpoint-fixture.js');
 const {evidence,expected}=await compactFixture();
 const {payloadDigest}=expected,principal={uid:owner,accountUid:owner,role:'owner',app:'SA',revision:'fixture-revision'};
 const repo={metadata:async()=>({ownerUid:owner,intentId,payloadDigest,projectId:'worksite'}),hasWorksite:async()=>true,evidence:async()=>evidence};
 const endpoint=createReceiptStatusEndpointFixture({fixtureProject:'demo-fixture',auth:async()=>principal,repo,inspect:inspectCompactReceiptStatusEvidenceFixture});
 expect(await endpoint({items:[{intentId,payloadDigest}]})).toEqual({status:'diagnostic-only',items:[{intentId,status:'retained-candidate'}]});
});
