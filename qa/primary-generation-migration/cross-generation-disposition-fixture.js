/**
 * Fictional read-only protocol model; NOT an authenticated server reader
 * or a proof verifier. A complete hypothetical chain is a candidate only.
 * No app caller, database connection, permissions, sending or retirement.
 * All production dispositions require separate trusted verification.
 */
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
const MAX_HOPS=32,genKeys=['generation','revision','operation','reservationVersion'];
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const intent=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const resolution=x=>typeof x==='string'&&/^resolution-[A-Za-z0-9_-]{1,96}$/.test(x);
const time=x=>{
    const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])return null;
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const generation=g=>exact(g,genKeys)&&typeof g.generation==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(g.generation)&&
    Number.isSafeInteger(g.revision)&&g.revision>0&&typeof g.operation==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(g.operation)&&!!time(g.reservationVersion);
const same=(a,b)=>generation(a)&&generation(b)&&a.generation===b.generation&&a.revision===b.revision&&a.operation===b.operation&&
    time(a.reservationVersion)===time(b.reservationVersion);
const result=(status,hops=0)=>Object.freeze({status,hops,retirementAuthorized:false,resendAuthorized:false,writeAuthorized:false});
const unknown=()=>result('unknown-needs-review');
export function classifyCrossGenerationDispositionForFixture(options){
    try{
        // Bound the list before snapshotting; canonical copy rejects getters,
        // mutable aliases and unsupported values without executing accessors.
        const descriptor=Object.getOwnPropertyDescriptor(options,'transitions');
        if(!descriptor||!Object.hasOwn(descriptor,'value')||!Array.isArray(descriptor.value)||descriptor.value.length>MAX_HOPS)return unknown();
        const o=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(options,{maxBytes:128*1024}));
        if(!exact(o,['root','ownerUid','origin','current','transitions'])||
            typeof o.ownerUid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(o.ownerUid)||
            typeof o.root!=='string'||!/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/.test(o.root)||
            !o.root.endsWith('/users/'+o.ownerUid))return unknown();
        const origin=o.origin,current=o.current;
        if(!exact(origin,['root','ownerUid','intentId','payloadDigest','effectDigest','generation','receiptVersion'])||
            origin.root!==o.root||origin.ownerUid!==o.ownerUid||!intent(origin.intentId)||!digest(origin.payloadDigest)||!digest(origin.effectDigest)||
            !generation(origin.generation)||!time(origin.receiptVersion)||time(origin.generation.reservationVersion)>time(origin.receiptVersion)||
            !exact(current,[...genKeys,'readTime'])||!time(current.readTime)||time(current.readTime)<=time(origin.receiptVersion))return unknown();
        const {readTime,...target}=current;
        if(!generation(target)||time(target.reservationVersion)>time(readTime))return unknown();
        if(same(origin.generation,target))return o.transitions.length===0?result('same-generation-observation'):unknown();
        if(!o.transitions.length)return unknown();
        let previous=origin.generation,previousTime=time(origin.receiptVersion),status='retained-candidate';
        const seen=new Set([previous.generation]),operations=new Set([previous.operation]);
        for(const transition of o.transitions){
            if(!exact(transition,['root','ownerUid','from','to','freezeAt','pinnedAt','publishedAt','manifestDigest','disposition'])||
                transition.root!==o.root||transition.ownerUid!==o.ownerUid||!same(transition.from,previous)||!generation(transition.to)||
                transition.to.revision!==previous.revision+1||seen.has(transition.to.generation)||operations.has(transition.to.operation)||
                !digest(transition.manifestDigest))return unknown();
            const freeze=time(transition.freezeAt),pin=time(transition.pinnedAt),publish=time(transition.publishedAt),reserved=time(transition.to.reservationVersion);
            if(!freeze||!pin||!publish||freeze<previousTime||reserved<freeze||reserved>pin||pin<freeze||publish<=pin||publish>=time(readTime))return unknown();
            const d=transition.disposition;
            if(!exact(d,['intentId','payloadDigest','originalReceiptVersion','sourceEffectDigest','targetEffectDigest','kind','resolutionId'])||
                d.intentId!==origin.intentId||d.payloadDigest!==origin.payloadDigest||time(d.originalReceiptVersion)!==time(origin.receiptVersion)||
                d.sourceEffectDigest!==origin.effectDigest)return unknown();
            // Any non-retention is sticky. Even with a fictional resolution
            // reference we have no real authority to approve supersession.
            if(d.kind==='retained'){
                if(d.targetEffectDigest!==origin.effectDigest||d.resolutionId!==null)return unknown();
            }else if(d.kind==='superseded'){
                if(!digest(d.targetEffectDigest)||d.targetEffectDigest===origin.effectDigest||!resolution(d.resolutionId))return unknown();
                if(status==='retained-candidate')status='superseded-needs-review';
            }else if(d.kind==='excluded'){
                if(d.targetEffectDigest!==null||!resolution(d.resolutionId))return unknown();
                if(status==='retained-candidate')status='excluded-needs-review';
            }else return unknown();
            seen.add(transition.to.generation);operations.add(transition.to.operation);
            previous=transition.to;previousTime=publish;
        }
        if(!same(previous,target))return unknown();
        return result(status,o.transitions.length);
    }catch(_){return unknown();}
}
