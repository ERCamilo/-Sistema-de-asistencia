/**
 * Distinct v3 source evidence for an inactive future local adoption.
 * A digest binds evidence to exact local payload/owner revision/operation;
 * this is not authentication, a commit receipt, or permission to adopt.
 * Only the separate private captured-plan handle can attest that a projection
 * was derived from authenticated-shaped reads. These pure hashes alone do
 * not prove that. The legacy v1/v2 verifier is not extended here.
 */
import {decodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
const fail=code=>Object.assign(Error('Versioned source proof: '+code),{code});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>!!o&&typeof o==='object'&&!Array.isArray(o)&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const exact=(o,keys)=>plain(o)&&Reflect.ownKeys(o).length===keys.length&&keys.every(k=>{
    const d=Object.getOwnPropertyDescriptor(o,k);return d?.enumerable===true&&own(d,'value');
});
const segment=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const generationId=x=>typeof x==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(x);
const operationId=x=>typeof x==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(x);
const intentId=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const text=x=>typeof x==='string'&&x.length>0&&x.length<=16384;
const rootPattern=/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/;
const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
const proofKeys=['proofVersion','root','generationRoot','generation','readTime','count','coverage','generationControl','reservation',
    'sourceDigest','receiptEvidenceDigest','receiptCount','projectionDigest','catalogCacheDigest'];
function timeKey(x){
    const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])fail('versioned-proof-time');
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
function calendar(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!x.startsWith('0000-')&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;}
function snapshotJSON(value){
    const seen=new WeakSet();
    function encode(x,depth){
        if(depth>64)throw fail('versioned-proof-content');
        if(x===null||typeof x==='string'||typeof x==='boolean')return JSON.stringify(x);
        if(typeof x==='number'&&Number.isFinite(x)&&!Object.is(x,-0))return JSON.stringify(x);
        if(!x||typeof x!=='object'||seen.has(x))throw fail('versioned-proof-content');
        seen.add(x);let out;
        if(Array.isArray(x)){
            if(Reflect.ownKeys(x).length!==x.length+1)throw fail('versioned-proof-content');
            const parts=[];
            for(let i=0;i<x.length;i++){
                const d=Object.getOwnPropertyDescriptor(x,i);
                if(!d?.enumerable||!own(d,'value'))throw fail('versioned-proof-content');
                parts.push(encode(d.value,depth+1));
            }
            out='['+parts.join(',')+']';
        }else if(plain(x)){
            const keys=Reflect.ownKeys(x);
            if(keys.some(k=>typeof k!=='string'||['__proto__','constructor','prototype'].includes(k)))throw fail('versioned-proof-content');
            out='{'+keys.sort().map(k=>{
                const d=Object.getOwnPropertyDescriptor(x,k);
                if(!d?.enumerable||!own(d,'value'))throw fail('versioned-proof-content');
                return JSON.stringify(k)+':'+encode(d.value,depth+1);
            }).join(',')+'}';
        }else throw fail('versioned-proof-content');
        seen.delete(x);return out;
    }
    const result=encode(value,0);
    if(result.length>128*1024*1024)throw fail('versioned-proof-content');
    return result;
}
function freeze(value){
    if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
    return value;
}
async function digest(value){
    if(typeof value!=='string'||typeof globalThis.crypto?.subtle?.digest!=='function'||typeof TextEncoder!=='function')throw fail('versioned-proof-digest');
    const encoded=new TextEncoder().encode(value);
    if(encoded.length>128*1024*1024)throw fail('versioned-proof-content');
    const buffer=await globalThis.crypto.subtle.digest('SHA-256',encoded);
    return Array.from(new Uint8Array(buffer),x=>x.toString(16).padStart(2,'0')).join('');
}
function verifyMetadata(p,uid,root){
    if(!segment(uid)||typeof p.root!=='string'||!rootPattern.test(p.root)||!p.root.endsWith('/users/'+uid)||(root!==undefined&&root!==p.root)||
        !generationId(p.generation)||p.generationRoot!==p.root+'/primaryGenerationsV1/'+p.generation||
        !Number.isSafeInteger(p.count)||p.count<1||p.count>100000||!exact(p.coverage,paths)||
        paths.some(k=>!Number.isSafeInteger(p.coverage[k])||p.coverage[k]<0||p.coverage[k]>100000)||
        p.coverage['data/current']!==1||p.coverage['data/settings']!==1||p.coverage['projectRegistryV1/default']>1||
        paths.reduce((sum,k)=>sum+p.coverage[k],0)!==p.count)return false;
    const c=p.generationControl,r=p.reservation,k=timeKey(p.readTime);
    if(k.slice(-4,-1)!=='000'||!exact(c,['document','readTime','exists','data'])||c.document!==p.root+'/primaryControlV1/control'||
        c.readTime!==p.readTime||c.exists!==true||!exact(c.data,['active','activeKind','target','operation','revision','kind','phase','hash','count','result'])||
        !exact(r,['document','readTime','generation','revision','operation','createTime','updateTime'])||
        r.document!==p.generationRoot||r.readTime!==p.readTime||r.generation!==p.generation||
        timeKey(r.createTime)>timeKey(r.updateTime)||timeKey(r.updateTime)>k)return false;
    const d=c.data;
    return d.active===p.generation&&d.activeKind==='replace'&&d.kind==='replace'&&d.phase==='idle'&&d.result==='committed'&&d.target===''&&
        operationId(d.operation)&&Number.isSafeInteger(d.revision)&&d.revision>0&&Number.isSafeInteger(d.count)&&d.count>=0&&hash(d.hash)&&
        r.operation===d.operation&&r.revision===d.revision;
}
export function validVersionedSourceProof(proof,uid,{bound=true,root}={}){
    try{
        return exact(proof,bound?[...proofKeys,'bindingDigest']:proofKeys)&&proof.proofVersion===3&&verifyMetadata(proof,uid,root)&&
            hash(proof.sourceDigest)&&hash(proof.receiptEvidenceDigest)&&hash(proof.projectionDigest)&&hash(proof.catalogCacheDigest)&&
            Number.isSafeInteger(proof.receiptCount)&&proof.receiptCount>=0&&proof.receiptCount<=proof.coverage.attendance&&
            (!bound||hash(proof.bindingDigest));
    }catch(_){return false;}
}
function checkRawProofSource(data,proof){
    if(data.length>128*1024*1024)throw fail('versioned-proof-content');
    const docs=decodePrimarySourceDocuments(data,{root:proof.generationRoot,generation:proof.generation});
    if(docs.length!==proof.count)throw fail('versioned-proof-origin');
    const counts=Object.fromEntries(paths.map(p=>[p,0])),marked=new Map();
    for(const doc of docs){
        const relative=doc.name.slice(proof.generationRoot.length+1),path=own(counts,relative)?relative:relative.split('/')[0];
        if(!own(counts,path)||timeKey(doc.createTime)>timeKey(doc.updateTime)||timeKey(doc.updateTime)>timeKey(proof.readTime))
            throw fail('versioned-proof-origin');
        counts[path]++;
        if(path!=='attendance'||!own(doc.fields||{},'_primaryIntent'))continue;
        const f=doc.fields,day=relative.split('/').at(-1),marker=f._primaryIntent?.mapValue?.fields;
        if(!calendar(day)||!exact(marker,['intentId','generation','revision','operation','payloadDigest'])||
            !exact(marker.intentId,['stringValue'])||!intentId(marker.intentId.stringValue)||marked.has(marker.intentId.stringValue)||
            !exact(marker.generation,['stringValue'])||marker.generation.stringValue!==proof.generation||
            !exact(marker.revision,['integerValue'])||marker.revision.integerValue!==String(proof.reservation.revision)||
            !exact(marker.operation,['stringValue'])||marker.operation.stringValue!==proof.reservation.operation||
            !exact(marker.payloadDigest,['stringValue'])||!hash(marker.payloadDigest.stringValue)||
            !exact(f.updatedAt,['timestampValue']))throw fail('versioned-proof-receipt');
        marked.set(marker.intentId.stringValue,{date:day,payloadDigest:marker.payloadDigest.stringValue,
            dayUpdateTime:timeKey(doc.updateTime),updatedAt:timeKey(f.updatedAt.timestampValue)});
    }
    if(paths.some(path=>counts[path]!==proof.coverage[path]))throw fail('versioned-proof-origin');
    return marked;
}
function receiptText(source,proof,marked){
    if(!Array.isArray(source.receipts)||source.receipts.length!==marked.size||source.receipts.length>10000||source.receipts.length>proof.coverage.attendance)
        throw fail('versioned-proof-receipt');
    let previous='';const dates=new Set();
    for(const r of source.receipts){
        if(!exact(r,['name','intentId','generation','revision','operation','payloadDigest','date','updatedAt','dayUpdateTime',
                'committedAt','createTime','updateTime','readTime'])||
            !intentId(r.intentId)||r.name!==proof.root+'/primaryIntentReceiptsV1/'+r.intentId||r.name<=previous||
            r.generation!==proof.generation||r.revision!==proof.reservation.revision||r.operation!==proof.reservation.operation||
            !hash(r.payloadDigest)||!calendar(r.date)||dates.has(r.date)||r.readTime!==proof.readTime||
            timeKey(r.updatedAt)!==timeKey(r.committedAt)||timeKey(r.dayUpdateTime)!==timeKey(r.updateTime)||
            timeKey(r.createTime)!==timeKey(r.updateTime)||timeKey(r.updatedAt)>timeKey(r.updateTime)||timeKey(r.updateTime)>timeKey(proof.readTime))
            throw fail('versioned-proof-receipt');
        const raw=marked.get(r.intentId);
        if(!raw||raw.date!==r.date||raw.payloadDigest!==r.payloadDigest||raw.dayUpdateTime!==timeKey(r.dayUpdateTime)||
            raw.updatedAt!==timeKey(r.updatedAt))throw fail('versioned-proof-receipt');
        previous=r.name;dates.add(r.date);
    }
    return snapshotJSON(source.receipts);
}
function projectionText(plan){
    const keys=['prepared','catalog','tombstoneIds','mirrorEntityShadows'];
    if(!plain(plan)||keys.some(k=>{
        const d=Object.getOwnPropertyDescriptor(plan,k);return !d?.enumerable||!own(d,'value');
    }))throw fail('versioned-proof-projection');
    return snapshotJSON(Object.fromEntries(keys.map(k=>[k,plan[k]])));
}
export async function createVersionedSourceProof({source,plan,cacheText,uid}={}){
    if(!exact(source,['root','readTime','count','coverage','encoded','sourceKind','generation','accountRoot','generationControl','reservation','receipts','writeAuthorized','adoptionAuthorized'])||
        source.sourceKind!=='versioned'||source.writeAuthorized!==false||source.adoptionAuthorized!==false||typeof source.encoded!=='string'||
        typeof cacheText!=='string'||!exact(plan,['prepared','catalog','tombstoneIds','mirrorEntityShadows']))
        throw fail('versioned-proof-content');
    // Snapshot all evidence synchronously before any async hash.
    const data=source.encoded,metadata=JSON.parse(snapshotJSON({proofVersion:3,root:source.accountRoot,generationRoot:source.root,
        generation:source.generation,readTime:source.readTime,count:source.count,coverage:source.coverage,generationControl:source.generationControl,reservation:source.reservation}));
    if(!verifyMetadata(metadata,uid)||!data.startsWith('[2,'+JSON.stringify(metadata.generationRoot)+','))throw fail('versioned-proof-origin');
    const marked=checkRawProofSource(data,metadata),receipts=receiptText(source,metadata,marked),projection=projectionText(plan),receiptCount=source.receipts.length;
    const [sourceDigest,receiptEvidenceDigest,projectionDigest,catalogCacheDigest]=await Promise.all([digest(data),digest(receipts),digest(projection),digest(cacheText)]);
    const proof=freeze({...metadata,sourceDigest,receiptEvidenceDigest,receiptCount,projectionDigest,catalogCacheDigest});
    if(!validVersionedSourceProof(proof,uid,{bound:false}))throw fail('versioned-proof-origin');
    return proof;
}
function bindingText(proof,payloadDigest,uid,identity){
    return snapshotJSON({domain:'primary-coherent-source-proof-v3',proof,payloadDigest,uid,revision:identity.revision,localCommitId:identity.localCommitId});
}
export async function bindVersionedSourceProof(proof,payloadDigest,uid,identity){
    if(!hash(payloadDigest)||!exact(identity,['revision','localCommitId'])||!text(identity.revision)||!text(identity.localCommitId)||
        !validVersionedSourceProof(proof,uid,{bound:false}))throw fail('versioned-proof-binding');
    const copied=JSON.parse(snapshotJSON(proof));
    const bindingDigest=await digest(bindingText(copied,payloadDigest,uid,identity));
    return freeze({...copied,bindingDigest});
}
export async function verifyVersionedSourceProofBinding(proof,payloadDigest,uid,expectedRoot,identity){
    try{
        if(typeof expectedRoot!=='string'||!hash(payloadDigest)||!exact(identity,['revision','localCommitId'])||!text(identity.revision)||!text(identity.localCommitId)||
            !validVersionedSourceProof(proof,uid,{root:expectedRoot}))return false;
        const {bindingDigest,...unbound}=JSON.parse(snapshotJSON(proof));
        return bindingDigest===await digest(bindingText(unbound,payloadDigest,uid,identity));
    }catch(_){return false;}
}
export async function verifyVersionedProjectionDigest(proof,plan){
    try{
        if(!plain(proof))return false;
        const d=Object.getOwnPropertyDescriptor(proof,'projectionDigest');
        return !!d?.enumerable&&own(d,'value')&&hash(d.value)&&d.value===await digest(projectionText(plan));
    }catch(_){return false;}
}
