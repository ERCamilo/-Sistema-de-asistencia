/**
 * Fictional read-only effect-candidate experiment. A latest day and its
 * receipt must be the same observed physical write at one snapshot.
 * This intentionally cannot reconstruct an overwritten historical effect.
 * Input observations are untrusted; no production transport or authority.
 */
import {inspectPrimaryAttendanceReceiptEvidenceForLab} from '../../js/modules/services/PrimaryAttendanceReceiptEvidence.js';
import {preparePrimaryAttendanceIntent} from '../../js/modules/services/PrimaryCanonicalAttendanceIntent.js';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue,canonicalPrimaryDigest} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
import {encodePrimarySourceDocuments,decodePrimarySourceDocuments} from '../../js/modules/services/PrimarySourceDocumentCodec.js';
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const time=x=>{
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])return null;
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const text=(o,v)=>exact(o,['stringValue'])&&o.stringValue===v;
const integer=(o,v)=>exact(o,['integerValue'])&&o.integerValue===String(v);
const map=o=>exact(o,['mapValue'])&&exact(o.mapValue,['fields'])&&!!o.mapValue.fields&&typeof o.mapValue.fields==='object'&&!Array.isArray(o.mapValue.fields)?o.mapValue.fields:null;
const blocked=reason=>Object.freeze({matches:false,status:'effect-needs-review',reason,retirementAuthorized:false,writeAuthorized:false,resendAuthorized:false});
export async function inspectCommittedEffectForFixture(options){
 try{
    const snapshot=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options));
    const {dayObservation,...receiptOptions}=snapshot;
    const receipt=await inspectPrimaryAttendanceReceiptEvidenceForLab(receiptOptions);
    if(!receipt.matches)return blocked(receipt.reason);
    const {row,expectedRoot,expectedOwnerUid,expectedOperation,observations}=receiptOptions;
    const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid});
    if(!prepared.ok||prepared.digest!==receipt.digest)return blocked('effect-original-review');
    const {primaryIntent:stamp,originalEntry:entry}=decodePrimaryCanonicalValue(prepared.canonical);
    const generationRoot=expectedRoot+'/primaryGenerationsV1/'+stamp.generation;
    if(!exact(dayObservation,['readTime','found'])||time(dayObservation.readTime)!==receipt.readTime||
       !exact(dayObservation.found,['name','createTime','updateTime','fields'])||
       dayObservation.found.name!==generationRoot+'/attendance/'+entry.dateKey)
       return blocked('effect-day-review');
    const receiptDoc=observations.find(x=>x.found?.name===expectedRoot+'/primaryIntentReceiptsV1/'+stamp.intentId)?.found;
    const physical=receiptDoc&&time(receiptDoc.updateTime);
    if(!physical||time(dayObservation.found.updateTime)!==physical||!time(dayObservation.found.createTime)||
       time(dayObservation.found.createTime)>physical)return blocked('effect-write-review');
    // Validate typed Firestore document structure without converting integer,
    // double, timestamp or nested values to lossy logical representations.
    const doc=decodePrimarySourceDocuments(encodePrimarySourceDocuments([dayObservation.found],{root:generationRoot,generation:stamp.generation}),
       {root:generationRoot,generation:stamp.generation})[0],fields=doc.fields;
    const marker=map(fields._primaryIntent),records=map(fields.records);
    if(!exact(fields,['date','records','deviceId','updatedAt','_primaryIntent'])||!text(fields.date,entry.dateKey)||
       !exact(fields.deviceId,['stringValue'])||typeof fields.deviceId.stringValue!=='string'||!fields.deviceId.stringValue||
       !exact(fields.updatedAt,['timestampValue'])||time(fields.updatedAt.timestampValue)!==receipt.committedAt||
       !exact(marker,['intentId','generation','revision','operation','payloadDigest'])||
       !text(marker.intentId,stamp.intentId)||!text(marker.generation,stamp.generation)||!integer(marker.revision,stamp.controlRevision)||
       !text(marker.operation,expectedOperation)||!text(marker.payloadDigest,prepared.digest)||!records)
       return blocked('effect-latest-marker-review');
    const keys=Object.keys(entry.records).sort();
    if(!keys.length||keys.length>100)return blocked('effect-coverage-review');
    const targeted=[];
    for(const key of keys){
       const raw=records[key],value=map(raw),original=entry.records[key];
       if(!value||!text(value.employeeId,original.employeeId)||!text(value.date,entry.dateKey)||
          (Object.hasOwn(value,'projectId')&&!(exact(value.projectId,['nullValue'])&&value.projectId.nullValue===null)
           ?!text(value.projectId,entry.scope.projectId):entry.scope.projectId!==entry.scope.defaultProjectId))
          return blocked('effect-record-review');
       targeted.push([key,raw]);
    }
    // Exclude unrelated employee records and physical generation metadata.
    // This digest is a hypothetical exact effect fingerprint for this
    // original operation; actual server must record it at commit time.
    const effectDigest=await fingerprint({root:expectedRoot,ownerUid:expectedOwnerUid,stamp,entry,inputDigest:prepared.digest,targeted});
    return Object.freeze({matches:true,status:'latest-effect-candidate',effectDigest,targetedCount:targeted.length,
       retirementAuthorized:false,writeAuthorized:false,resendAuthorized:false});
 }catch(_){return blocked('effect-observation-review');}
}

