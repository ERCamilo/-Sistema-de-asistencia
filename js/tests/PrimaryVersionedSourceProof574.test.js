import {webcrypto} from 'node:crypto';
import {TextEncoder,TextDecoder} from 'node:util';
import {ReadableStream} from 'node:stream/web';
import {encodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {createVersionedSourceProof,validVersionedSourceProof,bindVersionedSourceProof,verifyVersionedSourceProofBinding,verifyVersionedProjectionDigest} from 'actual/services/PrimaryVersionedSourceProof.js';
import {captureVersionedCoherentPrimaryPlan,readVersionedCoherentPrimaryPlan,readCoherentPrimaryPlan,validCoherentSourceProof} from 'actual/services/PrimaryCoherentSourcePlan.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.TextDecoder)globalThis.TextDecoder=TextDecoder;
const uid='fixture',projectId='demo-sa',account='projects/demo-sa/databases/(default)/documents/users/'+uid,gen='g-first',
 root=account+'/primaryGenerationsV1/'+gen,time='2027-01-01T12:34:56.123456Z',when='2027-01-01T12:30:56.123000Z',
 normTime='2027-01-01T12:30:56.123000000Z',date='2026-12-21',digest='a'.repeat(64),op='op-first',intent='intent-day',
 proofIdentity={revision:'local-owner-rev',localCommitId:'local-commit-1'},owner={ownerUid:uid,revision:proofIdentity.revision};
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),m=fields=>({mapValue:{fields}}),t=timestampValue=>({timestampValue});
const doc=(name,fields)=>({name,fields,createTime:when,updateTime:when});
const control={active:gen,activeKind:'replace',target:'',operation:op,revision:1,kind:'replace',phase:'idle',hash:'b'.repeat(64),count:2,result:'committed'};
const wire=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==='number'?i(v):s(v)]));
function fixture(){
 const docs=[
  doc(root+'/data/current',{schemaVersion:i(4)}),doc(root+'/data/settings',{settings:m({schemaVersion:i(4)})}),
  doc(root+'/employees/e1',{id:s('e1'),name:s('Fixture'),number:s('005'),projectId:s('p1')}),
  doc(root+'/positions/p',{id:s('p'),name:s('Puesto'),projectId:s('p1'),hourlyRate:i(12)}),
  doc(root+'/leaders/l',{id:s('l'),name:s('Leader'),projectId:s('p1')}),
  doc(root+'/projectsV1/p1',{id:s('p1'),name:s('Obra'),status:s('active')}),
  doc(root+'/projectRegistryV1/default',{canonicalProjectId:s('p1')}),
  doc(root+'/attendance/'+date,{date:s(date),records:m({['e1-'+date]:m({employeeId:s('e1'),date:s(date),projectId:s('p1'),hoursWorked:i(8)})}),
   deviceId:s('fixture'),updatedAt:t(when),_primaryIntent:m({intentId:s(intent),generation:s(gen),revision:i(1),operation:s(op),payloadDigest:s(digest)})})
 ];
 const receipt={name:account+'/primaryIntentReceiptsV1/'+intent,intentId:intent,generation:gen,revision:1,operation:op,payloadDigest:digest,date,
  updatedAt:normTime,dayUpdateTime:normTime,committedAt:when,createTime:when,updateTime:when,readTime:time};
 const source={root,accountRoot:account,generation:gen,sourceKind:'versioned',readTime:time,count:8,
  coverage:{employees:1,positions:1,leaders:1,attendance:1,projectsV1:1,projectAliasesV1:0,'data/current':1,'data/settings':1,'projectRegistryV1/default':1},
  encoded:encodePrimarySourceDocuments(docs,{root,generation:gen}),generationControl:{document:account+'/primaryControlV1/control',readTime:time,exists:true,data:{...control}},
  reservation:{document:root,readTime:time,generation:gen,revision:1,operation:op,createTime:when,updateTime:when},receipts:[receipt],writeAuthorized:false,adoptionAuthorized:false};
 const plan={prepared:{employees:[{id:'e1',name:'Fixture',number:'005',projectId:'p1'}],positions:[{id:'p',name:'Puesto',projectId:'p1',hourlyRate:12}],
  leaders:[{id:'l',name:'Leader',projectId:'p1'}],attendance:{['e1-'+date]:{key:'e1-'+date,employeeId:'e1',date,projectId:'p1',hoursWorked:8}},settings:{schemaVersion:4}},
  catalog:{projects:[{id:'p1',name:'Obra',status:'active'}],payrollConfigs:[],aliases:[],registry:{canonicalProjectId:'p1'}},tombstoneIds:[],mirrorEntityShadows:[]};
 return {source,plan,docs,receipt,cacheText:'["p1",[]]'};
}
const make=(f=fixture())=>createVersionedSourceProof({source:f.source,plan:f.plan,cacheText:f.cacheText,uid});
test('v3 proof binds exact generation, raw source, receipt set, logical projection and local cache; legacy proof stays incompatible',async()=>{
 const f=fixture(),p=await make(f);
 expect(p).toMatchObject({proofVersion:3,root:account,generationRoot:root,generation:gen,readTime:time,receiptCount:1,
  sourceDigest:expect.stringMatching(/^[a-f0-9]{64}$/),receiptEvidenceDigest:expect.stringMatching(/^[a-f0-9]{64}$/),
  projectionDigest:expect.stringMatching(/^[a-f0-9]{64}$/),catalogCacheDigest:expect.stringMatching(/^[a-f0-9]{64}$/)});
 expect(validVersionedSourceProof(p,uid,{bound:false,root:account})).toBe(true);
 expect(validCoherentSourceProof(p,uid,{bound:false})).toBe(false);
 expect(await verifyVersionedProjectionDigest(p,f.plan)).toBe(true);
 f.plan.prepared.attendance['e1-'+date].hoursWorked=9;
 expect(await verifyVersionedProjectionDigest(p,f.plan)).toBe(false);
 expect(Object.isFrozen(p.generationControl.data)).toBe(true);
});
test('binding ties local payload, owner revision, operation and Firebase account root; mutation fails',async()=>{
 const p=await make(),payload='c'.repeat(64),bound=await bindVersionedSourceProof(p,payload,uid,proofIdentity);
 const verify=(value=bound,d=payload,user=uid,root=account,identity=proofIdentity)=>verifyVersionedSourceProofBinding(value,d,user,root,identity);
 expect(await verify()).toBe(true);expect(validCoherentSourceProof(bound,uid)).toBe(false);
 expect(await verify(bound,'d'.repeat(64))).toBe(false);expect(await verify(bound,payload,'other')).toBe(false);
 expect(await verify(bound,payload,uid,account.replace('demo-sa','another-project'))).toBe(false);
 expect(await verify(bound,payload,uid,account,{...proofIdentity,localCommitId:'other'})).toBe(false);
 expect(await verify(bound,payload,uid,account,{...proofIdentity,revision:'different'})).toBe(false);
 for(const field of ['sourceDigest','receiptEvidenceDigest','projectionDigest','catalogCacheDigest'])expect(await verify({...bound,[field]:'f'.repeat(64)})).toBe(false);
 expect(await verify({...bound,generationControl:{...bound.generationControl,data:{...bound.generationControl.data,hash:'d'.repeat(64)}}})).toBe(false);
});
test('different source, receipt, projected data and cache have distinct digests',async()=>{
 const base=await make(),f=fixture();
 f.docs[2].fields.name=s('Updated');f.docs[7].fields._primaryIntent.mapValue.fields.payloadDigest=s('c'.repeat(64));
 f.source.encoded=encodePrimarySourceDocuments(f.docs,{root,generation:gen});f.receipt.payloadDigest='c'.repeat(64);f.plan.prepared.positions[0].hourlyRate=15;f.cacheText='["other",[]]';
 const changed=await make(f);
 for(const field of ['sourceDigest','receiptEvidenceDigest','projectionDigest','catalogCacheDigest'])expect(changed[field]).not.toBe(base[field]);
});
test.each([
 f=>f.source.generation='g-other',
 f=>f.source.generationControl.data.phase='staging',
 f=>f.source.reservation.revision=2,
 f=>f.source.coverage.employees=0,
 f=>f.source.encoded='[1,"legacy",[]]',
 f=>f.source.encoded=JSON.stringify([2,root,[]]),
 f=>f.source.receipts=[],
 f=>f.source.receipts[0].payloadDigest='d'.repeat(64),
 f=>f.source.receipts[0].generation='g-other',
 f=>f.source.receipts[0].dayUpdateTime=time,
 f=>f.source.receipts[0].date='2026-02-30',
 f=>f.source.adoptionAuthorized=true,
 f=>f.plan.prepared.settings.unsupported=undefined
])('unverifiable or mixed evidence cannot be bound silently %#',async change=>{
 const f=fixture();change(f);await expect(make(f)).rejects.toThrow();
});
test('proof snapshots source and prepared fields before async hashes, not data changed after call',async()=>{
 const f=fixture(),expected=await make(f),promise=make(f);
 f.source.encoded='changed';f.source.reservation.revision=99;f.plan.prepared.positions[0].hourlyRate=99;
 expect(await promise).toEqual(expected);
});
function transportFixture(){
 const f=fixture(),map=new Map(f.docs.map(x=>[x.name,x]));
 map.set(account+'/primaryControlV1/control',doc(account+'/primaryControlV1/control',wire(control)));
 map.set(root,doc(root,wire({generation:gen,revision:1,operation:op})));
 map.set(f.receipt.name,doc(f.receipt.name,{intentId:s(intent),kind:s('daily'),date:s(date),generation:s(gen),revision:i(1),operation:s(op),payloadDigest:s(digest),committedAt:t(when)}));
 const user={uid,getIdToken:async()=> 'synthetic-only-token'};let active=user,current=true;
 const fetcher=jest.fn(async(url,options)=>{
  const path=url.slice('https://firestore.googleapis.com/v1/'.length),body=JSON.parse(options.body);
  let rows;
  if(path.endsWith(':batchGet'))rows=body.documents.map(name=>map.has(name)?{found:map.get(name),readTime:time}:{missing:name,readTime:time});
  else{
   const q=body.structuredQuery,prefix=root+'/'+q.from[0].collectionId+'/',cursor=q.startAt?.values?.[0]?.referenceValue??'';
   rows=[...map.values()].filter(x=>x.name.startsWith(prefix)&&x.name>cursor).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,q.limit).map(document=>({document,readTime:time}));
   if(!rows.length)rows=[{readTime:time}];
  }
  const bytes=new Uint8Array(new TextEncoder().encode(JSON.stringify(rows)));
  return {status:200,ok:true,redirected:false,headers:{get:()=>null},body:new ReadableStream({start(c){c.enqueue(bytes);c.close();}})};
 });
 return {fetcher,getUser:()=>active,isIdentityCurrent:()=>current,isReadCurrent:()=>true,switchUser:()=>{active={...user};},changeOwner:()=>{current=false;}};
}
const capture=(f,extra={})=>captureVersionedCoherentPrimaryPlan({projectId,identity:owner,getUser:f.getUser,isIdentityCurrent:f.isIdentityCurrent,
 isReadCurrent:f.isReadCurrent,fetcher:f.fetcher,readLimits:{pageSize:1},...extra});
