/**
 * Coherent, read-only source admission for the inactive atomic route.
 * The handle is single-use, retains the exact projected source privately,
 * and is tied to the original authenticated user and local owner revision.
 * An unrelated caller-supplied prepared payload can never substitute for it.
 */
import {capturePrimarySourceFromServer} from './PrimarySourceServerCapture.js';
import {projectPrimarySource} from './PrimarySourceProjection.js';
import {readAndProjectVersionedPrimarySourceFromServer} from './PrimaryVersionedSourceServerRead.js';
import {createVersionedSourceProof,createMigratedVersionedProofForLab,verifyVersionedSourceProofBinding,verifyMigratedVersionedProofBindingForLab} from './PrimaryVersionedSourceProof.js';
import {isVerifiedLegacyControlEvidence} from './PrimaryGenerationControl.js';
import {dedupKeyForRecord} from './RecordKey.js';
import {Employee} from '../features/employees/Employee.js';
import {Position} from '../features/employees/Position.js';
import {Leader} from '../features/employees/Leader.js';
import {Attendance} from '../features/attendance/Attendance.js';
import {slugify} from '../utils/Helpers.js';
const handles=new WeakMap();
const versionedHandles=new WeakMap();
const migratedVersionedHandles=new WeakMap();
const fail=code=>Object.assign(Error('Primary coherent source: '+code),{code});
const valid=value=>typeof value==='string'&&value.length>0;
const segment=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
const targets=['employees','positions','leaders','attendance'];
const map=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);

