/**
 * Hypothetical versioned compact receipt contract; QA-only, read-only.
 * The observations are caller-supplied and UNAUTHENTICATED. A candidate
 * is never proof of the actual server's result or continued inclusion.
 * V1 schema/path is deliberately separate; no fallback, no migration.
 * No production import, commit, network, mutation or retirement.
 */
import {preparePrimaryAttendanceIntent} from '../../js/modules/services/PrimaryCanonicalAttendanceIntent.js';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const operation=x=>typeof x==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(x);
const generation=x=>typeof x==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(x);
const time=x=>{
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])return null;
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const str=o=>exact(o,['stringValue'])&&typeof o.stringValue==='string'?o.stringValue:null;
const int=o=>exact(o,['integerValue'])&&typeof o.integerValue==='string'&&/^(0|[1-9][0-9]*)$/.test(o.integerValue)&&Number.isSafeInteger(Number(o.integerValue))?Number(o.integerValue):null;
const values=(o,expected,extra=[])=>exact(o,[...Object.keys(expected),...extra])&&Object.entries(expected).every(([k,v])=>typeof v==='number'?int(o[k])===v:str(o[k])===v);
const hold=reason=>Object.freeze({matches:false,status:'receipt-v2-needs-review',reason,inclusionProven:false,retirementAuthorized:false,resendAuthorized:false,writeAuthorized:false});
export async function inspectPrimaryReceiptV2ContractForFixture(options){
 try{
  const {row,expectedRoot,expectedOwnerUid,expectedOperation,expectedReservationVersion,originalReadTime,expectedEffectDigest,observations}
   =decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options,{maxBytes:512*1024}));
  const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid});
  if(!prepared.ok)return hold(prepared.reason);
  const {primaryIntent:stamp,originalEntry:entry}=decodePrimaryCanonicalValue(prepared.canonical),count=Object.keys(entry.records).length;
  if(stamp.generation==='legacy'||!entry.scope.enabled||count<1||count>100)return hold('receipt-v2-scope-review');
  return inspectPrimaryReceiptV2DescriptorForFixture({expectedRoot,expectedOwnerUid,expectedOperation,expectedReservationVersion,
    originalReadTime,expectedEffectDigest,observations,descriptor:{intentId:stamp.intentId,date:entry.dateKey,projectId:entry.scope.projectId,
      generation:stamp.generation,controlRevision:stamp.controlRevision,controlHash:stamp.controlHash,controlCount:stamp.controlCount,
      payloadDigest:prepared.digest,targetedCount:count}});
 }catch(_){return hold('receipt-v2-observation-review');}
}
// QA-only shared verifier. The descriptor is NOT trusted by this helper.
// Full-row callers derive it from canonical contents; compact callers must
// separately bind it to immutable source metadata and the expected scope.
export function inspectPrimaryReceiptV2DescriptorForFixture(options){
 try{
  const {descriptor,expectedRoot,expectedOwnerUid,expectedOperation,expectedReservationVersion,originalReadTime,expectedEffectDigest,observations}
   =decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options,{maxBytes:512*1024}));
  const root=/^projects\/([A-Za-z0-9_-]{1,128})\/databases\/\(default\)\/documents\/users\/([A-Za-z0-9_-]{1,128})$/.exec(expectedRoot);
  const origin=time(originalReadTime),reserved=time(expectedReservationVersion);
  if(!root||root[2]!==expectedOwnerUid||!operation(expectedOperation)||!origin||!reserved||reserved>origin||
     !(expectedEffectDigest===null||hash(expectedEffectDigest))||!Array.isArray(observations)||observations.length!==3)return hold('receipt-v2-context-review');
  if(!exact(descriptor,['intentId','date','projectId','generation','controlRevision','controlHash','controlCount','payloadDigest','targetedCount'])||
     typeof descriptor.intentId!=='string'||!/^intent-[A-Za-z0-9_-]{1,96}$/.test(descriptor.intentId)||
     typeof descriptor.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(descriptor.date)||!time(descriptor.date+'T00:00:00Z')||
     typeof descriptor.projectId!=='string'||descriptor.projectId.length<1||descriptor.projectId.length>256||
     descriptor.projectId.trim()!==descriptor.projectId||/[\/\u0000-\u001f\u007f]/.test(descriptor.projectId)||descriptor.projectId.startsWith('legacy-unresolved:')||
     !generation(descriptor.generation)||!Number.isSafeInteger(descriptor.controlRevision)||descriptor.controlRevision<1||
     !hash(descriptor.controlHash)||!Number.isSafeInteger(descriptor.controlCount)||descriptor.controlCount<0||
     !hash(descriptor.payloadDigest)||!Number.isSafeInteger(descriptor.targetedCount)||descriptor.targetedCount<1||descriptor.targetedCount>100)
     return hold('receipt-v2-scope-review');
  const stamp=descriptor,count=descriptor.targetedCount;
  const names=[expectedRoot+'/primaryIntentReceiptsV2/'+stamp.intentId,expectedRoot+'/primaryControlV1/control',
     expectedRoot+'/primaryGenerationsV1/'+stamp.generation],map=new Map();
  let read=null;
  for(const observation of observations){
    if(!exact(observation,['readTime','found'])||!exact(observation.found,['name','createTime','updateTime','fields']))return hold('receipt-v2-observation-review');
    const doc=observation.found,seen=time(observation.readTime),created=time(doc.createTime),updated=time(doc.updateTime);
    if(!names.includes(doc.name)||map.has(doc.name)||!seen||!created||!updated||created>updated||updated>seen||
       seen<=origin||(read!==null&&read!==seen))return hold('receipt-v2-observation-review');
    read=seen;map.set(doc.name,doc);
  }
  const [receipt,control,reservation]=names.map(n=>map.get(n));
  if(time(reservation.createTime)!==reserved||time(reservation.updateTime)!==reserved||
     !values(reservation.fields,{generation:stamp.generation,revision:stamp.controlRevision,operation:expectedOperation}))
     return hold('receipt-v2-reservation-review');
  if(!values(receipt.fields,{protocol:'primary-attendance-receipt-v2',effectVersion:1,intentId:stamp.intentId,kind:'daily',date:descriptor.date,
       projectId:descriptor.projectId,generation:stamp.generation,revision:stamp.controlRevision,operation:expectedOperation,
       payloadDigest:descriptor.payloadDigest,targetedCount:count},['effectDigest','outcome','committedAt']))return hold('receipt-v2-content-review');
  const effect=str(receipt.fields.effectDigest),outcome=receipt.fields.outcome;
  if(!hash(effect)||(expectedEffectDigest!==null&&effect!==expectedEffectDigest)||
     !exact(outcome,['mapValue'])||!exact(outcome.mapValue,['fields'])||
     !exact(outcome.mapValue.fields,['received','changed','keptRemote','added','untouched']))return hold('receipt-v2-effect-review');
  const summary=Object.fromEntries(Object.entries(outcome.mapValue.fields).map(([k,v])=>[k,int(v)]));
  if(Object.values(summary).some(v=>v===null||v>100000)||summary.received!==count||summary.changed+summary.keptRemote!==count||
     summary.added>summary.changed)return hold('receipt-v2-outcome-review');
  const committed=exact(receipt.fields.committedAt,['timestampValue'])?time(receipt.fields.committedAt.timestampValue):null;
  const physical=time(receipt.createTime);
  if(!committed||committed<=origin||committed>physical||physical!==time(receipt.updateTime))return hold('receipt-v2-time-review');
  const f=control.fields;
  if(!values(f,{activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:''},['active','operation','revision','hash','count']))
     return hold('receipt-v2-control-review');
  const active=str(f.active),op=str(f.operation),revision=int(f.revision),controlHash=str(f.hash),controlCount=int(f.count);
  if(!generation(active)||!operation(op)||revision===null||revision<stamp.controlRevision||!hash(controlHash)||controlCount===null)return hold('receipt-v2-control-review');
  let status;
  if(active===stamp.generation){
    if(revision!==stamp.controlRevision||op!==expectedOperation||controlHash!==stamp.controlHash||controlCount!==stamp.controlCount||
       time(control.updateTime)>origin)return hold('receipt-v2-control-review');
    status='same-generation-effect-candidate';
  }else{
    // Historical result may be described, never assumed retained after a
    // generation change. This is not actual provenance or inclusion proof.
    if(revision<=stamp.controlRevision||op===expectedOperation||time(control.updateTime)<=physical)return hold('receipt-v2-control-review');
    status='historical-effect-candidate';
  }
  return Object.freeze({matches:true,status,inputDigest:descriptor.payloadDigest,effectDigest:effect,effectMatchesExpected:expectedEffectDigest===null?null:true,
     targetedCount:count,receiptVersion:physical,readTime:read,inclusionProven:false,
     retirementAuthorized:false,resendAuthorized:false,writeAuthorized:false});
 }catch(_){return hold('receipt-v2-observation-review');}
}
