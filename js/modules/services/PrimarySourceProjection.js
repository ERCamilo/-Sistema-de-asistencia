/**
 * Inactive S.2 projection. Converts only the known, representable primary
 * source surface into a proposed local state. Raw wire evidence is retained
 * intact. This is neither a source authorization nor an adoption permit.
 */
import {verifyVersionedAttendanceSource} from './PrimaryVersionedAttendanceEvidence.js';
import {decodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
import {unpackEmployeeFingerprints} from './EmployeeFingerprintCodec.js';
import {normalizeEmployeePhotoField} from '../features/employees/Employee.js';
const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
const entityPaths=['employees','positions','leaders'];
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const id=x=>typeof x==='string'&&!!x&&x.trim()===x;
const projectId=x=>id(x)&&!x.startsWith('legacy-unresolved:');
const fail=code=>Object.assign(Error('Primary source projection: '+code),{code});
const metadata=new Set(['updatedAt','lastDevice','lastChangedBy','deviceId']);
function timeKey(value,maxDigits=9){
    if(typeof value!=='string')throw fail('invalid-time');
    const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!m||m[1].startsWith('0000-')||(m[2]||'').length>maxDigits||
       !Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,19)!==m[1])throw fail('invalid-time');
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
function date(value){
    return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!value.startsWith('0000-')&&
        Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
}
// Raw codec has already verified the tagged wire types. No silent JS
// precision loss, implicit server timestamp conversion or exotic SDK types.
function logical(value){
    const [tag]=Object.keys(value),v=value[tag];
    switch(tag){
        case 'nullValue':case 'booleanValue':case 'stringValue':return v;
        case 'integerValue':{
            const n=Number(v);
            if(!Number.isSafeInteger(n)||BigInt(n)!==BigInt(v))throw fail('unsupported-integer');
            return n;
        }
        case 'doubleValue':
            if(typeof v!=='number'||!Number.isFinite(v)||Object.is(v,-0))throw fail('unsupported-double');
            return v;
        case 'mapValue':return fields(v.fields||{});
        case 'arrayValue':return (v.values||[]).map(logical);
        default:throw fail('unsupported-logical-value');
    }
}
function fields(values,skip=new Set()){
    return Object.fromEntries(Object.entries(values||{}).filter(([k])=>!skip.has(k)).map(([k,v])=>{
        if(['__proto__','constructor','prototype'].includes(k))throw fail('unsupported-field-name');
        return [k,logical(v)];
    }));
}
function requireMap(value){if(!plain(value))throw fail('invalid-map');return value;}
function requireArray(value){if(!Array.isArray(value))throw fail('invalid-array');return value;}
const rawMap=(value)=>{if(!value||!own(value,'mapValue'))throw fail('invalid-wire-map');return value.mapValue.fields||{};};
function uniqueEntity(rows,kind){
    const seen=new Set(),active=[],tombstones=[];
    for(const row of rows){
        if(!plain(row)||!id(row.id)||seen.has(row.id))throw fail('contradictory-entity-id');
        seen.add(row.id);
        if(kind==='employees'){
            if(own(row,'deletedAt')&&row.deletedAt!==null&&!Number.isFinite(row.deletedAt))throw fail('invalid-tombstone');
            if(Number.isFinite(row.deletedAt)){tombstones.push(row.id);continue;}
            const unpacked=unpackEmployeeFingerprints(row);
            const normalized=normalizeEmployeePhotoField(unpacked);
            // A noncanonical photo must not be silently cleared by restoration.
            if(own(unpacked,'photo')&&unpacked.photo!==null&&(!normalized.photo||
                Object.keys(unpacked.photo).length!==3||Object.entries(normalized.photo).some(([k,v])=>unpacked.photo[k]!==v)))
                throw fail('contradictory-photo');
            active.push(normalized);
        }else active.push(row);
    }
    return {rows:active,tombstones};
}
function wireEntity(document){
    const row=fields(document.fields);
    const pathId=document.name.split('/').at(-1);
    if(row.id!==pathId)throw fail('contradictory-entity-id');
    return row;
}
function attendanceRows(entries,{versioned=false}={}){
    const rows=[],seen=new Set();
    for(const [day,key,value] of entries){
        if(!plain(value)||!id(value.employeeId)||!date(day)||(value.date!=null&&value.date!==day))
            throw fail('contradictory-attendance-date');
        const canonical=value.employeeId+'-'+day,legacy=value.employeeId+'_'+day;
        if((key!==canonical&&(versioned||key!==legacy))||seen.has(canonical)||
           (versioned&&value.date!==day)||(own(value,'key')&&value.key!==canonical&&(versioned||value.key!==legacy)))
            throw fail('contradictory-attendance-key');
        seen.add(canonical);
        rows.push({...value,key:canonical,date:day});
    }
    return rows;
}
// Catalog projection is deliberately separate from primary rows. Top-level
// timestamp metadata stays in canonical raw source, not coerced to JS dates.
function catalogFields(document){
    const values=document.fields||{};
    const skip=new Set(['createdAt','updatedAt'].filter(k=>own(values,k)&&own(values[k],'timestampValue')));
    return fields(values,skip);
}
function projectCatalog(groups){
    const payrollConfigs=[];
    const projects=groups.projectsV1.map(d=>{
        const value=catalogFields(d);
        if(!projectId(value.id)||value.id!==d.name.split('/').at(-1)||typeof value.name!=='string'||!value.name.trim())throw fail('contradictory-project-id');
        if(own(value,'payrollConfig')){
            const config=requireMap(value.payrollConfig);
            if(!Number.isFinite(config.updatedAt)||(own(config,'projectId')&&config.projectId!==value.id)||
               (own(config,'seeded')&&typeof config.seeded!=='boolean'))throw fail('contradictory-project-config');
            payrollConfigs.push({...config,projectId:value.id});
            delete value.payrollConfig;
        }
        return value;
    });
    const projectIds=new Set(projects.map(p=>p.id));
    const aliases=groups.projectAliasesV1.map(d=>{
        const value=catalogFields(d);
        if(!projectId(value.legacyId)||value.legacyId!==d.name.split('/').at(-1)||!projectId(value.canonicalId)||
            value.legacyId===value.canonicalId||!projectIds.has(value.canonicalId))throw fail('contradictory-project-alias');
        return value;
    });
    const registry=groups['projectRegistryV1/default'][0]?catalogFields(groups['projectRegistryV1/default'][0]):null;
    if(registry&&(!projectId(registry.canonicalProjectId)||!projectIds.has(registry.canonicalProjectId)))throw fail('contradictory-project-registry');
    return {projects,payrollConfigs,aliases,registry};
}
function projectSourceRows(source,{root,generation=null,receipts=null}={}){
    const versioned=generation!==null;
    if(!source||typeof root!=='string'||source.root!==root||typeof source.encoded!=='string')throw fail('different-source');
    const readTime=timeKey(source.readTime,6);
    const docs=decodePrimarySourceDocuments(source.encoded,{root,generation});
    const groups=Object.fromEntries(paths.map(path=>[path,[]]));
    for(const doc of docs){
        const p=doc.name.slice(root.length+1),name=own(groups,p)?p:p.split('/')[0];
        const created=timeKey(doc.createTime),updated=timeKey(doc.updateTime);
        if(created>updated||updated>readTime)throw fail('contradictory-source-time');
        groups[name].push(doc);
    }
    if(source.count!==docs.length||!plain(source.coverage)||Object.keys(source.coverage).length!==paths.length||
       paths.some(p=>source.coverage[p]!==groups[p].length))throw fail('incomplete-source-coverage');
    const mirror=groups['data/current'][0]?.fields;
    if(!mirror)throw fail('missing-mirror');
    const mirrorSettings=own(mirror,'settings')?fields(rawMap(mirror.settings)):null;
    const version=mirrorSettings?.schemaVersion??(own(mirror,'schemaVersion')?logical(mirror.schemaVersion):0);
    if(!Number.isInteger(version)||version<0||version>4||(versioned&&version!==4))throw fail('unsupported-schema');
    if(versioned&&own(mirror,'schemaVersion')&&logical(mirror.schemaVersion)!==4)throw fail('mixed-settings-schema');
    const standalone=groups['data/settings'][0]?.fields;
    let settings;
    if(version===4){
        if(!standalone||!own(standalone,'settings'))throw fail('missing-settings');
        settings=fields(rawMap(standalone.settings));
        if(settings.schemaVersion!==4)throw fail('mixed-settings-schema');
    }else{
        if(standalone)throw fail('mixed-settings-schema');
        settings=requireMap(mirrorSettings);
    }
    if(own(settings,'key')&&settings.key!=='app')throw fail('contradictory-settings-key');
    const records={},shadows=[];
    let tombstoneIds=[];
    for(const kind of entityPaths){
        const granular=version>=(kind==='employees'?2:3);
        if(!granular&&groups[kind].length)throw fail('mixed-entity-schema');
        if(granular&&own(mirror,kind)){
            if(versioned&&requireArray(logical(mirror[kind])).length)throw fail('versioned-inline-entity-review');
            shadows.push(kind);
        } // legacy mirror can retain stale arrays after merge.
        const rows=granular?groups[kind].map(wireEntity):requireArray(own(mirror,kind)?logical(mirror[kind]):null);
        const mapped=uniqueEntity(rows,kind);
        records[kind]=mapped.rows;
        if(kind==='employees')tombstoneIds=mapped.tombstones;
    }
    const daily=[];
    for(const doc of groups.attendance){
        const day=doc.name.split('/').at(-1),f=doc.fields||{};
        if(!date(day)||(own(f,'date')&&logical(f.date)!==day)||
           Object.keys(f).some(k=>!['date','records'].includes(k)&&!metadata.has(k)&&!(versioned&&k==='_primaryIntent'))||!own(f,'records'))
            throw fail('invalid-attendance-document');
        for(const [key,value] of Object.entries(fields(rawMap(f.records))))daily.push([day,key,value]);
    }
    const inline=own(mirror,'attendance')?requireMap(logical(mirror.attendance)):{};
    // A verified empty granular document is still an attendance source.
    // Never revive nonempty legacy inline rows based on an empty record map.
    if(Object.keys(inline).length&&(versioned||groups.attendance.length))throw fail('mixed-attendance-sources');
    records.attendance=attendanceRows(daily.length?daily:Object.entries(inline).map(([key,val])=>[val?.date,key,val]),{versioned});
    records.settings=[{...settings,key:'app'}];
    const catalog=projectCatalog(groups);
    const sourceEvidence=Object.freeze({root,readTime:source.readTime,count:docs.length,
        coverage:Object.freeze(Object.fromEntries(paths.map(p=>[p,groups[p].length]))),encoded:source.encoded,
        ...(versioned?{sourceKind:'versioned',generation,accountRoot:source.accountRoot,generationControl:source.generationControl,reservation:source.reservation,receipts,writeAuthorized:false,adoptionAuthorized:false}:{})});
    // Mirror shadows/metadata and other top-level fields are not durable app
    // rows in this projection. They remain recoverable in the raw evidence.
    return {source:sourceEvidence,schemaVersion:version,records,catalog,tombstoneIds,mirrorEntityShadows:shadows,
        ...(versioned?{writeAuthorized:false,adoptionAuthorized:false}:{})};
}

// Legacy consumers keep the existing synchronous namespace and behavior.
export function projectPrimarySource(source,{root}={}){
    return projectSourceRows(source,{root});
}
function freezeProjection(value){
    if(value&&typeof value==='object'&&!Object.isFrozen(value)){Object.values(value).forEach(freezeProjection);Object.freeze(value);}
    return value;
}
// Explicit versioned entry: marked days require matching server receipt
// evidence before any logical projection. The raw proof remains attached.
export async function projectVersionedPrimarySource({source,request,isCurrent,maxReceipts,batchSize,migrationOrigin}={}){
    const verified=await verifyVersionedAttendanceSource({source,request,isCurrent,maxReceipts,batchSize,migrationOrigin});
    let current=false;try{current=isCurrent()===true;}catch(_){}
    if(!current)throw fail('versioned-evidence-context-review');
    const projected=projectSourceRows(verified.source,{root:verified.source.root,generation:verified.source.generation,receipts:verified.receipts});
    // Deliberate separate lab evidence shape: existing v3 adoption proof rejects it.
    if(verified.initialMigrationEvidence)projected.source=Object.freeze({...projected.source,initialMigrationEvidence:verified.initialMigrationEvidence});
    return freezeProjection(projected);
}
