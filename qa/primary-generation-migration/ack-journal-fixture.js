/**
 * Test-only durability experiment. The separate, explicitly fictional DB
 * contains synthetic copies. A diagnostic observation is never authority
 * to send, remove, or modify an original queue entry. No app import/caller.
 */
import {encodePrimaryCanonicalValue,canonicalPrimaryDigest,decodePrimaryCanonicalValue} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
export const FIXTURE_ACK_JOURNAL_DB='sa-primary-ack-journal-fixture-v1';
const held=reason=>Object.freeze({ok:false,reason,retirementAuthorized:false});
const exact=(a,b)=>encodePrimaryCanonicalValue(a)===b;
const id=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const time=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&!x.startsWith('0000-')&&new Date(x).toISOString().slice(0,19)===x.slice(0,19);
const safeCurrent=fn=>{try{return typeof fn==='function'&&fn()===true;}catch(_){return false;}};
export async function recordObservedAckInFixtureJournal({db,row,receipt,observation,isCurrent,abortFixtureWrite=false}={}){
    if(db?.name!==FIXTURE_ACK_JOURNAL_DB||db?.version!==1||!safeCurrent(isCurrent))return held('fixture-context-unavailable');
    let original,origin,seen,local,source,record;
    try{
        original=encodePrimaryCanonicalValue(row);origin=encodePrimaryCanonicalValue(receipt);
        local=decodePrimaryCanonicalValue(original);source=decodePrimaryCanonicalValue(origin);
        seen=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(observation));
        if(local.kind!=='primaryGenerationIntentV1'||local.status!=='pending'||local.originalKind!=='daily'||
            !Number.isSafeInteger(local.key)||local.key<1||!id(local.primaryIntent?.intentId)||
            local.ownerUid!==local.primaryIntent.ownerUid||typeof local.primaryIntent.generation!=='string'||
            source.status!=='published'||typeof source.key!=='string'||source.ownerUid!==local.ownerUid||source.sourceProof?.proofVersion!==4||
            seen.matches!==true||seen.reason!=='original-receipt-evidence-matches'||!time(seen.readTime)||
            seen.writeAuthorized!==false||seen.retirementAuthorized!==false)return held('fixture-observation-review');
        const rowDigest=await canonicalPrimaryDigest(original),receiptDigest=await canonicalPrimaryDigest(origin);
        record={key:'fixture-observed-ack:'+local.primaryIntent.intentId,status:'observed-not-retired',intentId:local.primaryIntent.intentId,
            generation:local.primaryIntent.generation,ownerUid:local.ownerUid,rowDigest,receiptDigest,readTime:seen.readTime};
    }catch(_){return held('fixture-observation-review');}
    if(!safeCurrent(isCurrent))return held('fixture-context-changed');
    return new Promise(resolve=>{
        let tx,finished=false,duplicate=false,recorded=false,abortReason='fixture-journal-aborted';
        const finish=value=>{if(!finished){finished=true;resolve(value);}};
        const abort=reason=>{abortReason=reason;if(!tx)return finish(held(reason));try{tx.abort();}catch(_){finish(held('fixture-journal-outcome-uncertain'));}};
        try{
            tx=db.transaction(['mainSyncOutbox','settings'],'readwrite');
            tx.onabort=()=>finish(held(abortReason));
            tx.onerror=()=>{abortReason='fixture-journal-aborted';};
            tx.oncomplete=()=>{
                if(!recorded)return finish(held('fixture-journal-outcome-uncertain'));
                const current=safeCurrent(isCurrent);
                finish(Object.freeze({ok:current,recorded:true,duplicate,retirementAuthorized:false,
                    ...(!current?{reason:'fixture-context-changed-after-commit'}:{})}));
            };
            const queue=tx.objectStore('mainSyncOutbox'),settings=tx.objectStore('settings');
            if(queue.keyPath!=='key'||settings.keyPath!=='key')return abort('fixture-schema-review');
            const p=queue.get(local.key),s=settings.get(source.key),j=settings.get(record.key);
            let count=0;
            const decide=()=>{
                if(++count!==3||finished)return;
                try{
                    if(!safeCurrent(isCurrent)||!exact(p.result,original)||!exact(s.result,origin))return abort('fixture-original-changed');
                    const previous=j.result;
                    if(previous){
                        const expected={...record,readTime:previous.readTime};
                        if(!time(previous.readTime)||!exact(previous,encodePrimaryCanonicalValue(expected)))
                            return abort('fixture-journal-conflict');
                        duplicate=true;recorded=true;return;
                    }
                    const write=settings.add(record);
                    write.onsuccess=()=>{if(abortFixtureWrite||!safeCurrent(isCurrent))return abort('fixture-injected-abort');recorded=true;};
                    write.onerror=()=>abort('fixture-journal-aborted');
                }catch(_){abort('fixture-journal-aborted');}
            };
            p.onsuccess=s.onsuccess=j.onsuccess=decide;
            p.onerror=s.onerror=j.onerror=()=>abort('fixture-journal-aborted');
        }catch(_){abort('fixture-journal-aborted');}
    });
}
