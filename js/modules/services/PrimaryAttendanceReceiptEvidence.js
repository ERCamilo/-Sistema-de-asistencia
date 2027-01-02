/**
 * Inactive, read-only lab evidence check. A matching object is NOT proof of
 * authentication or of a trusted server response. No sender, permissions,
 * storage mutation or retirement capability exists in this module.
 * A future actual trusted adapter must establish provenance independently.
 */
import {preparePrimaryAttendanceIntent} from './PrimaryCanonicalAttendanceIntent.js';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from './PrimaryIntentCanonicalCodec.js';
const plain=o=>!!o&&typeof o==='object'&&(Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null);
const exact=(o,keys)=>plain(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const segment=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const operation=v=>typeof v==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(v);
const copy=v=>decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(v));
const blocked=reason=>Object.freeze({matches:false,reason,writeAuthorized:false,retirementAuthorized:false});
const time=v=>{
    const m=typeof v==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(v);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,19)!==m[1])return null;
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const matchFields=(fields,expected,extra=[])=>exact(fields,[...Object.keys(expected),...extra])&&
    Object.entries(expected).every(([k,v])=>typeof v==='number'
        ?Number.isSafeInteger(v)&&exact(fields[k],['integerValue'])&&fields[k].integerValue===String(v)
        :typeof v==='string'&&exact(fields[k],['stringValue'])&&fields[k].stringValue===v);

export async function inspectPrimaryAttendanceReceiptEvidenceForLab(options={}){
    try{
        const {row,expectedRoot,expectedOwnerUid,expectedOperation,expectedReservationVersion,originalReadTime,observations}=copy(options);
        const base=/^projects\/([A-Za-z0-9_-]{1,128})\/databases\/\(default\)\/documents\/users\/([A-Za-z0-9_-]{1,128})$/.exec(expectedRoot);
        const original=time(originalReadTime),reservationVersion=time(expectedReservationVersion);
        if(!base||!segment(expectedOwnerUid)||base[2]!==expectedOwnerUid||!operation(expectedOperation)||
            !original||!reservationVersion||reservationVersion>original||!Array.isArray(observations)||observations.length!==3)
            return blocked('receipt-context-review');
        const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid});
        if(!prepared.ok)return blocked(prepared.reason);
        const {primaryIntent:stamp,originalEntry:entry}=decodePrimaryCanonicalValue(prepared.canonical);
        if(stamp.generation==='legacy'||!entry.scope.enabled)return blocked('receipt-context-review');
        const names=[expectedRoot+'/primaryIntentReceiptsV1/'+stamp.intentId,
            expectedRoot+'/primaryControlV1/control',expectedRoot+'/primaryGenerationsV1/'+stamp.generation];
        let read=null;
        const documents=new Map();
        for(const observation of observations){
            if(!exact(observation,['readTime','found'])||!exact(observation.found,['name','createTime','updateTime','fields']))
                return blocked('receipt-observation-review');
            const doc=observation.found,seen=time(observation.readTime),created=time(doc.createTime),updated=time(doc.updateTime);
            if(!names.includes(doc.name)||documents.has(doc.name)||!seen||!created||!updated||
                created>updated||updated>seen||(read!==null&&read!==seen)||seen<=original)
                return blocked('receipt-observation-review');
            read=seen;documents.set(doc.name,doc);
        }
        const [receipt,control,reservation]=names.map(name=>documents.get(name));
        // Physical identity is established by the original pinned reservation,
        // not just by today's equal field values. Hold any subsequent edit.
        if(time(reservation.createTime)!==reservationVersion||time(reservation.updateTime)!==reservationVersion||
            time(control.updateTime)>original)return blocked('receipt-generation-needs-review');
        if(!matchFields(control.fields,{active:stamp.generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',
            target:'',operation:expectedOperation,revision:stamp.controlRevision,hash:stamp.controlHash,count:stamp.controlCount})||
            !matchFields(reservation.fields,{generation:stamp.generation,revision:stamp.controlRevision,operation:expectedOperation}))
            return blocked('receipt-generation-needs-review');
        if(!matchFields(receipt.fields,{intentId:stamp.intentId,kind:'daily',date:entry.dateKey,generation:stamp.generation,
            revision:stamp.controlRevision,operation:expectedOperation,payloadDigest:prepared.digest},['committedAt'])||
            !exact(receipt.fields.committedAt,['timestampValue']))
            return blocked('receipt-content-needs-review');
        const committed=time(receipt.fields.committedAt.timestampValue),created=time(receipt.createTime),updated=time(receipt.updateTime);
        // Only unchanged single-creation receipts in the original generation
        // qualify. A later generation or ambiguous timing conservatively holds.
        if(!committed||committed<=original||committed>created||created!==updated)
            return blocked('receipt-time-needs-review');
        return Object.freeze({matches:true,reason:'receipt-evidence-matches',digest:prepared.digest,readTime:read,
            committedAt:committed,writeAuthorized:false,retirementAuthorized:false});
    }catch(_){return blocked('receipt-observation-review');}
}
