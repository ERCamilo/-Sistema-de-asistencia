/**
 * S.2 transaction experiment restricted to synthetic v23 fixture databases.
 * NOT a production adoption API: no real source authorization, no
 * queue drain, no app import. Only app settings row and four entity stores
 * are replaced. All actual source mapping and admission remain separate.
 */
import {PRIMARY_LOCAL_BASELINE_STORES} from './PrimaryLocalBaseline.js';
import {projectPrimarySource} from './PrimarySourceProjection.js';
export const PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY='primaryLocalAdoptionFixtureReceipt';
const targets=Object.freeze(['employees','positions','leaders','attendance','settings']);
const names=Object.keys(PRIMARY_LOCAL_BASELINE_STORES);
const fail=code=>Object.assign(Error('Primary local adoption fixture: '+code),{code});
const valid=value=>typeof value==='string'&&value.length>0;
// Unknown structured-clone types and cycles fail closed. This fixture uses
// plain rows; never normalize or silently compress unsupported original data.
function same(a,b,depth=0,seenA=new WeakSet(),seenB=new WeakSet()){
    if(Object.is(a,b))return true;
    if(depth>64||!a||!b||typeof a!=='object'||typeof b!=='object')return false;
    const type=Object.prototype.toString.call(a);
    if(type!==Object.prototype.toString.call(b))return false;
    if(type==='[object Date]')return Object.is(Date.prototype.getTime.call(a),Date.prototype.getTime.call(b));
    if(type!=='[object Array]'&&type!=='[object Object]')return false;
    if(seenA.has(a)||seenB.has(b))return false;
    seenA.add(a);seenB.add(b);
    if(Array.isArray(a)&&a.length!==b.length)return false;
    const keys=Object.keys(a),other=Object.keys(b);
    return keys.length===other.length&&keys.every((k,i)=>k===other[i]&&same(a[k],b[k],depth+1,seenA,seenB));
}
function validRecords(records){
    if(!records||Object.keys(records).length!==targets.length||targets.some(n=>!Array.isArray(records[n])))return false;
    for(const name of targets){
        const keyPath=PRIMARY_LOCAL_BASELINE_STORES[name],seen=new Set();
        for(const row of records[name]){
            if(!row||!valid(row[keyPath])||seen.has(row[keyPath]))return false;
            seen.add(row[keyPath]);
        }
    }
    return records.settings.length===1&&records.settings[0].key==='app';
}
export async function adoptPreparedPrimaryFixture(options){return adoptPrepared(options);}
async function adoptPrepared({db,context,isCurrent,baseline,records,operationId,timeoutMs=15000}={},sourceBinding=null){
    if(!db||db.version!==23||!/^primary-local-baseline-fixture-[0-9]+$/.test(db.name)||
       !valid(context?.ownerUid)||!valid(context?.revision)||typeof isCurrent!=='function'||
       !/^fixture-[A-Za-z0-9_-]+$/.test(operationId||'')||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)
        throw fail('invalid-fixture-context');
    const identity=Object.freeze({ownerUid:context.ownerUid,revision:context.revision});
    const current=()=>{
        try{return context.ownerUid===identity.ownerUid&&context.revision===identity.revision&&isCurrent(identity)===true;}catch(_){return false;}
    };
    if(!current())throw fail('fixture-context-changed');
    const expected=structuredClone(baseline);
    const prepared=structuredClone(records);
    if(!expected||!same(expected.context,identity)||!validRecords(prepared)||
       !expected.stores||Object.keys(expected.stores).length!==names.length||
       names.some(name=>!Array.isArray(expected.stores[name]))||
       !names.every(name=>db.objectStoreNames.contains(name)))throw fail('invalid-fixture-plan');
    if(expected.stores.settings.some(row=>row.key===PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY))throw fail('receipt-already-present');
    const receipt={key:PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY,operationId,...identity,
        status:'fixture-only-pending-integration',
        ...(sourceBinding?{sourceBinding:structuredClone(sourceBinding)}:{}),
        originalQueueKeys:{mainSyncOutbox:expected.stores.mainSyncOutbox.map(row=>row.key),
            sync_queue:expected.stores.sync_queue.map(row=>row.key)}};
    if(!current())throw fail('fixture-context-changed');
    return new Promise((resolve,reject)=>{
        const tx=db.transaction(names,'readwrite');
        let aborted=null,terminal=false,pending=names.length;
        function abort(code){
            aborted=aborted||fail(code);
            try{tx.abort();}catch(_){/* oncomplete reports commit with stale context separately */}
        }
        const timer=setTimeout(()=>abort('fixture-timeout'),timeoutMs);
        function finish(success){
            if(terminal)return;
            terminal=true;clearTimeout(timer);
            if(!success)reject(aborted||fail('fixture-transaction-failed'));
            else if(aborted||!current())reject(fail('fixture-committed-context-changed'));
            else resolve({committed:true,receipt});
        }
        function check(){
            if(!current()){abort('fixture-context-changed');return false;}
            return !aborted;
        }
        tx.onabort=()=>finish(false);
        tx.onerror=()=>{aborted=aborted||fail('fixture-transaction-failed');};
        tx.oncomplete=()=>finish(true);
        function watch(req){
            req.addEventListener('success',check,{once:true});
            return req;
        }
        function verified(){
            if(--pending||!check())return;
            try{
                // No prior wipe or queue purge: the same transaction compares
                // all original rows, inserts primary rows and commits a receipt.
                for(const name of targets){
                    const store=tx.objectStore(name);
                    if(name==='settings'){
                        watch(store.put(prepared.settings[0]));
                        watch(store.add(receipt));
                    }else{
                        watch(store.clear());
                        for(const record of prepared[name])watch(store.add(record));
                    }
                }
            }catch(_){abort('fixture-write-failed');}
        }
        try{
            for(const name of names){
                const store=tx.objectStore(name);
                if(store.keyPath!==PRIMARY_LOCAL_BASELINE_STORES[name]){abort('fixture-schema-mismatch');return;}
                const rows=expected.stores[name];let index=0;
                const req=store.openCursor();
                req.onsuccess=()=>{
                    if(!check())return;
                    const cursor=req.result;
                    if(!cursor){
                        if(index!==rows.length){abort('fixture-baseline-changed');return;}
                        verified();return;
                    }
                    const row=rows[index++];
                    if(!row||!same(cursor.primaryKey,row.key)||!same(cursor.value,row.value)){
                        abort('fixture-baseline-changed');return;
                    }
                    cursor.continue();
                };
            }
        }catch(_){abort('fixture-read-failed');}
    });
}

