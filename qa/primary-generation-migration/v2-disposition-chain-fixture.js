/**
 * QA-only composition of hypothetical v2 receipt candidate, compact presence
 * proofs and contiguous generation model. All observations/manifest roots
 * are caller supplied and untrusted. No authentication, actual transition
 * inclusion proof, network, write, resend or retirement.
 */
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
import {inspectPrimaryReceiptV2ContractForFixture,inspectPrimaryReceiptV2DescriptorForFixture} from './receipt-v2-contract-fixture.js';
import {verifyDispositionInclusionForFixture} from './disposition-manifest-fixture.js';
import {classifyCrossGenerationDispositionForFixture} from './cross-generation-disposition-fixture.js';
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const time=x=>{
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])return null;
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const str=o=>exact(o,['stringValue'])&&typeof o.stringValue==='string'?o.stringValue:null;
const int=o=>exact(o,['integerValue'])&&typeof o.integerValue==='string'&&/^(0|[1-9][0-9]*)$/.test(o.integerValue)&&Number.isSafeInteger(Number(o.integerValue))?Number(o.integerValue):null;
const perms={writeAuthorized:false,resendAuthorized:false,retirementAuthorized:false,inclusionAuthorized:false};
const unknown=()=>Object.freeze({status:'unknown-needs-review',hops:0,...perms});
export async function inspectV2DispositionChainForFixture(options){
 try{
  const {receiptOptions,currentReservation,transitionProofs}=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options,{maxBytes:1024*1024}));
  if(!Array.isArray(transitionProofs)||transitionProofs.length>32)return unknown();
  const receipt=await inspectPrimaryReceiptV2ContractForFixture(receiptOptions);
  if(!receipt.matches)return unknown();
  return await inspectVerifiedReceiptChainForFixture(receipt,receiptOptions,receiptOptions.row.primaryIntent,currentReservation,transitionProofs);
 }catch(_){return unknown();}
}
// QA-only compact variant, accepts a descriptor already scope/provenance
// checked by the fixture boundary; never authenticates evidence.
export async function inspectV2DispositionDescriptorChainForFixture(options){
 try{
  const {receiptOptions,currentReservation,transitionProofs}=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options,{maxBytes:1024*1024}));
  if(!Array.isArray(transitionProofs)||transitionProofs.length>32)return unknown();
  const receipt=inspectPrimaryReceiptV2DescriptorForFixture(receiptOptions);
  if(!receipt.matches)return unknown();
  return await inspectVerifiedReceiptChainForFixture(receipt,receiptOptions,receiptOptions.descriptor,currentReservation,transitionProofs);
 }catch(_){return unknown();}
}
async function inspectVerifiedReceiptChainForFixture(receipt,receiptOptions,stamp,currentReservation,transitionProofs){
 try{
  const {expectedRoot:root,expectedOwnerUid:ownerUid,expectedReservationVersion,expectedOperation,observations}=receiptOptions;
  const origin={root,ownerUid,intentId:stamp.intentId,payloadDigest:receipt.inputDigest,effectDigest:receipt.effectDigest,
   generation:{generation:stamp.generation,revision:stamp.controlRevision,operation:expectedOperation,reservationVersion:expectedReservationVersion},
   receiptVersion:receipt.receiptVersion};
  const control=observations.find(o=>o.found?.name===root+'/primaryControlV1/control')?.found;
  const current={generation:str(control?.fields?.active),revision:int(control?.fields?.revision),operation:str(control?.fields?.operation),readTime:receipt.readTime};
  if(receipt.status==='same-generation-effect-candidate'){
    if(currentReservation!==null||transitionProofs.length!==0)return unknown();
    current.reservationVersion=expectedReservationVersion;
  }else{
    if(receipt.status!=='historical-effect-candidate'||!transitionProofs.length||
       !exact(currentReservation,['readTime','found'])||time(currentReservation.readTime)!==receipt.readTime||
       !exact(currentReservation.found,['name','createTime','updateTime','fields']))return unknown();
    const d=currentReservation.found,f=d.fields,physical=time(d.createTime),controlVersion=time(control.updateTime);
    if(d.name!==root+'/primaryGenerationsV1/'+current.generation||!physical||physical!==time(d.updateTime)||!controlVersion||
       physical>controlVersion||!exact(f,['generation','revision','operation'])||str(f.generation)!==current.generation||
       int(f.revision)!==current.revision||str(f.operation)!==current.operation)return unknown();
    current.reservationVersion=physical;
  }
  const transitions=[];
  for(const t of transitionProofs){
    if(!exact(t,['header','publicationObservation','proof']))return unknown();
    const h=t.header,p=t.publicationObservation;
    if(!exact(p,['readTime','found'])||time(p.readTime)!==receipt.readTime||
       !exact(p.found,['name','createTime','updateTime','fields']))return unknown();
    const d=p.found,f=d.fields,physical=time(d.createTime),sealed=time(h?.sealedAt);
    // The header's hash was available before commit. The separately observed
    // raw publication record supplies the future-assigned server timestamp
    // and immutable physical version; no circular pre-commit hash.
    if(!physical||physical!==time(d.updateTime)||physical>receipt.readTime||!sealed||
       d.name!==root+'/primaryDispositionManifestsV1/'+h?.to?.operation||
       !exact(f,['protocol','ownerUid','generation','revision','operation','headerDigest','manifestDigest','count','committedAt'])||
       str(f.protocol)!=='fixture-disposition-publication-v1'||str(f.ownerUid)!==ownerUid||
       str(f.generation)!==h.to.generation||int(f.revision)!==h.to.revision||str(f.operation)!==h.to.operation||
       !exact(f.committedAt,['timestampValue']))return unknown();
    const committed=time(f.committedAt.timestampValue),manifestDigest=str(f.manifestDigest),headerDigest=str(f.headerDigest),count=int(f.count);
    if(!committed||committed<sealed||committed>physical||physical<=time(h.pinnedAt))return unknown();
    const verified=await verifyDispositionInclusionForFixture({header:h,proof:t.proof,expectedManifestDigest:manifestDigest,expectedCount:count,expectedIntentId:stamp.intentId});
    if(!verified.matches||verified.headerDigest!==headerDigest)return unknown();
    transitions.push({root:h.root,ownerUid:h.ownerUid,from:h.from,to:h.to,freezeAt:h.freezeAt,pinnedAt:h.pinnedAt,
       publishedAt:physical,manifestDigest,disposition:verified.entry});
  }
  if(transitionProofs.length){
    const final=transitionProofs[transitionProofs.length-1].header;
    // Link the final hypothetical publication to the same observed current
    // control's physical version and target digest, not just its logical ID.
    if(time(transitions[transitions.length-1].publishedAt)!==time(control.updateTime)||final.targetDigest!==str(control.fields.hash))return unknown();
  }
  const result=classifyCrossGenerationDispositionForFixture({root,ownerUid,origin,current,transitions});
  return Object.freeze({status:result.status,hops:result.hops,...perms});
 }catch(_){return unknown();}
}
