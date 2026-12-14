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

// Do not infer financial equivalence from the catalogue alone. Preserve
// modern terms keyed by the original ID, and ambiguous allocations, for review.
export function canRemapPosition(state,source,target){
    if(!samePositionTerms(source,target))return false;
    const from=String(source.id),to=String(target.id);
    const has=(obj,id)=>Object.hasOwn(obj||{},id);
    for(const emp of state.employees||[]){
        if(has(emp.positionSalaries,from)&&has(emp.positionSalaries,to)&&
            !samePositionSnapshot(emp.positionSalaries[from],emp.positionSalaries[to]))return false;
        const complex=['positionAssignments','positionSalaryModes','customWorkingDays'];
        if(complex.some(field=>has(emp[field],from)))return false;
        // A target-specific override can reinterpret work previously using
        // the source's defaults. Be conservative where the source is used.
        const usesSource=collectPositionReferences(emp,new Set([from])).has(from);
        if(usesSource&&(complex.some(field=>has(emp[field],to))||
            has(emp.positionSalaries,to)&&!has(emp.positionSalaries,from)))return false;
    }
    for(const att of Object.values(state.attendance||{})){
        const ids=collectPositionReferences(att,new Set([from,to]));
        if(!ids.has(from))continue;
        if(has(att.positionAssignments,from)||has(att.positionAssignments,to)||
            has(att.positionSalaryModes,from)||has(att.positionSalaryModes,to)||
            ids.has(to))return false;
    }
    return true;
}
