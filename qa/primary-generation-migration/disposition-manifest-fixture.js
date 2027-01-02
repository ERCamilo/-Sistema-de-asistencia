/**
 * QA-only synthetic bounded Merkle commitment to disposition entries.
 * Demonstrates a compact presence proof, NOT provenance, authentication,
 * non-inclusion, server permission, or real generation retirement.
 * The committed header contains a known pre-seal time, never a future
 * server-assigned commit version. Publication is independently observed.
 * All inputs are hypothetical. No production callers, writes or network.
 */
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue,canonicalPrimaryDigest} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
const MAX=4096,genKeys=['generation','revision','operation','reservationVersion'];
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const intent=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const resolution=x=>typeof x==='string'&&/^resolution-[A-Za-z0-9_-]{1,96}$/.test(x);
const time=x=>{
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])return null;
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const validGen=g=>exact(g,genKeys)&&typeof g.generation==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(g.generation)&&
 Number.isSafeInteger(g.revision)&&g.revision>0&&typeof g.operation==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(g.operation)&&!!time(g.reservationVersion);
function validHeader(h){
 if(!exact(h,['root','ownerUid','from','to','freezeAt','pinnedAt','sealedAt','sourceDigest','targetDigest'])||
  typeof h.ownerUid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(h.ownerUid)||typeof h.root!=='string'||
  !/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/.test(h.root)||!h.root.endsWith('/users/'+h.ownerUid)||
  !validGen(h.from)||!validGen(h.to)||h.from.generation===h.to.generation||h.from.operation===h.to.operation||h.to.revision!==h.from.revision+1||
  !hash(h.sourceDigest)||!hash(h.targetDigest))return false;
 const freeze=time(h.freezeAt),pin=time(h.pinnedAt),sealed=time(h.sealedAt),old=time(h.from.reservationVersion),reserved=time(h.to.reservationVersion);
 return !!(freeze&&pin&&sealed&&old<=freeze&&reserved>=freeze&&reserved<=pin&&pin>=freeze&&sealed>=pin);
}
function validEntry(e,h){
 if(!exact(e,['intentId','payloadDigest','originalReceiptVersion','sourceEffectDigest','targetEffectDigest','kind','resolutionId'])||
  !intent(e.intentId)||!hash(e.payloadDigest)||!time(e.originalReceiptVersion)||time(e.originalReceiptVersion)>time(h.freezeAt)||
  !hash(e.sourceEffectDigest))return false;
 if(e.kind==='retained')return e.targetEffectDigest===e.sourceEffectDigest&&e.resolutionId===null;
 if(e.kind==='superseded')return hash(e.targetEffectDigest)&&e.targetEffectDigest!==e.sourceEffectDigest&&resolution(e.resolutionId);
 if(e.kind==='excluded')return e.targetEffectDigest===null&&resolution(e.resolutionId);
 if(e.kind==='unknown')return e.targetEffectDigest===null&&e.resolutionId===null;
 return false;
}
const perms={writeAuthorized:false,inclusionAuthorized:false,retirementAuthorized:false,resendAuthorized:false};
const hold=reason=>Object.freeze({ok:false,matches:false,reason,...perms});
const digest=data=>canonicalPrimaryDigest(encodePrimaryCanonicalValue(data));
const head=h=>digest({protocol:'fixture-disposition-header-v1',header:h});
const leaf=(headerDigest,index,entry)=>digest({protocol:'fixture-disposition-leaf-v1',headerDigest,index,entry});
const parent=(left,right)=>digest({protocol:'fixture-disposition-node-v1',left,right});
const manifest=(headerDigest,count,treeRoot)=>digest({protocol:'fixture-disposition-manifest-v1',headerDigest,count,treeRoot});
const copy=x=>decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(x));
const countOK=n=>Number.isSafeInteger(n)&&n>0&&n<=MAX;
export async function buildDispositionManifestForFixture(options){
 try{
  const d=Object.getOwnPropertyDescriptor(options,'entries');
  if(!d||!Object.hasOwn(d,'value')||!Array.isArray(d.value)||!countOK(d.value.length))return hold('manifest-count-review');
  const {header,entries,requestedIntentId}=copy(options);
  if(!validHeader(header)||!intent(requestedIntentId)||entries.some(e=>!validEntry(e,header)))return hold('manifest-content-review');
  entries.sort((a,b)=>a.intentId<b.intentId?-1:a.intentId>b.intentId?1:0);
  if(entries.some((e,i)=>i>0&&e.intentId===entries[i-1].intentId))return hold('manifest-duplicate-review');
  const count=entries.length,index=entries.findIndex(e=>e.intentId===requestedIntentId);
  if(index<0)return hold('manifest-intent-not-found');
  const headerDigest=await head(header),siblings=[];
  let layer=[];
  for(let i=0;i<count;i++)layer.push(await leaf(headerDigest,i,entries[i]));
  let cursor=index;
  while(layer.length>1){
    siblings.push(layer[cursor^1]??layer[cursor]);
    const next=[];
    for(let i=0;i<layer.length;i+=2)next.push(await parent(layer[i],layer[i+1]??layer[i]));
    cursor=Math.floor(cursor/2);layer=next;
  }
  const proof=Object.freeze({count,index,entry:Object.freeze(entries[index]),siblings:Object.freeze(siblings)});
  return Object.freeze({ok:true,manifestDigest:await manifest(headerDigest,count,layer[0]),headerDigest,count,proof,...perms});
 }catch(_){return hold('manifest-content-review');}
}
export async function verifyDispositionInclusionForFixture(options){
 try{
  const {header,expectedManifestDigest,expectedCount,expectedIntentId,proof}
   =decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options,{maxBytes:128*1024}));
  if(!validHeader(header)||!hash(expectedManifestDigest)||!countOK(expectedCount)||!intent(expectedIntentId)||
     !exact(proof,['count','index','entry','siblings'])||proof.count!==expectedCount||
     !Number.isSafeInteger(proof.index)||proof.index<0||proof.index>=proof.count||
     !validEntry(proof.entry,header)||proof.entry.intentId!==expectedIntentId||!Array.isArray(proof.siblings)||
     proof.siblings.length!==Math.ceil(Math.log2(proof.count))||proof.siblings.some(s=>!hash(s)))return hold('proof-shape-review');
  const headerDigest=await head(header);
  let value=await leaf(headerDigest,proof.index,proof.entry),width=proof.count,index=proof.index;
  for(const sibling of proof.siblings){
    // In an odd-width layer, only the rightmost absent partner is
    // duplicated. The explicit count and index are bound into the root.
    if(index%2===0&&index+1===width&&sibling!==value)return hold('proof-odd-partner-review');
    value=index%2===0?await parent(value,sibling):await parent(sibling,value);
    index=Math.floor(index/2);width=Math.ceil(width/2);
  }
  if(width!==1||index!==0||await manifest(headerDigest,proof.count,value)!==expectedManifestDigest)return hold('proof-root-review');
  return Object.freeze({matches:true,status:'disposition-inclusion-candidate',headerDigest,entry:Object.freeze(proof.entry),...perms});
 }catch(_){return hold('proof-content-review');}
}