// Fixture-only bridge from the exact typed capture to the atomic local plan.
// Deliberately rejects unresolved differences instead of deciding the user's
// worksite, financial or historical correction policy on their behalf.
function sameLogical(a,b,depth=0){
    if(Object.is(a,b))return true;
    if(depth>64||!a||!b||typeof a!=='object'||typeof b!=='object')return false;
    const at=Object.prototype.toString.call(a),bt=Object.prototype.toString.call(b);
    if(at!==bt||!['[object Object]','[object Array]'].includes(at))return false;
    if(Array.isArray(a)&&a.length!==b.length)return false;
    const ak=Object.keys(a).sort(),bk=Object.keys(b).sort();
    return ak.length===bk.length&&ak.every((k,n)=>k===bk[n]&&sameLogical(a[k],b[k],depth+1));
}
function assertSimpleRelations(proposed,old){
    const positionIds=new Set(proposed.records.positions.map(x=>x.id));
    const leaderIds=new Set(proposed.records.leaders.map(x=>x.id));
    for(const row of old.positions)if(!positionIds.has(row.value.id))throw fail('fixture-position-removal-review');
    for(const row of old.leaders)if(!leaderIds.has(row.value.id))throw fail('fixture-leader-removal-review');
    const check=(id,ids,code,required=false)=>{
        // Empty optional IDs are legacy "not chosen"; an explicit reference
        // is never guessed or repaired by this fixture.
        if(!required&&(id==null||id===''))return;
        if(!valid(id)||!ids.has(id))throw fail(code);
    };
    const position=(id,required=false)=>check(id,positionIds,'fixture-position-reference-review',required);
    const leader=(id,required=false)=>check(id,leaderIds,'fixture-leader-reference-review',required);
    const map=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
    function assignmentTerms(terms){
        if(!map(terms))throw fail('fixture-assignment-reference-review');
        position(terms.positionId);leader(terms.workLeaderId);leader(terms.payerLeaderId);
    }
    function assignments(value){
        if(value==null)return;
        if(!map(value))throw fail('fixture-assignment-reference-review');
        for(const [pid,terms] of Object.entries(value)){
            position(pid,true);assignmentTerms(terms);
            if(terms.history!=null){
                if(!Array.isArray(terms.history))throw fail('fixture-assignment-reference-review');
                for(const entry of terms.history){
                    if(!map(entry))throw fail('fixture-assignment-reference-review');
                    assignmentTerms(entry.terms);
                }
            }
        }
    }
    for(const record of proposed.records.positions){
        leader(record.leaderId);leader(record.crossProjectLeaderId);
    }
    for(const employee of proposed.records.employees){
        if(employee.positions!=null){
            if(!Array.isArray(employee.positions))throw fail('fixture-position-reference-review');
            for(const pid of employee.positions)position(pid,true);
        }
        for(const field of ['positionSalaries','positionSalaryModes','customWorkingDays']){
            if(employee[field]==null)continue;
            if(!map(employee[field]))throw fail('fixture-position-reference-review');
            for(const pid of Object.keys(employee[field]))position(pid,true);
        }
        assignments(employee.positionAssignments);
    }
    for(const record of proposed.records.attendance){
        position(record.selectedPosition);
        if(record.positionHours!=null){
            if(!Array.isArray(record.positionHours))throw fail('fixture-position-reference-review');
            for(const part of record.positionHours)position(part?.positionId,true);
        }
        assignments(record.positionAssignments);
    }
}