beforeEach(()=>{localStorage.clear();localStorage.setItem('asistencia_canonical_'+uid,'p1');});
test('private versioned handle comes from actual read path, is non-adoptable, legacy reader rejects it and consumption is single-use',async()=>{
 const f=transportFixture(),handle=await capture(f);
 const entry=readVersionedCoherentPrimaryPlan(handle,owner);
 expect(entry.plan).toMatchObject({writeAuthorized:false,adoptionAuthorized:false,proof:{proofVersion:3,generation:gen},prepared:{employees:[{id:'e1'}]}});
 expect(await verifyVersionedProjectionDigest(entry.plan.proof,entry.plan)).toBe(true);
 expect(Object.isFrozen(entry.plan.prepared.attendance['e1-'+date])).toBe(true);
 expect(()=>readCoherentPrimaryPlan(handle,owner)).toThrow();
 expect(()=>readVersionedCoherentPrimaryPlan({},owner)).toThrow();
 expect(()=>readVersionedCoherentPrimaryPlan(handle,{...owner,revision:'other'})).toThrow();
 expect(readVersionedCoherentPrimaryPlan(handle,owner,{consume:true})).toBe(entry);
 expect(()=>readVersionedCoherentPrimaryPlan(handle,owner)).toThrow();
});
test('changed catalog cache, user object or owner revision revokes original handle',async()=>{
 const f=transportFixture(),first=await capture(f);localStorage.setItem('asistencia_canonical_'+uid,'other');
 expect(()=>readVersionedCoherentPrimaryPlan(first,owner)).toThrow();
 localStorage.setItem('asistencia_canonical_'+uid,'p1');expect(()=>readVersionedCoherentPrimaryPlan(first,owner)).toThrow();
 const second=await capture(f);f.switchUser();expect(()=>readVersionedCoherentPrimaryPlan(second,owner)).toThrow();
 const other=transportFixture(),third=await capture(other);other.changeOwner();expect(()=>readVersionedCoherentPrimaryPlan(third,owner)).toThrow();
});
test('read context loss or an attempt to replace source identity through read limits does not create a handle',async()=>{
 const f=transportFixture();await expect(capture(f,{readLimits:{uid:'other'}})).rejects.toThrow();expect(f.fetcher).not.toHaveBeenCalled();
 const other=transportFixture(),prior=other.fetcher.getMockImplementation();let readCurrent=true;
 other.fetcher.mockImplementation(async(...args)=>{const result=await prior(...args);readCurrent=false;return result;});
 await expect(capture(other,{isReadCurrent:()=>readCurrent})).rejects.toThrow();
});
test('v3 cannot bind migrated legacy day by discarding its distinct migration-origin evidence',async()=>{
 const f=fixture();delete f.docs[7].fields._primaryIntent;
 f.source.encoded=encodePrimarySourceDocuments(f.docs,{root,generation:gen});f.source.receipts=[];
 await expect(make(f)).rejects.toThrow();
});
