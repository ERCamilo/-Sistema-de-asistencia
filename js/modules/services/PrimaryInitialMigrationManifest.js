/**
 * Initial frozen legacy -> reserved generation manifest experiment.
 * Only independent intended typed fields and exact sealed readback are
 * represented. This pure lab verifier is not authentication, a control
 * transition, a writer, or publication permission.
 */
import {decodePrimarySourceDocuments,encodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
import {projectPrimarySource} from './PrimarySourceProjection.js';
const error=code=>Object.assign(Error('Primary migration manifest: '+code),{code});
const stop=reason=>Object.freeze({matches:false,reason,writeAuthorized:false,publicationAuthorized:false});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>!!o&&typeof o==='object'&&!Array.isArray(o)&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const exact=(o,keys)=>plain(o)&&Reflect.ownKeys(o).length===keys.length&&keys.every(k=>{
 const d=Object.getOwnPropertyDescriptor(o,k);return d?.enumerable===true&&own(d,'value');
});
const rootPattern=/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/;
const gen=x=>typeof x==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(x);
const op=x=>typeof x==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
const sourceKeys=['root','readTime','count','coverage','encoded'];
const manifestKeys=['protocol','accountRoot','targetRoot','generation','operation','revision','reservationVersion','sourceReadTime','sourceDigest','intendedDigest','count','coverage','intendedDocuments'];
function time(x){
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])throw error('migration-time-review');
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
function date(x){return typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!x.startsWith('0000-')&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;}
function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
async function digest(text){
 if(typeof text!=='string'||text.length>128*1024*1024||typeof globalThis.crypto?.subtle?.digest!=='function'||typeof TextEncoder!=='function')
    throw error('migration-manifest-budget');
 const bytes=new TextEncoder().encode(text);
 if(bytes.length>128*1024*1024)throw error('migration-manifest-budget');
 return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
}
function checkEvidence({accountRoot,generation,operation,revision,readTime,control,reservation,phase,expectedDigest='',expectedCount=0,expectedReservationVersion=null}){
 const t=time(readTime),targetRoot=accountRoot+'/primaryGenerationsV1/'+generation;
 if(!rootPattern.test(typeof accountRoot==='string'?accountRoot:'')||!gen(generation)||!op(operation)||revision!==1||t.slice(-4,-1)!=='000'||
    !exact(control,['document','readTime','exists','data'])||control.document!==accountRoot+'/primaryControlV1/control'||control.readTime!==readTime||control.exists!==true||
    !exact(control.data,['active','activeKind','target','operation','revision','kind','phase','hash','count','result'])||
    !exact(reservation,['document','readTime','generation','operation','revision','createTime','updateTime'])||
    reservation.document!==targetRoot||reservation.readTime!==readTime||reservation.generation!==generation||reservation.operation!==operation||
    reservation.revision!==revision||time(reservation.createTime)!==time(reservation.updateTime)||time(reservation.updateTime)>t||
    (expectedReservationVersion!==null&&time(reservation.createTime)!==expectedReservationVersion))throw error('migration-control-review');
 const d=control.data;
 if(d.active!=='legacy'||d.activeKind!=='legacy'||d.target!==generation||d.operation!==operation||d.revision!==revision||
    d.kind!=='replace'||d.phase!==phase||d.hash!==expectedDigest||d.count!==expectedCount||d.result!=='pending')throw error('migration-control-review');
}
function validateCapture(source,root,generation=null){
 if(!exact(source,generation===null?sourceKeys:[...sourceKeys,'generation'])||source.root!==root||
    (generation!==null&&source.generation!==generation)||!Number.isSafeInteger(source.count)||source.count<1||source.count>100000||
    !exact(source.coverage,paths)||paths.some(p=>!Number.isSafeInteger(source.coverage[p])||source.coverage[p]<0||source.coverage[p]>100000)||
    source.coverage['data/current']!==1||source.coverage['data/settings']!==1||source.coverage['projectRegistryV1/default']!==1||
    paths.reduce((total,p)=>total+source.coverage[p],0)!==source.count||typeof source.encoded!=='string'||source.encoded.length>128*1024*1024)
    throw error('migration-source-coverage');
 const t=time(source.readTime);if(t.slice(-4,-1)!=='000')throw error('migration-time-review');
 const docs=decodePrimarySourceDocuments(source.encoded,{root,generation}),counts=Object.fromEntries(paths.map(p=>[p,0]));
 if(docs.length!==source.count)throw error('migration-source-coverage');
 for(const d of docs){
    const relative=d.name.slice(root.length+1),p=own(counts,relative)?relative:relative.split('/')[0];
    if(!own(counts,p)||time(d.createTime)>time(d.updateTime)||time(d.updateTime)>t)throw error('migration-source-coverage');
    counts[p]++;
 }
 if(paths.some(p=>counts[p]!==source.coverage[p]))throw error('migration-source-coverage');
 return docs;
}
function compatibleLegacy(source,docs,root){
 const projected=projectPrimarySource(source,{root});
 if(projected.schemaVersion!==4||projected.mirrorEntityShadows.length||!projected.records.employees.length||
    !projected.catalog.registry||!projected.catalog.projects.length)throw error('migration-schema-review');
 for(const d of docs){
    const path=d.name.slice(root.length+1);
    if(path==='data/current'&&['employees','positions','leaders','attendance'].some(k=>own(d.fields||{},k)))throw error('migration-inline-review');
    if(path.startsWith('attendance/')){
        const day=path.split('/').at(-1),f=d.fields;
        // Both documented historical SA day shapes are copied unchanged.
        // The modern legacy writer uses a server Timestamp and a device ID.
        const minimal=exact(f,['date','records']),withMetadata=exact(f,['date','records','updatedAt','deviceId']);
        if(withMetadata&&(!exact(f.updatedAt,['timestampValue'])||time(f.updatedAt.timestampValue)>time(d.updateTime)||
            !exact(f.deviceId,['stringValue'])||typeof f.deviceId.stringValue!=='string'||!f.deviceId.stringValue||
            f.deviceId.stringValue.length>256||f.deviceId.stringValue.trim()!==f.deviceId.stringValue||
            /[\u0000-\u001f\u007f]/.test(f.deviceId.stringValue)))throw error('migration-day-review');
        if(!date(day)||!(minimal||withMetadata)||!exact(f.date,['stringValue'])||f.date.stringValue!==day||
            !exact(f.records,['mapValue'])||!plain(f.records.mapValue)||Object.keys(f.records.mapValue).some(k=>k!=='fields'))
            throw error('migration-day-review');
        for(const [key,value] of Object.entries(f.records.mapValue.fields||{})){
            const row=value?.mapValue?.fields;
            if(!plain(row)||!exact(row.employeeId,['stringValue'])||typeof row.employeeId.stringValue!=='string'||
                key!==row.employeeId.stringValue+'-'+day||!exact(row.date,['stringValue'])||row.date.stringValue!==day)
                throw error('migration-day-review');
        }
    }
 }
}
function stagedFields(docs,fromRoot,targetRoot,generation){
 return encodePrimarySourceDocuments(docs.map(doc=>({name:targetRoot+doc.name.slice(fromRoot.length),...(own(doc,'fields')?{fields:doc.fields}:{})})),
    {root:targetRoot,generation});
}
export async function createInitialPrimaryMigrationManifest({source,accountRoot,generation,operation,revision,control,reservation}={}){
 if(!source)throw error('migration-source-coverage');
 const readTime=source.readTime,targetRoot=accountRoot+'/primaryGenerationsV1/'+generation;
 checkEvidence({accountRoot,generation,operation,revision,readTime,control,reservation,phase:'staging'});
 const docs=validateCapture(source,accountRoot);compatibleLegacy(source,docs,accountRoot);
 // Only typed fields+relative target identity are intended writes; the
 // original read metadata remains separately bound by sourceDigest.
 const intendedDocuments=stagedFields(docs,accountRoot,targetRoot,generation);
 const raw=source.encoded,count=source.count,coverage={...source.coverage},reservationVersion=time(reservation.createTime);
 const [sourceDigest,intendedDigest]=await Promise.all([digest(raw),digest(intendedDocuments)]);
 return freeze({protocol:'primary-initial-migration-manifest-v1',accountRoot,targetRoot,generation,operation,revision,reservationVersion,sourceReadTime:readTime,
    sourceDigest,intendedDigest,count,coverage,intendedDocuments});
}
function validManifest(m){
 return exact(m,manifestKeys)&&m.protocol==='primary-initial-migration-manifest-v1'&&typeof m.accountRoot==='string'&&rootPattern.test(m.accountRoot)&&gen(m.generation)&&op(m.operation)&&
    m.revision===1&&typeof m.reservationVersion==='string'&&time(m.reservationVersion)===m.reservationVersion&&time(m.reservationVersion)<=time(m.sourceReadTime)&&m.targetRoot===m.accountRoot+'/primaryGenerationsV1/'+m.generation&&hash(m.sourceDigest)&&hash(m.intendedDigest)&&
    Number.isSafeInteger(m.count)&&m.count>0&&m.count<=100000&&exact(m.coverage,paths)&&paths.every(p=>Number.isSafeInteger(m.coverage[p])&&m.coverage[p]>=0)&&
    paths.reduce((n,p)=>n+m.coverage[p],0)===m.count&&typeof m.intendedDocuments==='string'&&m.intendedDocuments.length<=128*1024*1024;
}
export function validInitialMigrationManifestForLab(manifest){try{return validManifest(manifest);}catch(_){return false;}}
export async function verifySealedPrimaryMigrationManifest({manifest,targetCapture,control,reservation}={}){
 try{
    if(!validManifest(manifest))return stop('migration-manifest-review');
    // Snapshot original intended evidence before any asynchronous digest.
    const m=freeze({...manifest,coverage:{...manifest.coverage}}),observedTime=targetCapture?.readTime;
    checkEvidence({accountRoot:m.accountRoot,generation:m.generation,operation:m.operation,revision:m.revision,readTime:observedTime,
        control,reservation,phase:'sealed',expectedDigest:m.intendedDigest,expectedCount:m.count,expectedReservationVersion:m.reservationVersion});
    if(time(observedTime)<=time(m.sourceReadTime))return stop('migration-time-review');
    const docs=validateCapture(targetCapture,m.targetRoot,m.generation);
    const observed=stagedFields(docs,m.targetRoot,m.targetRoot,m.generation),coverage={...targetCapture.coverage};
    const intended=m.intendedDocuments;
    // Both digest and exact canonical fields are compared to the independent
    // intention. A digest of the received subset cannot be its own proof.
    const [intendedHash,observedHash]=await Promise.all([digest(intended),digest(observed)]);
    if(intendedHash!==m.intendedDigest||observedHash!==m.intendedDigest||intended!==observed||
        docs.length!==m.count||paths.some(p=>coverage[p]!==m.coverage[p]))return stop('migration-manifest-mismatch');
    return Object.freeze({matches:true,observedTime,digest:observedHash,count:docs.length,writeAuthorized:false,publicationAuthorized:false});
 }catch(e){return stop(e?.code||'migration-manifest-review');}
}