async function fingerprint({root,ownerUid,stamp,entry,inputDigest,targeted}){
 return canonicalPrimaryDigest(encodePrimaryCanonicalValue({protocol:'fixture-original-attendance-effect-v1',root,ownerUid,
  intentId:stamp.intentId,inputDigest,date:entry.dateKey,projectId:entry.scope.projectId,records:targeted}));
}
// Mirror only the supported synthetic transaction writer's typed wire format.
// Unknown values must not be coerced, silently omitted, or called equivalent.
function fixtureWire(value,depth=0){
 if(depth>64)throw Error('fixture wire review');
 if(value===null)return {nullValue:null};
 if(typeof value==='string')return {stringValue:value};
 if(typeof value==='boolean')return {booleanValue:value};
 if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))
    return Number.isSafeInteger(value)?{integerValue:String(value)}:{doubleValue:value};
 if(Array.isArray(value))return {arrayValue:{values:value.map(v=>fixtureWire(v,depth+1))}};
 if(value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null))
    return {mapValue:{fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,fixtureWire(v,depth+1)]))}};
 throw Error('fixture wire review');
}
/**
 * Candidate from a *proposed* authoritative merged plan before a fictional
 * commit. The caller can fabricate this input, so it never authenticates
 * the plan or grants authority. A future writer must bind it within the
 * actual atomic server transaction. Used only to compare fixture readback.
 */
export async function fingerprintPlannedEffectForFixture(options){
 try{
  const {row,expectedRoot,expectedOwnerUid,expectedOperation,planCanonical}=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options));
  if(typeof expectedRoot!=='string'||!/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/.test(expectedRoot)||
     !expectedRoot.endsWith('/users/'+expectedOwnerUid)||typeof expectedOperation!=='string'||!/^op-[A-Za-z0-9_-]{1,64}$/.test(expectedOperation))
     return blocked('effect-plan-context-review');
  const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid});
  if(!prepared.ok)return blocked(prepared.reason);
  const {primaryIntent:stamp,originalEntry:entry}=decodePrimaryCanonicalValue(prepared.canonical),plan=decodePrimaryCanonicalValue(planCanonical);
  if(stamp.generation==='legacy'||!entry.scope.enabled||!exact(plan,['ownerUid','generation','revision','operation','intentId','payloadDigest','dateKey','records'])||
     plan.ownerUid!==expectedOwnerUid||plan.generation!==stamp.generation||plan.revision!==stamp.controlRevision||plan.operation!==expectedOperation||
     plan.intentId!==stamp.intentId||plan.payloadDigest!==prepared.digest||plan.dateKey!==entry.dateKey||
     !plan.records||typeof plan.records!=='object'||Array.isArray(plan.records))return blocked('effect-plan-context-review');
  const keys=Object.keys(entry.records).sort();
  if(!keys.length||keys.length>100)return blocked('effect-coverage-review');
  const targeted=[];
  for(const k of keys){
   const record=plan.records[k],original=entry.records[k];
   if(!record||typeof record!=='object'||Array.isArray(record)||record.employeeId!==original.employeeId||record.date!==entry.dateKey||
      (record.projectId??entry.scope.defaultProjectId)!==entry.scope.projectId)return blocked('effect-record-review');
   targeted.push([k,fixtureWire(record)]);
  }
  const effectDigest=await fingerprint({root:expectedRoot,ownerUid:expectedOwnerUid,stamp,entry,inputDigest:prepared.digest,targeted});
  return Object.freeze({matches:true,status:'planned-effect-candidate',effectDigest,targetedCount:targeted.length,
     retirementAuthorized:false,writeAuthorized:false,resendAuthorized:false});
 }catch(_){return blocked('effect-plan-review');}
}
