import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {buildDispositionManifestForFixture,verifyDispositionInclusionForFixture} from '../../qa/primary-generation-migration/disposition-manifest-fixture.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const time=n=>'2027-01-01T10:00:'+String(n).padStart(2,'0')+'.000000Z',sha=x=>x.repeat(64),owner='fixture-owner';
const root='projects/demo-fixture/databases/(default)/documents/users/'+owner;
const gen=(name,revision,op,version)=>({generation:name,revision,operation:op,reservationVersion:version});
const header={root,ownerUid:owner,from:gen('g-a',1,'op-a',time(0)),to:gen('g-b',2,'op-b',time(2)),
 freezeAt:time(1),pinnedAt:time(3),sealedAt:time(4),sourceDigest:sha('a'),targetDigest:sha('b')};
const entry=i=>({intentId:'intent-fixture-'+String(i).padStart(4,'0'),payloadDigest:sha('c'),originalReceiptVersion:time(0),sourceEffectDigest:sha('d'),targetEffectDigest:sha('d'),kind:'retained',resolutionId:null});
const noAuth=r=>expect(r).toMatchObject({writeAuthorized:false,inclusionAuthorized:false,retirementAuthorized:false,resendAuthorized:false});
async function fixture(n=5,index=4){
 const entries=Array.from({length:n},(_,i)=>entry(i)),built=await buildDispositionManifestForFixture({header,entries,requestedIntentId:entries[index].intentId});
 expect(built.ok).toBe(true);
 return {built,opts:{header,expectedManifestDigest:built.manifestDigest,expectedCount:n,expectedIntentId:entries[index].intentId,proof:JSON.parse(JSON.stringify(built.proof))}};
}
test('single exact entry and bounded sibling proof verify a candidate for odd and even trees',async()=>{
 for(const [n,index] of [[1,0],[2,1],[5,4],[12,3]]){
  const {built,opts}=await fixture(n,index),before=JSON.stringify(opts),r=await verifyDispositionInclusionForFixture(opts);
  expect(r).toMatchObject({matches:true,status:'disposition-inclusion-candidate',entry:entry(index)});
  expect(built.proof.siblings.length).toBe(Math.ceil(Math.log2(n)));noAuth(r);expect(JSON.stringify(opts)).toBe(before);
 }
});
test('deterministic sorted IDs independent of input order, duplicate IDs refused',async()=>{
 const entries=[entry(0),entry(1),entry(2)],one=await buildDispositionManifestForFixture({header,entries,requestedIntentId:entries[1].intentId});
 const two=await buildDispositionManifestForFixture({header,entries:[entries[2],entries[0],entries[1]],requestedIntentId:entries[1].intentId});
 expect(two.manifestDigest).toBe(one.manifestDigest);expect(two.proof).toEqual(one.proof);
 expect((await buildDispositionManifestForFixture({header,entries:[entry(0),entry(0)],requestedIntentId:entry(0).intentId})).ok).toBe(false);
});
test.each([
 ['wrong expected digest',o=>o.expectedManifestDigest=sha('e')],
 ['wrong expected count',o=>o.expectedCount=6],
 ['wrong expected intent',o=>o.expectedIntentId=entry(0).intentId],
 ['modified entry effect',o=>o.proof.entry.targetEffectDigest=sha('e')],
 ['modified input digest',o=>o.proof.entry.payloadDigest=sha('e')],
 ['modified header owner/root',o=>{o.header={...o.header,ownerUid:'other',root:root.replace(owner,'other')};}],
 ['modified target physical reservation',o=>o.header={...o.header,to:{...o.header.to,reservationVersion:time(3)}}],
 ['wrong proof index',o=>o.proof.index=3],
 ['wrong sibling',o=>o.proof.siblings[0]=sha('e')],
 ['wrong sibling ordering',o=>o.proof.siblings.reverse()],
 ['truncated proof',o=>o.proof.siblings.pop()],
 ['extra sibling',o=>o.proof.siblings.push(sha('e'))],
 ['wrong count in proof',o=>o.proof.count=6],
 ['unknown field',o=>o.proof.extra='ignored']
])('%s requires review',async(_name,change)=>{
 const {opts}=await fixture();change(opts);
 const r=await verifyDispositionInclusionForFixture(opts);expect(r.matches).toBe(false);noAuth(r);
});
test('missing request is not a non-inclusion proof or permission; invalid entries held',async()=>{
 const r=await buildDispositionManifestForFixture({header,entries:[entry(0)],requestedIntentId:entry(1).intentId});
 expect(r.ok).toBe(false);noAuth(r);
 expect((await buildDispositionManifestForFixture({header,entries:[{...entry(0),kind:'retained',targetEffectDigest:sha('e')}],requestedIntentId:entry(0).intentId})).ok).toBe(false);
});
test('superseded or excluded entry can prove only presence, never authorize resolution',async()=>{
 const e={...entry(0),kind:'excluded',resolutionId:'resolution-fictional',targetEffectDigest:null};
 const built=await buildDispositionManifestForFixture({header,entries:[e],requestedIntentId:e.intentId});
 const r=await verifyDispositionInclusionForFixture({header,expectedManifestDigest:built.manifestDigest,expectedCount:1,expectedIntentId:e.intentId,proof:JSON.parse(JSON.stringify(built.proof))});
 expect(r).toMatchObject({matches:true,entry:e});noAuth(r);
});
