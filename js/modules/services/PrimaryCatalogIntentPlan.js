/**
 * Inactive catalog-only planning seam. Does not authenticate, dispatch,
 * acknowledge, or write anything. A future trusted same-transaction reader
 * must supply the actual current snapshots and receipt. Mixed entities and
 * salary-affecting changes remain whole for review: never split a queue row.
 */
import {encodePrimaryCanonicalValue as encode,decodePrimaryCanonicalValue as decode,canonicalPrimaryDigest} from './PrimaryIntentCanonicalCodec.js';
import {PRIMARY_GENERATION_INTENT_KIND} from './PrimaryGenerationIntentKind.js';
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>!!o&&typeof o==='object'&&(Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null);
const exact=(o,keys)=>plain(o)&&Object.keys(o).length===keys.length&&keys.every(k=>own(o,k));
const id=x=>typeof x==='string'&&x.length>0&&x.length<=256&&x.trim()===x&&!/[\/\u0000-\u001f\u007f]/.test(x)&&!x.startsWith('legacy-unresolved:');
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const stampTime=x=>Number.isSafeInteger(x)&&x>=0;
const revisionText=x=>typeof x==='string'&&x.length>0&&x.length<=16384;
const same=(a,b)=>encode(a)===encode(b);
const protocol='primary-catalog-intent-v1';
const blocked=reason=>Object.freeze({ok:false,reason,writeAuthorized:false});
const fail=reason=>{throw Object.assign(Error('Catalog intent requires review: '+reason),{code:reason});};
const snapshot=x=>decode(encode(x));
const wire=x=>{
    if(x===null||typeof x==='string'||typeof x==='boolean')return;
    if(typeof x==='number'&&Number.isFinite(x)&&!Object.is(x,-0))return;
    if(Array.isArray(x)){x.forEach(wire);return;}
    if(plain(x)){Object.values(x).forEach(wire);return;}
    fail('catalog-wire-review');
};
function validate(envelope,owner){
    const s=envelope?.primaryIntent,e=envelope?.originalEntry;
    if(!exact(envelope,['protocol','ownerUid','primaryIntent','originalEntry'])||envelope.protocol!==protocol||
        !/^[A-Za-z0-9_-]{1,128}$/.test(typeof owner==='string'?owner:'')||envelope.ownerUid!==owner||
        !exact(s,['protocol','state','intentId','ownerUid','ownerRevision','datasetRevision','generation','activeKind','receiptDigest','controlHash','controlRevision','controlCount'])||
        s.protocol!==1||s.state!=='bound'||s.ownerUid!==owner||!/^intent-[A-Za-z0-9_-]{1,96}$/.test(typeof s.intentId==='string'?s.intentId:'')||
        !revisionText(s.ownerRevision)||!revisionText(s.datasetRevision)||!hash(s.receiptDigest)||
        s.activeKind!=='replace'||!/^g-[A-Za-z0-9_-]{1,64}$/.test(typeof s.generation==='string'?s.generation:'')||
        !hash(s.controlHash)||!Number.isSafeInteger(s.controlRevision)||s.controlRevision<1||!stampTime(s.controlCount))
        fail('catalog-origin-review');
    const required=['kind','employees','positions','leaders','schemaVersion','ts','status','scope'];
    if(!plain(e)||!required.every(k=>own(e,k))||Object.keys(e).some(k=>![...required,'receiptId'].includes(k))||
        e.kind!=='entities'||e.status!=='pending'||!stampTime(e.ts)||e.schemaVersion!==4||
        (own(e,'receiptId')&&!id(e.receiptId)))fail('catalog-envelope-review');
    if(!Array.isArray(e.employees)||e.employees.length!==0)fail('catalog-mixed-entities-review');
    if(!exact(e.scope,['enabled','projectId','defaultProjectId'])||e.scope.enabled!==true||!id(e.scope.projectId)||
        (e.scope.defaultProjectId!==null&&!id(e.scope.defaultProjectId)))fail('catalog-scope-review');
    if(!Array.isArray(e.positions)||!Array.isArray(e.leaders)||(!e.positions.length&&!e.leaders.length))fail('catalog-envelope-review');
    for(const entries of [e.positions,e.leaders]){
        const seen=new Set();
        for(const record of entries){
            if(!plain(record)||!id(record.id)||seen.has(record.id)||record.projectId!==e.scope.projectId||
                !stampTime(record.updatedAt)||record.deleted===true||typeof record.name!=='string'||!record.name.trim()||
                typeof record.active!=='boolean'||record.deletedAt!=null||record.mergedIntoId!=null)fail('catalog-record-review');
            seen.add(record.id);wire(record);
        }
    }
}
export async function preparePrimaryCatalogIntent({row,expectedOwnerUid}={}){
    try{
        const r=snapshot(row);
        if(!exact(r,['key','kind','ownerUid','status','ts','originalKind','originalEntry','primaryIntent'])||
            r.kind!==PRIMARY_GENERATION_INTENT_KIND||r.originalKind!=='entities'||r.status!=='pending'||
            !Number.isSafeInteger(r.key)||r.key<1||r.ownerUid!==expectedOwnerUid||r.ts!==r.originalEntry?.ts)fail('catalog-envelope-review');
        const envelope={protocol,ownerUid:r.ownerUid,primaryIntent:r.primaryIntent,originalEntry:r.originalEntry};
        validate(envelope,expectedOwnerUid);
        const canonical=encode(envelope),digest=await canonicalPrimaryDigest(canonical);
        return Object.freeze({ok:true,canonical,digest,writeAuthorized:false});
    }catch(e){return blocked(e?.code||'catalog-envelope-review');}
}
export async function verifyPrimaryCatalogIntent({canonical,digest,expectedOwnerUid}={}){
    try{
        if(!hash(digest))fail('catalog-envelope-review');
        const envelope=decode(canonical);
        validate(envelope,expectedOwnerUid);
        if(await canonicalPrimaryDigest(canonical)!==digest)fail('primary-content-digest-mismatch');
        return Object.freeze({ok:true,canonical,digest,writeAuthorized:false});
    }catch(e){return blocked(e?.code||'catalog-envelope-review');}
}
const mutable=Object.freeze({positions:['color','icon'],leaders:['icon','phone','email','notes']});
function cosmeticValue(field,v){
    return (field==='icon'&&v===null)||(typeof v==='string'&&v.length<=16384);
}
function compareEntry(kind,proposed,remote,scope){
    if(!plain(remote)||remote.id!==proposed.id||remote.projectId!==scope.projectId||
        !stampTime(remote.updatedAt)||remote.deleted===true||remote.deletedAt!=null||remote.mergedIntoId!=null)fail('catalog-existing-record-review');
    wire(remote);
    if(same(proposed,remote))return null;
    // Unknown fields, titles, numbers, status histories, assignment and
    // financial data must remain byte-equivalent, including field presence.
    const allowed=mutable[kind];
    for(const k of new Set([...Object.keys(proposed),...Object.keys(remote)])){
        if(own(proposed,k)!==own(remote,k))fail('catalog-field-review');
        if(same(proposed[k],remote[k]))continue;
        if(k==='updatedAt')continue;
        if(!allowed.includes(k)||!cosmeticValue(k,proposed[k]))fail('catalog-field-review');
    }
    if(proposed.updatedAt<=remote.updatedAt)fail('catalog-concurrent-review');
    const changed=allowed.some(k=>!same(proposed[k],remote[k]));
    if(!changed)fail('catalog-timestamp-review');
    return proposed;
}
export async function prepareTrustedPrimaryCatalogPlan({canonical,digest,authenticatedOwnerUid,observed}={}){
    try{
        const current=snapshot(observed);
        const verified=await verifyPrimaryCatalogIntent({canonical,digest,expectedOwnerUid:authenticatedOwnerUid});
        if(!verified.ok)return verified;
        const {primaryIntent:s,originalEntry:e}=decode(verified.canonical),c=current?.control,r=current?.reservation,p=current?.project;
        if(!exact(current,['ownerUid','control','reservation','project','defaultProjectId','receipt','positions','leaders'])||
            current.ownerUid!==authenticatedOwnerUid||current.defaultProjectId!==e.scope.defaultProjectId||
            !plain(p)||p.id!==e.scope.projectId||p.status!=='active'||p.deletedAt!=null||p.deleted||p.mergedIntoId||p.deletionRequestedAt!=null)
            fail('catalog-trusted-scope-review');
        if(!exact(c,['active','activeKind','phase','kind','result','target','operation','revision','hash','count'])||
            c.active!==s.generation||c.activeKind!=='replace'||c.phase!=='idle'||c.kind!=='replace'||c.result!=='committed'||c.target!==''||
            !/^op-[A-Za-z0-9_-]{1,64}$/.test(typeof c.operation==='string'?c.operation:'')||
            c.revision!==s.controlRevision||c.hash!==s.controlHash||c.count!==s.controlCount||
            !exact(r,['generation','revision','operation'])||r.generation!==c.active||r.revision!==c.revision||r.operation!==c.operation)
            fail('catalog-generation-review');
        // No receipt contract for this kind yet. Existing or ambiguous
        // receipts must not be interpreted as success or retired here.
        if(!exact(current.receipt,['intentId','exists','data'])||current.receipt.intentId!==s.intentId||
            current.receipt.exists!==false||current.receipt.data!==null)fail('catalog-receipt-review');
        const changes={positions:[],leaders:[]};
        for(const kind of Object.keys(changes)){
            if(!plain(current[kind]))fail('catalog-existing-record-review');
            for(const record of e[kind]){
                if(!own(current[kind],record.id))fail('catalog-existing-record-review');
                const next=compareEntry(kind,record,current[kind][record.id],e.scope);
                if(next)changes[kind].push(next);
            }
        }
        return Object.freeze({ok:true,status:changes.positions.length+changes.leaders.length?'proposed':'unchanged',
            digest:verified.digest,canonicalChanges:encode(changes),writeAuthorized:false});
    }catch(e){return blocked(e?.code||'catalog-trusted-input-review');}
}