function deepFreeze(value){
    if(value&&typeof value==='object'){
        for(const child of Object.values(value))deepFreeze(child);
        Object.freeze(value);
    }
    return value;
}
export async function digestPrimarySourceText(text){
    if(typeof globalThis.crypto?.subtle?.digest!=='function'||typeof TextEncoder!=='function')throw fail('primary-source-digest-unavailable');
    const result=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return Array.from(new Uint8Array(result),x=>x.toString(16).padStart(2,'0')).join('');
}
function validReadTime(value){
    return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)&&
        !value.startsWith('0000-')&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,19)===value.slice(0,19);
}
export function validCoherentSourceProof(proof,uid,{bound=true,root}={}){
    if(!map(proof)||![1,2].includes(proof.proofVersion)||!segment(uid)||!validReadTime(proof.readTime)||
        typeof proof.root!=='string'||!/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/.test(proof.root)||
        !proof.root.endsWith('/users/'+uid)||(root&&root!==proof.root)||
        !Number.isSafeInteger(proof.count)||proof.count<1||proof.count>100000||
        !map(proof.coverage)||Object.keys(proof.coverage).length!==paths.length||
        paths.some(path=>!Number.isSafeInteger(proof.coverage[path])||proof.coverage[path]<0)||
        proof.coverage['data/current']!==1||proof.coverage['data/settings']>1||proof.coverage['projectRegistryV1/default']>1||
        paths.reduce((sum,path)=>sum+proof.coverage[path],0)!==proof.count||
        !/^[a-f0-9]{64}$/.test(proof.sourceDigest||'')||!/^[a-f0-9]{64}$/.test(proof.catalogCacheDigest||'')||
        (bound&&!/^[a-f0-9]{64}$/.test(proof.bindingDigest||'')))return false;
    if(proof.proofVersion===2&&!isVerifiedLegacyControlEvidence(proof.generationControl,proof.root,proof.readTime))return false;
    return Object.keys(proof).length===(bound?8:7)+(proof.proofVersion===2?1:0);
}
function bindingText(proof,payloadDigest,identity){
    const fields=[proof.proofVersion,proof.root,proof.readTime,proof.count,paths.map(path=>proof.coverage[path]),
        proof.sourceDigest,proof.catalogCacheDigest,payloadDigest,identity.revision,identity.localCommitId];
    // V1 remains verifiable as a historical local receipt only; it never
    // proves that a distributed generation control was absent.
    if(proof.proofVersion===2)fields.push([proof.generationControl.document,proof.generationControl.readTime,proof.generationControl.exists]);
    return JSON.stringify(fields);
}
export async function bindCoherentSourceProof(proof,payloadDigest,uid,identity){
    if(!valid(identity?.revision)||!valid(identity?.localCommitId)||!validCoherentSourceProof(proof,uid,{bound:false})||!/^[a-f0-9]{64}$/.test(payloadDigest||''))
        throw fail('primary-source-proof-invalid');
    return deepFreeze({...proof,bindingDigest:await digestPrimarySourceText(bindingText(proof,payloadDigest,identity))});
}
export async function verifyCoherentSourceProofBinding(proof,payloadDigest,uid,root,identity){
    return valid(identity?.revision)&&valid(identity?.localCommitId)&&validCoherentSourceProof(proof,uid,{root})&&
        /^[a-f0-9]{64}$/.test(payloadDigest||'')&&
        proof.bindingDigest===await digestPrimarySourceText(bindingText(proof,payloadDigest,identity));
}
export async function verifyCoherentSourceProof(proof,payloadDigest,uid,root,identity){
    if(!await verifyCoherentSourceProofBinding(proof,payloadDigest,uid,root,identity))return null;
    const cache=catalogCache(uid);
    if(proof.catalogCacheDigest!==await digestPrimarySourceText(cacheText(cache)))return null;
    let revoked=false;
    const current=()=>{
        try{if(!sameLogical(cache,catalogCache(uid)))revoked=true;}catch(_){revoked=true;}
        return !revoked;
    };
    return current()?current:null;
}
// Versioned receipt verification is opt-in at its explicit marker path.
export async function verifyVersionedCoherentSourceProof(proof,payloadDigest,uid,root,identity){
    if(!await verifyVersionedSourceProofBinding(proof,payloadDigest,uid,root,identity))return null;
    const cache=catalogCache(uid);
    if(proof.catalogCacheDigest!==await digestPrimarySourceText(cacheText(cache)))return null;
    let revoked=false;
    const current=()=>{
        try{if(!sameLogical(cache,catalogCache(uid)))revoked=true;}catch(_){revoked=true;}
        return !revoked;
    };
    return current()?current:null;
}
export async function verifyMigratedCoherentSourceProofForLab(proof,payloadDigest,uid,root,identity){
    if(!await verifyMigratedVersionedProofBindingForLab(proof,payloadDigest,uid,root,identity))return null;
    const cache=catalogCache(uid);
    if(proof.catalogCacheDigest!==await digestPrimarySourceText(cacheText(cache)))return null;
    let revoked=false;
    const current=()=>{try{if(!sameLogical(cache,catalogCache(uid)))revoked=true;}catch(_){revoked=true;}return !revoked;};
    return current()?current:null;
}
function catalogCache(uid){
    const storage=globalThis.localStorage,prefix='asistencia_alias_'+uid+'_';
    const aliases={};
    for(let i=0;i<storage.length;i++){
        const key=storage.key(i);
        if(key?.startsWith(prefix))Object.defineProperty(aliases,key.slice(prefix.length),
            {value:storage.getItem(key),enumerable:true,configurable:true});
    }
    return {canonical:storage.getItem('asistencia_canonical_'+uid),aliases};
}
function cacheText(cache){
    return JSON.stringify([cache.canonical,Object.keys(cache.aliases).sort().map(key=>[key,cache.aliases[key]])]);
}
export async function captureCoherentPrimaryPlan({projectId,identity,getUser,isIdentityCurrent,isReadCurrent,fetcher}={}){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    if(!segment(projectId)||!segment(owner.ownerUid)||!valid(owner.revision)||typeof getUser!=='function'||
        typeof isIdentityCurrent!=='function'||typeof isReadCurrent!=='function')throw fail('primary-source-context-changed');
    const original=getUser();
    let revoked=false;
    function current(){
        try{
            if(!original||original.uid!==owner.ownerUid||getUser()!==original||isIdentityCurrent(owner)!==true)revoked=true;
        }catch(_){revoked=true;}
        return !revoked;
    }
    const readCurrent=()=>current()&&isReadCurrent(owner)===true;
    if(!readCurrent())throw fail('primary-source-context-changed');
    const cache=catalogCache(owner.ownerUid);
    const captured=await capturePrimarySourceFromServer({projectId,uid:owner.ownerUid,getUser,isCurrent:readCurrent,
        ...(fetcher?{fetcher}:{}),pageSize:25,includePrimaryControl:true});
    if(!readCurrent())throw fail('primary-source-context-changed');
    const root='projects/'+projectId+'/databases/(default)/documents/users/'+owner.ownerUid;
    const projected=projectPrimarySource(captured,{root});
    const proof={proofVersion:2,root,readTime:projected.source.readTime,count:projected.source.count,generationControl:captured.generationControl,
        coverage:projected.source.coverage,sourceDigest:await digestPrimarySourceText(projected.source.encoded),
        catalogCacheDigest:await digestPrimarySourceText(cacheText(cache))};
    if(!validCoherentSourceProof(proof,owner.ownerUid,{bound:false}))throw fail('primary-source-proof-invalid');
    if(!readCurrent()||!sameLogical(cache,catalogCache(owner.ownerUid)))throw fail('primary-source-context-changed');
    const {key:_app,...settings}=projected.records.settings[0];
    const prepared={employees:projected.records.employees,positions:projected.records.positions,leaders:projected.records.leaders,
        attendance:Object.fromEntries(projected.records.attendance.map(row=>[row.key,row])),settings};
    // Keep only the projected rows and evidence digest, not raw tokens or wire
    // bodies, after capture. Their binding cannot be changed by the caller.
    const plan=deepFreeze({prepared,proof,catalog:projected.catalog,tombstoneIds:projected.tombstoneIds,
        mirrorEntityShadows:projected.mirrorEntityShadows,cache});
    const handle=Object.freeze({});
    const stillCurrent=()=>{
        try{if(!sameLogical(cache,catalogCache(owner.ownerUid)))revoked=true;}catch(_){revoked=true;}
        return current();
    };
    handles.set(handle,Object.freeze({owner,plan,stillCurrent}));
    return handle;
}
export function readCoherentPrimaryPlan(handle,identity,{consume=false}={}){
    const entry=handles.get(handle);
    if(!entry||entry.owner.ownerUid!==identity?.ownerUid||entry.owner.revision!==identity?.revision||
        !entry.stillCurrent())throw fail('primary-source-context-changed');
    if(consume)handles.delete(handle);
    return entry;
}
// Separate v3 capture capability. The legacy reader cannot consume it;
// no existing local commit path can use it without explicit integration.
async function captureVersionedPlan({projectId,identity,getUser,isIdentityCurrent,isReadCurrent,fetcher,readLimits={}}={},migrated=false){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    const allowed=['timeoutMs','overallTimeoutMs','maxWireBytes','maxWireChunks','pageSize','maxPages','maxDocuments','maxReceipts','batchSize'];
    if(!segment(projectId)||!segment(owner.ownerUid)||!valid(owner.revision)||typeof getUser!=='function'||
        typeof isIdentityCurrent!=='function'||typeof isReadCurrent!=='function'||!map(readLimits)||
        Reflect.ownKeys(readLimits).some(key=>typeof key!=='string'||!allowed.includes(key)||
            !Object.getOwnPropertyDescriptor(readLimits,key)?.enumerable||!own(Object.getOwnPropertyDescriptor(readLimits,key),'value')))
        throw fail('primary-versioned-context-changed');
    const limits=Object.freeze({...readLimits});let original;
    try{original=getUser();}catch(_){throw fail('primary-versioned-context-changed');}
    let revoked=false;
    const current=()=>{
        try{if(!original||original.uid!==owner.ownerUid||getUser()!==original||isIdentityCurrent(owner)!==true)revoked=true;}
        catch(_){revoked=true;}
        return !revoked;
    };
    const readCurrent=()=>{
        try{if(!current()||isReadCurrent(owner)!==true)revoked=true;}catch(_){revoked=true;}
        return !revoked;
    };
    if(!readCurrent())throw fail('primary-versioned-context-changed');
    const cache=catalogCache(owner.ownerUid);
    const projected=await readAndProjectVersionedPrimarySourceFromServer({...limits,projectId,uid:owner.ownerUid,getUser,isCurrent:readCurrent,
        ...(fetcher?{fetcher}:{}),...(migrated?{migrationOrigin:'lab-chunked-manifest'}:{})});
    if(!readCurrent())throw fail('primary-versioned-context-changed');
    const {key:_app,...settings}=projected.records.settings[0];
    const prepared={employees:projected.records.employees,positions:projected.records.positions,leaders:projected.records.leaders,
        attendance:Object.fromEntries(projected.records.attendance.map(row=>[row.key,row])),settings};
    const content=deepFreeze({prepared,catalog:projected.catalog,tombstoneIds:projected.tombstoneIds,mirrorEntityShadows:projected.mirrorEntityShadows});
    const proof=await (migrated?createMigratedVersionedProofForLab:createVersionedSourceProof)({source:projected.source,plan:content,cacheText:cacheText(cache),uid:owner.ownerUid});
    if(!readCurrent()||!sameLogical(cache,catalogCache(owner.ownerUid)))throw fail('primary-versioned-context-changed');
    const plan=deepFreeze({...content,proof,cache,writeAuthorized:false,adoptionAuthorized:false});
    const handle=Object.freeze({});
    const stillCurrent=()=>{
        try{if(!sameLogical(cache,catalogCache(owner.ownerUid)))revoked=true;}catch(_){revoked=true;}
        return current();
    };
    (migrated?migratedVersionedHandles:versionedHandles).set(handle,Object.freeze({owner,plan,stillCurrent}));
    return handle;
}
export function captureVersionedCoherentPrimaryPlan(options){return captureVersionedPlan(options,false);}
 // Explicit inactive migration capability only; no normal app routing or
 // current local commit/startup path can consume it.