function assertSimplePlan(proposed,baseline){
    if(proposed.mirrorEntityShadows.length)throw fail('fixture-mirror-shadow-review');
    if(!baseline?.stores||names.some(n=>!Array.isArray(baseline.stores[n])))throw fail('invalid-fixture-baseline');
    const old=baseline.stores;
    assertSimpleRelations(proposed,old);
    const map=(rows,key)=>new Map(rows.map(r=>[r[key],r]));
    const values=n=>old[n].map(row=>row.value);
    const localProjects=map(values('projects'),'id');
    const localConfigs=map(values('projectPayrollConfigs'),'projectId');
    for(const remote of proposed.catalog.projects){
        const local=localProjects.get(remote.id);
        if(!local||local.deletedAt!=null||remote.deletedAt!=null||
            Object.keys(remote).some(k=>!sameLogical(local[k],remote[k])))throw fail('fixture-catalog-review');
    }
    for(const remote of proposed.catalog.payrollConfigs){
        const local=localConfigs.get(remote.projectId);
        if(!local||Object.keys(remote).some(k=>!sameLogical(local[k],remote[k])))throw fail('fixture-config-review');
    }
    for(const name of ['employees','positions','leaders','attendance']){
        for(const record of proposed.records[name]){
            if(record.projectId!=null&&(!valid(record.projectId)||!localProjects.has(record.projectId)||
                localProjects.get(record.projectId).deletedAt!=null))throw fail('fixture-worksite-review');
        }
    }
    const newEmployees=map(proposed.records.employees,'id');
    for(const oldEmployee of values('employees')){
        const incoming=newEmployees.get(oldEmployee.id);
        if(!incoming)throw fail('fixture-employee-removal-review');
        for(const field of ['loans','advances','bonuses','deductions']){
            if(!sameLogical(oldEmployee[field],incoming[field]))throw fail('fixture-financial-review');
        }
    }
    const oldAttendance=map(values('attendance'),'key');
    const newAttendance=map(proposed.records.attendance,'key');
    for(const key of oldAttendance.keys())if(!newAttendance.has(key))throw fail('fixture-attendance-removal-review');
    for(const incoming of proposed.records.attendance){
        if(!newEmployees.has(incoming.employeeId))throw fail('fixture-historical-dependency-review');
    }
    for(const row of values('settings')){
        if(row.key!=='attendanceRecoveryProtection')continue;
        if(!Array.isArray(row.recordKeys)||row.recordKeys.some(key=>!oldAttendance.has(key)||
            !sameLogical(oldAttendance.get(key),newAttendance.get(key))))throw fail('fixture-protected-attendance-review');
    }
}
async function digestText(text){
    if(typeof globalThis.crypto?.subtle?.digest!=='function'||typeof TextEncoder!=='function')throw fail('fixture-digest-unavailable');
    const binary=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return Array.from(new Uint8Array(binary),x=>x.toString(16).padStart(2,'0')).join('');
}
export async function adoptCapturedPrimaryFixture({db,context,isCurrent,baseline,source,projectId,operationId,timeoutMs}={}){
    if(!db||db.version!==23||!/^primary-local-baseline-fixture-[0-9]+$/.test(db.name)||
       !/^[A-Za-z0-9_-]{1,128}$/.test(projectId||'')||!/^[A-Za-z0-9_-]{1,128}$/.test(context?.ownerUid||'')||
       !valid(context?.revision)||typeof isCurrent!=='function')throw fail('invalid-fixture-source-context');
    const identity=Object.freeze({ownerUid:context.ownerUid,revision:context.revision});
    const current=()=>{
        try{return context.ownerUid===identity.ownerUid&&context.revision===identity.revision&&isCurrent(identity)===true;}catch(_){return false;}
    };
    if(!current())throw fail('fixture-context-changed');
    // Snapshot before asynchronous digest: caller cannot change the source,
    // original comparison rows or proposed records while the digest runs.
    const expected=structuredClone(baseline),captured=structuredClone(source);
    if(!expected||!sameLogical(expected.context,identity))throw fail('invalid-fixture-baseline');
    const root='projects/'+projectId+'/databases/(default)/documents/users/'+identity.ownerUid;
    const proposed=projectPrimarySource(captured,{root});
    assertSimplePlan(proposed,expected);
    const sourceDigest=await digestText(proposed.source.encoded);
    const planDigest=await digestText(JSON.stringify(proposed.records));
    if(!current())throw fail('fixture-context-changed');
    const binding={root,readTime:proposed.source.readTime,count:proposed.source.count,
        coverage:proposed.source.coverage,sourceDigest,planDigest};
    return adoptPrepared({db,context:identity,isCurrent:current,baseline:expected,records:proposed.records,operationId,timeoutMs},binding);
}
