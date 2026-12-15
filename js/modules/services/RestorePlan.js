// A restore plan lives with its outbox rows and receipts. No payload is
// needed to inspect the dependency graph after successful upload.
const version=1;
const fail=()=>Object.assign(Error('El plan de recuperación no es verificable.'),{code:'failed-precondition'});
const id=value=>String(value??'');
const groupFor=(row,index)=>{
    if(row.kind==='restoreCash')return JSON.stringify(['cash',row.col,id(row.record?.id)]);
    if(row.kind==='restorePayroll')return JSON.stringify(['payroll',id(row.closure?.id)]);
    if(row.kind==='entities')return JSON.stringify(['entities',...['employees','positions','leaders'].map(field=>(row[field]||[]).map(item=>id(item.id)).sort())]);
    if(row.kind==='daily')return JSON.stringify(['daily',row.dateKey,row.scope?.projectId??null]);
    return JSON.stringify([row.kind,index]);
};

export function createRestorePlan(rows){
    const projects=new Map(),periods=new Map(),employees=new Map(),entities=[],catalog=[],settings=[];
    const register=(map,key,index)=>{if(!key||map.has(key))throw fail();map.set(key,index);};
    rows.forEach((row,index)=>{
        if(row.kind==='restoreCash'&&row.col==='projects')register(projects,id(row.record?.id),index);
        if(row.kind==='restoreCash'&&row.col==='periods')register(periods,id(row.record?.id),index);
        if(row.kind==='entities'){
            entities.push(index);
            for(const employee of row.employees||[])register(employees,id(employee.id),index);
            if(row.positions?.length||row.leaders?.length)catalog.push(index);
        }
        if(row.kind==='settings')settings.push(index);
    });
    const result=rows.map((row,index)=>{
        const deps=[];
        if(row.kind==='restoreCash'&&row.col!=='projects'){
            if(projects.has(id(row.record?.projectId)))deps.push(projects.get(id(row.record.projectId)));
            if(row.col==='movements'&&periods.has(id(row.record?.periodId)))deps.push(periods.get(id(row.record.periodId)));
        }
        if(row.kind==='entities'&&row.employees?.length&&!catalog.includes(index))deps.push(...catalog);
        if(row.kind==='restorePayroll'){
            const refs=row.closure?.paymentRefs,linked=row.closure?.linkedPaymentRefs;
            const known=Array.isArray(refs)&&(linked===undefined||Array.isArray(linked));
            const targets=known?[...refs,...(linked||[])].map(ref=>employees.get(id(ref?.employeeId))):[];
            // Unknown/missing references retain conservative dependency on the
            // complete entity surface. The remote writer must prove the abonos.
            deps.push(...(known&&targets.every(i=>i!==undefined)?targets:entities));
            if(Array.isArray(row.closure?.rows))deps.push(...row.closure.rows.map(item=>employees.get(id(item?.employeeId))).filter(i=>i!==undefined));
        }
        if(row.kind==='settings'){const previous=settings.filter(i=>i<index).at(-1);if(previous!==undefined)deps.push(previous);}
        if(row.kind==='daily'&&row.restoreProgressive){
            const records=Object.values(row.records||{});
            const targets=records.map(record=>employees.get(id(record?.employeeId)));
            deps.push(...(targets.every(i=>i!==undefined)?targets:entities));
        }
        if(row.kind==='mirror')deps.push(...settings);
        return {...row,restorePlanVersion:version,restoreGroup:groupFor(row,index),restoreDependencies:[...new Set(deps)]};
    });
    if(!inspectRestorePlan(result.map((row,index)=>({...row,key:index,ownerUid:'plan',restoreId:'plan',
        restoreIndex:index,restoreCount:result.length,status:'pending'})),'plan','plan'))throw fail();
    return result;
}

