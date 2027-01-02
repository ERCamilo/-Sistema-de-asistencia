/**
 * QA-only compact evidence evaluator, no employee row, network or authority.
 * The fictional origin metadata is supplied from an independent source
 * observation. A real backend must author it atomically and make it immutable;
 * an untrusted caller could supply internally consistent fictional evidence.
 */
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
import {inspectV2DispositionDescriptorChainForFixture} from './v2-disposition-chain-fixture.js';
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const str=o=>exact(o,['stringValue'])&&typeof o.stringValue==='string'?o.stringValue:null;
const int=o=>exact(o,['integerValue'])&&typeof o.integerValue==='string'&&/^(0|[1-9][0-9]*)$/.test(o.integerValue)&&Number.isSafeInteger(Number(o.integerValue))?Number(o.integerValue):null;
const time=x=>{
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])return null;
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const ts=o=>exact(o,['timestampValue'])?time(o.timestampValue):null;
const unknown=()=>Object.freeze({status:'unknown-needs-review',hops:0,writeAuthorized:false,resendAuthorized:false,retirementAuthorized:false,inclusionAuthorized:false});
export async function inspectCompactReceiptStatusEvidenceFixture(evidence,expected){
 try{
  const copy=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(evidence,{maxBytes:1024*1024}));
  const context=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(expected,{maxBytes:4096}));
  if(!exact(context,['root','ownerUid','intentId','payloadDigest','projectId'])||
     !exact(copy,['sourceObservation','observations','currentReservation','transitionProofs'])||
     !Array.isArray(copy.observations)||copy.observations.length!==3)return unknown();
  const {root,ownerUid,intentId,payloadDigest,projectId}=context;
  const source=copy.sourceObservation,receipt=copy.observations.find(o=>o?.found?.name===root+'/primaryIntentReceiptsV2/'+intentId);
  if(!exact(source,['readTime','found'])||!exact(source.found,['name','createTime','updateTime','fields'])||!receipt||
     source.found.name!==root+'/primaryIntentOriginsFixtureV1/'+intentId)return unknown();
  const physical=time(source.found.createTime),read=time(source.readTime);
  if(!physical||!read||physical>read||physical!==time(source.found.updateTime)||
     physical!==time(receipt.found.createTime)||physical!==time(receipt.found.updateTime)||read!==time(receipt.readTime))return unknown();
  const f=source.found.fields;
  if(!exact(f,['protocol','ownerUid','intentId','payloadDigest','projectId','date','targetedCount','generation','revision','operation','controlHash','controlCount','reservationVersion','originalReadTime'])||
     str(f.protocol)!=='fixture-intent-origin-v1'||str(f.ownerUid)!==ownerUid||str(f.intentId)!==intentId||
     str(f.payloadDigest)!==payloadDigest||str(f.projectId)!==projectId)return unknown();
  const descriptor={intentId,payloadDigest,projectId,date:str(f.date),targetedCount:int(f.targetedCount),
    generation:str(f.generation),controlRevision:int(f.revision),controlHash:str(f.controlHash),controlCount:int(f.controlCount)};
  const receiptOptions={descriptor,expectedRoot:root,expectedOwnerUid:ownerUid,expectedOperation:str(f.operation),
    expectedReservationVersion:ts(f.reservationVersion),originalReadTime:ts(f.originalReadTime),
    expectedEffectDigest:null,observations:copy.observations};
  return await inspectV2DispositionDescriptorChainForFixture({receiptOptions,currentReservation:copy.currentReservation,transitionProofs:copy.transitionProofs});
 }catch(_){return unknown();}
}