export function captureMigratedCoherentPrimaryPlanForLab(options){return captureVersionedPlan(options,true);}
export function readMigratedCoherentPrimaryPlanForLab(handle,identity,{consume=false}={}){
    const entry=migratedVersionedHandles.get(handle);
    if(!entry||entry.owner.ownerUid!==identity?.ownerUid||entry.owner.revision!==identity?.revision||!entry.stillCurrent())
        throw fail('primary-versioned-context-changed');
    if(consume)migratedVersionedHandles.delete(handle);
    return entry;
}
export function readVersionedCoherentPrimaryPlan(handle,identity,{consume=false}={}){
    const entry=versionedHandles.get(handle);
    if(!entry||entry.owner.ownerUid!==identity?.ownerUid||entry.owner.revision!==identity?.revision||
        !entry.stillCurrent())throw fail('primary-versioned-context-changed');
    if(consume)versionedHandles.delete(handle);
    return entry;
}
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
    for(const row of old.positions)if(!positionIds.has(row.value.id))throw fail('primary-position-removal-review');
    for(const row of old.leaders)if(!leaderIds.has(row.value.id))throw fail('primary-leader-removal-review');
    const check=(id,ids,code,required=false)=>{
        // Empty optional IDs are legacy "not chosen"; an explicit reference
        // is never guessed or repaired by this fixture.
        if(!required&&(id==null||id===''))return;
        if(!valid(id)||!ids.has(id))throw fail(code);
    };
    const position=(id,required=false)=>check(id,positionIds,'primary-position-reference-review',required);
    const leader=(id,required=false)=>check(id,leaderIds,'primary-leader-reference-review',required);
    const map=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
    function assignmentTerms(terms){
        if(!map(terms))throw fail('primary-assignment-reference-review');
        position(terms.positionId);leader(terms.workLeaderId);leader(terms.payerLeaderId);
    }
    function assignments(value){
        if(value==null)return;
        if(!map(value))throw fail('primary-assignment-reference-review');
        for(const [pid,terms] of Object.entries(value)){
            position(pid,true);assignmentTerms(terms);
            if(terms.history!=null){
                if(!Array.isArray(terms.history))throw fail('primary-assignment-reference-review');
                for(const entry of terms.history){
                    if(!map(entry))throw fail('primary-assignment-reference-review');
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
            if(!Array.isArray(employee.positions))throw fail('primary-position-reference-review');
            for(const pid of employee.positions)position(pid,true);
        }
        for(const field of ['positionSalaries','positionSalaryModes','customWorkingDays']){
            if(employee[field]==null)continue;
            if(!map(employee[field]))throw fail('primary-position-reference-review');
            for(const pid of Object.keys(employee[field]))position(pid,true);
        }
        assignments(employee.positionAssignments);
    }
    for(const record of proposed.records.attendance){
        position(record.selectedPosition);
        if(record.positionHours!=null){
            if(!Array.isArray(record.positionHours))throw fail('primary-position-reference-review');
            for(const part of record.positionHours)position(part?.positionId,true);
        }
        assignments(record.positionAssignments);
    }
}


// No automatic catalog/alias repair, employee deletion, worksite transfer,
// historical key removal or finance reconciliation in this narrow candidate.
export function assertCoherentPrimaryRelations(plan,baseline,scope){
    if(plan.mirrorEntityShadows.length)throw fail('primary-mirror-shadow-review');
    // Ordinary boot can skip IndexedDB when neither employees nor positions
    // exist; it also attempts the emergency session backup when employees
    // are empty even if positions were loaded. Until empty-roster boot is
    // explicitly supported, never publish such a restore as complete.
    if(!plan.prepared.employees.length)throw fail('primary-empty-roster-review');
    const old=baseline.stores,values=name=>old[name].map(row=>row.value);
    const by=(rows,key)=>new Map(rows.map(row=>[row[key],row]));
    const proposed={records:{...plan.prepared,attendance:Object.values(plan.prepared.attendance)}};
    assertSimpleRelations(proposed,old);
    const localProjects=by(values('projects'),'id'),remoteProjects=by(plan.catalog.projects,'id');
    const localConfigs=by(values('projectPayrollConfigs'),'projectId');
    for(const remote of plan.catalog.projects){
        const local=localProjects.get(remote.id);
        if(!local||local.deletedAt!=null||remote.deletedAt!=null||
            Object.keys(remote).some(key=>!sameLogical(local[key],remote[key])))throw fail('primary-catalog-review');
    }
    for(const remote of plan.catalog.payrollConfigs){
        const local=localConfigs.get(remote.projectId);
        if(!local||Object.keys(remote).some(key=>!sameLogical(local[key],remote[key])))throw fail('primary-config-review');
    }
    const aliasMap=Object.fromEntries(plan.catalog.aliases.map(alias=>[alias.legacyId,alias.canonicalId]));
    if(!sameLogical(aliasMap,plan.cache.aliases)||(plan.catalog.registry?.canonicalProjectId??null)!==plan.cache.canonical)
        throw fail('primary-catalog-alias-review');
    for(const name of targets){
        const rows=proposed.records[name],key=name==='attendance'?'key':'id',incoming=by(rows,key);
        for(const record of rows){
            const pid=record.projectId;
            if(pid==null){
                if(localProjects.size||remoteProjects.size||scope?.enabled&&scope.defaultProjectId!=null)throw fail('primary-worksite-review');
            }else if(!valid(pid)||!localProjects.has(pid)||!remoteProjects.has(pid)||localProjects.get(pid).deletedAt!=null)
                throw fail('primary-worksite-review');
        }
        for(const previous of values(name)){
            const next=incoming.get(previous[key]);
            if(!next)throw fail(name==='employees'?'primary-employee-removal-review':
                name==='attendance'?'primary-attendance-removal-review':'primary-entity-removal-review');
            if((next.projectId??null)!==(previous.projectId??null))throw fail('primary-worksite-review');
        }
    }
    // Startup sanitizePositions merges normalized names. It normally scopes
    // by worksite, but project initialization is allowed to fail before
    // sanitation runs, leaving legacy global scope. Until startup admission
    // can prove that scope, conservatively hold even cross-site homonyms.
    const positionNames=new Set();
    const leadersById=by(proposed.records.leaders,'id');
    for(const position of proposed.records.positions){
        const slug=slugify(position.name);
        if(!slug||positionNames.has(slug))throw fail('primary-position-name-review');
        positionNames.add(slug);
        const currentLeader=leadersById.get(position.leaderId);
        // The ordinary integrity repair would unlink a cross-worksite active
        // leader, possibly replacing a separate prior pending relationship.
        // Never ask it to make that decision as a side-effect of restoration.
        if(currentLeader&&position.projectId!=null&&currentLeader.projectId!=null&&
            position.projectId!==currentLeader.projectId)throw fail('primary-cross-project-leader-review');
    }
    const employeeIds=new Set(proposed.records.employees.map(record=>record.id));
    for(const record of proposed.records.attendance){
        if(own(record,'recoveryProtected'))throw fail('primary-local-protected-attendance');
        if(!employeeIds.has(record.employeeId))throw fail('primary-historical-dependency-review');
    }
    const keys=new Set();
    for(const employee of proposed.records.employees){
        const key=dedupKeyForRecord(employee,scope);
        if(!key||keys.has(key))throw fail('primary-employee-identity-conflict');
        keys.add(key);
    }
}

// The raw records must survive the actual application's hydration and JSON
// serialization. Never silently lose explicit business fields, even when
// the underlying primary transaction could store them. Deterministic model
// defaults may be added; new wall-clock freshness/hire/creation dates may not.
export function assertCoherentModelRepresentation(prepared){
    const models={employees:Employee,positions:Position,leaders:Leader,attendance:Attendance};
    for(const name of targets){
        const rows=name==='attendance'?Object.values(prepared.attendance):prepared[name];
        for(const row of rows){
            if(name!=='attendance'&&(!Number.isFinite(row.updatedAt)||row.updatedAt<=0)||
                name==='employees'&&(!valid(row.hireDate)||!valid(row.createdDate)||own(row,'key')&&row.key!==row.id)||
                name==='leaders'&&!valid(row.createdDate))throw fail('primary-source-model-review');
            const model=new models[name](row);
            const roundTrip=JSON.parse(JSON.stringify(model));
            if(name==='attendance'&&model.key!==row.key)throw fail('primary-source-model-review');
            if(Object.keys(row).some(key=>!(name==='attendance'&&key==='key')&&
                (!own(roundTrip,key)||!sameLogical(row[key],roundTrip[key]))))throw fail('primary-source-model-review');
        }
    }
}
