// Conservative exact reference search, including keyed historical snapshots.
// A false positive retains the catalogue entry rather than destroying history.
export function collectPositionReferences(value, ids, found=new Set()) {
    if (typeof value==='string' || typeof value==='number') {
        if(ids.has(String(value)))found.add(String(value));
    } else if (value && typeof value==='object') {
        for(const [key,item] of Object.entries(value)){
            if(ids.has(key))found.add(key);
            collectPositionReferences(item,ids,found);
        }
    }
    return found;
}
export function samePositionSnapshot(a,b) {
    const canonical=value=>{
        if(value instanceof Date)return value.toISOString();
        if(Array.isArray(value))return value.map(canonical);
        if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort()
            .filter(k=>value[k]!==undefined).map(k=>[k,canonical(value[k])]));
        return value;
    };
    return JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
}

// Different terms, status or history are not a disposable duplicate.
export function samePositionTerms(a,b) {
    const content=({id,updatedAt,name,...rest})=>rest;
    return samePositionSnapshot(content(a),content(b));
}