// Supports old receipts/rows without plan metadata. New plans never fall
// back to legacy ordering on a missing or unknown version/dependency list.
export function inspectRestorePlan(rows,ownerUid,operationId){
    if(!ownerUid||!operationId||!Array.isArray(rows)||!rows.length)return null;
    const count=rows.length,byIndex=new Map(),keys=new Set(),groups=new Set();
    const modern=rows.some(row=>row.restorePlanVersion!==undefined||row.restoreGroup!==undefined);
    for(const row of rows){
        if(row.ownerUid!==ownerUid||row.restoreId!==operationId||row.restoreCount!==count||
            !Number.isInteger(row.restoreIndex)||row.restoreIndex<0||row.restoreIndex>=count||
            row.key===undefined||keys.has(row.key)||byIndex.has(row.restoreIndex)||
            !['pending','dead','confirmed'].includes(row.status)||
            (row.status==='confirmed')!==(row.kind==='restoreReceipt'))return null;
        if(modern&&(row.restorePlanVersion!==version||typeof row.restoreGroup!=='string'||!row.restoreGroup||
            groups.has(row.restoreGroup)||!Array.isArray(row.restoreDependencies)))return null;
        byIndex.set(row.restoreIndex,row);keys.add(row.key);groups.add(row.restoreGroup);
    }
    const cashProjects=new Map(),cashPeriods=new Map(),employeeGroups=new Map(),entityGroups=[],catalogGroups=[],settingGroups=[];
    if(modern){
        try{
            for(const [index,row] of byIndex){
                const group=JSON.parse(row.restoreGroup);
                if(!Array.isArray(group)||!group.length)return null;
                const type=group[0];
                if(type==='cash'){
                    if(group[1]==='projects')cashProjects.set(group[2],index);
                    if(group[1]==='periods')cashPeriods.set(group[2],index);
                }
                if(type==='entities'){
                    if(group.length!==4||group.slice(1).some(items=>!Array.isArray(items)))return null;
                    entityGroups.push(index);
                    if(group[2].length||group[3].length)catalogGroups.push(index);
                    for(const employee of group[1]){
                        if(!employee||employeeGroups.has(employee))return null;
                        employeeGroups.set(employee,index);
                    }
                }
                if(type==='settings')settingGroups.push(index);
                if(row.status!=='confirmed'){
                    if(row.kind==='entities'){
                        if(type!=='entities'||['employees','positions','leaders'].some((field,i)=>
                            (row[field]||[]).some(item=>!group[i+1].includes(id(item.id)))))return null;
                    }else if(groupFor(row,index)!==row.restoreGroup)return null;
                }
            }
        }catch(_){return null;}
    }
    const required=(row,index)=>{
        const list=[];
        if(row.kind==='restoreCash'&&row.col!=='projects'){
            if(cashProjects.has(id(row.record?.projectId)))list.push(cashProjects.get(id(row.record.projectId)));
            if(row.col==='movements'&&cashPeriods.has(id(row.record?.periodId)))list.push(cashPeriods.get(id(row.record.periodId)));
        }
        if(row.kind==='entities'&&!catalogGroups.includes(index)){
            const group=JSON.parse(row.restoreGroup);
            if(group[1].length)list.push(...catalogGroups);
        }
        if(row.kind==='restorePayroll'){
            const refs=row.closure?.paymentRefs,linked=row.closure?.linkedPaymentRefs;
            const known=Array.isArray(refs)&&(linked===undefined||Array.isArray(linked));
            const targets=known?[...refs,...(linked||[])].map(ref=>employeeGroups.get(id(ref?.employeeId))):[];
            list.push(...(known&&targets.every(i=>i!==undefined)?targets:entityGroups));
            if(Array.isArray(row.closure?.rows))list.push(...row.closure.rows.map(item=>employeeGroups.get(id(item?.employeeId))).filter(i=>i!==undefined));
        }
        if(row.kind==='daily'&&row.restoreProgressive){
            const targets=Object.values(row.records||{}).map(record=>employeeGroups.get(id(record?.employeeId)));
            list.push(...(targets.every(i=>i!==undefined)?targets:entityGroups));
        }
        if(row.kind==='settings'){
            const previous=settingGroups.filter(i=>i<index).sort((a,b)=>a-b).at(-1);
            if(previous!==undefined)list.push(previous);
        }
        if(row.kind==='mirror')list.push(...settingGroups);
        return list;
    };
    const deps=new Map(),children=new Map(),degree=new Map();
    for(const [index,row] of byIndex){
        const list=Array.isArray(row.restoreDependencies)?row.restoreDependencies:
            (row.kind==='restoreCash'||row.kind==='restorePayroll'?Array.from({length:index},(_,i)=>i):[]);
        if(new Set(list).size!==list.length||list.some(i=>!Number.isInteger(i)||i===index||!byIndex.has(i)))return null;
        if(modern&&row.status!=='confirmed'&&required(row,index).some(i=>!list.includes(i)))return null;
        if(modern&&row.status==='confirmed'&&list.some(i=>byIndex.get(i).status!=='confirmed'))return null;
        deps.set(index,list);degree.set(index,list.length);
        for(const i of list){if(!children.has(i))children.set(i,[]);children.get(i).push(index);}
    }
    const ready=[...byIndex.keys()].sort((a,b)=>a-b).filter(i=>degree.get(i)===0),order=[];
    for(let cursor=0;cursor<ready.length;cursor++){
        const index=ready[cursor];order.push(index);
        for(const child of children.get(index)||[]){
            degree.set(child,degree.get(child)-1);if(degree.get(child)===0)ready.push(child);
        }
    }
    if(order.length!==count)return null;
    return {byIndex,deps,order,modern};
}

export function restoreProgress(plan){
    const groups=[];let confirmed=0,review=0,pending=0,blocked=0,excluded=0;
    for(const [index,row] of [...plan.byIndex].sort(([a],[b])=>a-b)){
        const dependencies=plan.deps.get(index);
        const waiting=dependencies.some(i=>plan.byIndex.get(i).status!=='confirmed');
        const status=row.status==='confirmed'?'confirmed':row.status==='dead'?(row.restoreDecision?.kind==='exclude'?'excluded':'review'):waiting?'blocked':'pending';
        if(status==='confirmed')confirmed++;else if(status==='review')review++;else if(status==='blocked')blocked++;else if(status==='excluded')excluded++;else pending++;
        groups.push({index,group:row.restoreGroup??null,status,dependencies:[...dependencies],
            reason:row.restoreConflictEvidence?.reason??(row.restoreLocalConflict?'local-conflict':row.restoreFailureCode??null),
            ...(row.restoreConflictEvidence?{reviewVersion:row.restoreConflictEvidence.version}:{}),
            ...(row.restoreDecision?{decision:row.restoreDecision.kind}:{})});
    }
    return {verified:true,legacy:!plan.modern,total:groups.length,confirmed,review,pending,blocked,excluded,complete:confirmed===groups.length,groups};
}
