import { dedupKeyForRecord } from './RecordKey.js';

// A complete download must be representable without silently choosing between
// records. This guard intentionally does not merge, repair or infer identities.
function validCloudAttendanceDate(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000-'))return false;
    const date=new Date(value+'T00:00:00.000Z');
    // Date normalizes some impossible days; only accept the exact calendar key.
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
export function primaryCloudIdentitiesAreDistinct({employees,positions,leaders,attendance},scope){
    const validId=value=>((typeof value==='string'&&value.trim()!=='')||
        (typeof value==='number'&&Number.isFinite(value)&&value!==0));
    for(const records of [employees,positions,leaders]){
        const ids=new Set();
        for(const record of records){
            if(!record||typeof record!=='object'||!validId(record.id))return false;
            const id=String(record.id).trim();
            if(ids.has(id))return false;
            ids.add(id);
        }
    }
    // The full-state transaction deduplicates leaders by their scoped ficha.
    // Capture the same scope used by the eventual write.
    const leaderKeys=new Set();
    for(const leader of leaders){
        const key=dedupKeyForRecord(leader,scope);
        if(!key||leaderKeys.has(key))return false;
        leaderKeys.add(key);
    }
    const identities=new Set(),storageKeys=new Set();
    for(const [key,record] of Object.entries(attendance)){
        if(!record||typeof record!=='object'||!validId(record.employeeId)||
            !validCloudAttendanceDate(record.date))return false;
        const identity=`${record.employeeId}-${record.date}`;
        const legacyIdentity=`${record.employeeId}_${record.date}`;
        if(key!==identity&&key!==legacyIdentity)return false;
        // saveState spreads the embedded key over the map key; allow genuine
        // legacy separators but not a key belonging to another jornada.
        const storageKey=Object.hasOwn(record,'key')?record.key:key;
        if(storageKey!==identity&&storageKey!==legacyIdentity)return false;
        if(identities.has(identity)||storageKeys.has(storageKey))return false;
        identities.add(identity);storageKeys.add(storageKey);
    }
    return true;
}
