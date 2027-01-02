/**
 * Inactive read-only evidence for projecting versioned attendance. Every
 * marked day must have its matching, server-observed immutable receipt at
 * the same instant as the captured generation. No app adoption or writes.
 */
import {decodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue,canonicalPrimaryDigest} from './PrimaryIntentCanonicalCodec.js';
import {readInitialMigratedAttendanceOriginForLab} from './PrimaryMigratedAttendanceOrigin.js';
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>!!o&&typeof o==='object'&&!Array.isArray(o)&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const exact=(o,keys)=>plain(o)&&Reflect.ownKeys(o).length===keys.length&&keys.every(k=>{
    const descriptor=Object.getOwnPropertyDescriptor(o,k);return descriptor?.enumerable===true&&own(descriptor,'value');
});
const fail=code=>{throw Object.assign(Error('Versioned attendance evidence: '+code),{code});};
const rootPattern=/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/;
const generationPattern=/^g-[A-Za-z0-9_-]{1,64}$/;
const operationPattern=/^op-[A-Za-z0-9_-]{1,64}$/;
const intentPattern=/^intent-[A-Za-z0-9_-]{1,96}$/;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const timestamp=x=>{
    const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])fail('versioned-evidence-time-review');
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!x.startsWith('0000-')&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const textField=(f)=>exact(f,['stringValue'])&&typeof f.stringValue==='string'?f.stringValue:fail('versioned-evidence-field-review');
const integerField=(f)=>exact(f,['integerValue'])&&typeof f.integerValue==='string'&&/^(?:0|[1-9][0-9]*)$/.test(f.integerValue)&&Number.isSafeInteger(Number(f.integerValue))?Number(f.integerValue):fail('versioned-evidence-field-review');
const timeField=f=>exact(f,['timestampValue'])?timestamp(f.timestampValue):fail('versioned-evidence-time-review');
const mapField=f=>exact(f,['mapValue'])&&exact(f.mapValue,['fields'])&&plain(f.mapValue.fields)?f.mapValue.fields:fail('versioned-evidence-field-review');

function freezeSource(source){
    // Encoded raw input is already an immutable primitive. Snapshot the
    // small proof fields before awaiting any receipt read; never consult a
    // live or mutable replacement of the supplied envelope.
    if(!exact(source,['accountRoot','root','generation','sourceKind','readTime','count','coverage','encoded','generationControl','reservation','writeAuthorized','adoptionAuthorized']))
        fail('versioned-source-binding-review');
    const c=source.generationControl,r=source.reservation,g=source.generation,account=source.accountRoot,root=source.root,time=source.readTime;
    if(!exact(c,['document','readTime','exists','data'])||!exact(r,['document','readTime','generation','revision','operation','createTime','updateTime']))
        fail('versioned-source-binding-review');
    const d=c.data;
    if(typeof account!=='string'||!rootPattern.test(account)||typeof g!=='string'||!generationPattern.test(g)||
        root!==account+'/primaryGenerationsV1/'+g||source.sourceKind!=='versioned'||source.writeAuthorized!==false||source.adoptionAuthorized!==false||
        typeof source.encoded!=='string'||source.encoded.length>128*1024*1024||!Number.isSafeInteger(source.count)||source.count<0||source.count>100000||!plain(source.coverage)||
        c.document!==account+'/primaryControlV1/control'||c.readTime!==time||c.exists!==true||
        !exact(d,['active','activeKind','target','operation','revision','kind','phase','hash','count','result'])||
        d.active!==g||d.activeKind!=='replace'||d.kind!=='replace'||d.phase!=='idle'||d.result!=='committed'||d.target!==''||
        typeof d.operation!=='string'||!operationPattern.test(d.operation)||!Number.isSafeInteger(d.revision)||d.revision<1||
        !hash(d.hash)||!Number.isSafeInteger(d.count)||d.count<0||
        r.document!==root||r.readTime!==time||r.generation!==g||r.revision!==d.revision||r.operation!==d.operation)
        fail('versioned-source-binding-review');
    const key=timestamp(time);
    if(key.slice(-4,-1)!=='000'||timestamp(r.createTime)>timestamp(r.updateTime)||timestamp(r.updateTime)>key)
        fail('versioned-source-binding-review');
    const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
    if(!exact(source.coverage,paths)||Object.values(source.coverage).some(n=>!Number.isSafeInteger(n)||n<0||n>100000))fail('versioned-source-coverage-review');
    return Object.freeze({accountRoot:account,root,generation:g,sourceKind:'versioned',readTime:time,count:source.count,
        coverage:Object.freeze({...source.coverage}),encoded:source.encoded,
        generationControl:Object.freeze({...c,data:Object.freeze({...d})}),reservation:Object.freeze({...r}),
        writeAuthorized:false,adoptionAuthorized:false});
}
function collectMarkers(source,initialMigrationEvidence=null,rawDays=null){
    const provenMigrationDays=new Set(initialMigrationEvidence?.days.map(d=>d.name)||[]);
    const docs=decodePrimarySourceDocuments(source.encoded,{root:source.root,generation:source.generation});
    const markers=new Map(),time=timestamp(source.readTime),counts=Object.fromEntries(Object.keys(source.coverage).map(p=>[p,0]));
    if(docs.length!==source.count)fail('versioned-source-coverage-review');
    for(const doc of docs){
        const relative=doc.name.slice(source.root.length+1),path=own(counts,relative)?relative:relative.split('/')[0];
        if(!own(counts,path)||timestamp(doc.createTime)>timestamp(doc.updateTime)||timestamp(doc.updateTime)>time)fail('versioned-source-coverage-review');
        counts[path]++;
        if(path!=='attendance')continue;
        const day=relative.split('/').at(-1),f=doc.fields;
        if(!date(day)||!plain(f)||textField(f.date)!==day||!exact(f.records,['mapValue'])||!plain(f.records.mapValue)||
            Object.keys(f.records.mapValue).some(k=>k!=='fields'))fail('versioned-day-review');
        // Exact minimal staged day, or exact trusted write representation.
        if(exact(f,['date','records']))continue;
        if(exact(f,['date','records','deviceId','updatedAt'])&&provenMigrationDays.has(doc.name))continue;
        if(!exact(f,['date','records','deviceId','updatedAt','_primaryIntent'])||!textField(f.deviceId).trim())fail('versioned-day-review');
        const stamp=mapField(f._primaryIntent),updatedAt=timeField(f.updatedAt);
        if(!exact(stamp,['intentId','generation','revision','operation','payloadDigest'])||updatedAt>timestamp(doc.updateTime))fail('versioned-day-review');
        const intentId=textField(stamp.intentId),generation=textField(stamp.generation),revision=integerField(stamp.revision),
            operation=textField(stamp.operation),payloadDigest=textField(stamp.payloadDigest);
        if(!intentPattern.test(intentId)||markers.has(intentId)||generation!==source.generation||revision!==source.reservation.revision||
            operation!==source.reservation.operation||!hash(payloadDigest))fail('versioned-day-review');
        if(rawDays)rawDays.set(intentId,mapField(f.records));
        const name=source.accountRoot+'/primaryIntentReceiptsV1/'+intentId;
        markers.set(intentId,Object.freeze({name,intentId,generation,revision,operation,payloadDigest,date:day,updatedAt,dayUpdateTime:timestamp(doc.updateTime)}));
    }
    if(Object.keys(counts).some(p=>counts[p]!==source.coverage[p]))fail('versioned-source-coverage-review');
    return markers;
}
function verifyReceipt(row,marker,readTime){
    const time=timestamp(readTime);
    if(!exact(row,['found','readTime'])||timestamp(row.readTime)!==time)fail('versioned-receipt-review');
    const d=row.found;
    if(!exact(d,['name','fields','createTime','updateTime'])||d.name!==marker.name||timestamp(d.createTime)>timestamp(d.updateTime)||
        timestamp(d.updateTime)>time)fail('versioned-receipt-review');
    const f=d.fields;
    if(!exact(f,['intentId','kind','date','generation','revision','operation','payloadDigest','committedAt'])||
        textField(f.intentId)!==marker.intentId||textField(f.kind)!=='daily'||textField(f.date)!==marker.date||
        textField(f.generation)!==marker.generation||integerField(f.revision)!==marker.revision||textField(f.operation)!==marker.operation||
        textField(f.payloadDigest)!==marker.payloadDigest||timeField(f.committedAt)!==marker.updatedAt||
        timestamp(d.createTime)!==timestamp(d.updateTime)||timestamp(d.updateTime)!==marker.dayUpdateTime||marker.updatedAt>timestamp(d.updateTime))fail('versioned-receipt-review');
    // The actual paired day and receipt document revisions must match the
    // same atomic commit; REQUEST_TIME alone is not proof of that.
    // Exact evidence with original metadata retained.
    return Object.freeze({...marker,committedAt:f.committedAt.timestampValue,createTime:d.createTime,updateTime:d.updateTime,readTime});
}
export async function verifyVersionedAttendanceSource({source,request,isCurrent,maxReceipts=10000,batchSize=50,migrationOrigin}={}){
    if(typeof request!=='function'||typeof isCurrent!=='function'||!Number.isSafeInteger(maxReceipts)||maxReceipts<0||maxReceipts>10000||
        !Number.isSafeInteger(batchSize)||batchSize<1||batchSize>100)fail('versioned-receipt-budget-review');
    const check=()=>{
        let valid=false;try{valid=isCurrent()===true;}catch(_){}
        if(!valid)fail('versioned-evidence-context-review');
    };
    check();
    const frozen=freezeSource(source);
    if(migrationOrigin!==undefined&&!['lab-single-manifest','lab-chunked-manifest'].includes(migrationOrigin))fail('versioned-evidence-context-review');
    const initialMigrationEvidence=migrationOrigin!==undefined?await readInitialMigratedAttendanceOriginForLab({source:frozen,request,isCurrent,format:migrationOrigin}):null;
    check();
    const markers=collectMarkers(frozen,initialMigrationEvidence);
    if(markers.size>maxReceipts)fail('versioned-receipt-budget-review');
    const entries=[...markers.values()],out=[];
    const database=frozen.accountRoot.split('/documents/users/')[0];
    for(let n=0;n<entries.length;n+=batchSize){
        check();
        const batch=entries.slice(n,n+batchSize),byName=new Map(batch.map(m=>[m.name,m]));
        const response=await request(Object.freeze({path:database+'/documents:batchGet',body:Object.freeze({
            documents:Object.freeze(batch.map(m=>m.name)),readTime:frozen.readTime})}));
        check();
        if(response?.status!==200||response.server!==true||!Array.isArray(response.body)||response.body.length!==batch.length)fail('versioned-receipt-review');
        for(const row of response.body){
            const marker=byName.get(row?.found?.name);
            if(!marker)fail('versioned-receipt-review');
            out.push(verifyReceipt(row,marker,frozen.readTime));byName.delete(marker.name);
        }
        if(byName.size)fail('versioned-receipt-review');
    }
    check();
    // Deterministic proof independent of response ordering.
    out.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    return Object.freeze({source:frozen,receipts:Object.freeze(out),...(initialMigrationEvidence?{initialMigrationEvidence}:{}),writeAuthorized:false,adoptionAuthorized:false});
}

// Separate fixture contract: V2 is not interchangeable with the V1 proof.
// The callback is a trusted-in-lab pinned reader; this function does not
// authenticate it, authorize an adoption or retire any original intent.
export async function verifyVersionedAttendanceSourceV2ForLab({source,request,isCurrent,maxReceipts=10000,batchSize=50,migrationOrigin}={}){
    const hold=()=>fail('versioned-v2-receipt-review');
    if(typeof request!=='function'||typeof isCurrent!=='function'||!Number.isSafeInteger(maxReceipts)||maxReceipts<0||maxReceipts>10000||
        !Number.isSafeInteger(batchSize)||batchSize<1||batchSize>100)hold();
    const check=()=>{let current=false;try{current=isCurrent()===true;}catch(_){}if(!current)fail('versioned-evidence-context-review');};
    check();
    const frozen=freezeSource(source),rawDays=new Map(),entries=[];
    if(migrationOrigin!==undefined&&!['lab-single-manifest','lab-chunked-manifest'].includes(migrationOrigin))hold();
    const initialMigrationEvidence=migrationOrigin!==undefined?await readInitialMigratedAttendanceOriginForLab({source:frozen,request,isCurrent,format:migrationOrigin}):null;
    check();
    const markers=collectMarkers(frozen,initialMigrationEvidence,rawDays);
    if(markers.size>maxReceipts)hold();
    const database=frozen.accountRoot.split('/documents/users/')[0],readTime=frozen.readTime,read=timestamp(readTime),
        uid=frozen.accountRoot.split('/').at(-1),controlName=frozen.generationControl.document,reservationName=frozen.reservation.document;
    // Read exact named records, with a bounded request and complete response.
    async function readDocs(names){
        const out=new Map();
        for(let n=0;n<names.length;n+=batchSize){
            check();const batch=names.slice(n,n+batchSize),pending=new Set(batch);
            const raw=await request(Object.freeze({path:database+'/documents:batchGet',body:Object.freeze({documents:Object.freeze(batch),readTime})}));
            check();
            // Detach each bounded response before a later await; caller-owned
            // objects must never change the meaning of earlier observations.
            let response;try{response=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(raw,{maxBytes:2*1024*1024}));}catch(_){hold();}
            if(!exact(response,['status','server','body'])||response.status!==200||response.server!==true||!Array.isArray(response.body)||response.body.length!==batch.length)hold();
            for(const row of response.body){
                if(!exact(row,['found','readTime'])||timestamp(row.readTime)!==read)hold();
                const f=row.found;
                if(!exact(f,['name','fields','createTime','updateTime'])||!pending.delete(f.name)||timestamp(f.createTime)>timestamp(f.updateTime)||timestamp(f.updateTime)>read||!plain(f.fields))hold();
                out.set(f.name,f);
            }
            if(pending.size)hold();
        }
        return out;
    }
    const fieldsMatch=(f,expected,extras=[])=>exact(f,[...Object.keys(expected),...extras])&&Object.entries(expected).every(([k,v])=>(typeof v==='number'?integerField(f[k]):textField(f[k]))===v);
    const control=frozen.generationControl.data,reservation=frozen.reservation;
    if(markers.size){
        const observed=await readDocs([controlName,reservationName]),c=observed.get(controlName),r=observed.get(reservationName);
        if(!fieldsMatch(c.fields,control)||!fieldsMatch(r.fields,{generation:reservation.generation,revision:reservation.revision,operation:reservation.operation})||
            timestamp(r.createTime)!==timestamp(reservation.createTime)||timestamp(r.updateTime)!==timestamp(reservation.updateTime)||timestamp(r.createTime)!==timestamp(r.updateTime))hold();
        // Keep only compact evidence for each group, not copies of employee rows.
        const values=[...markers.values()];
        const groupSize=Math.max(1,Math.floor(batchSize/3));
        for(let offset=0;offset<values.length;offset+=groupSize){
            const group=values.slice(offset,offset+groupSize);
            const namesFor=id=>['primaryIntentReceiptsV2','primaryIntentOriginsFixtureV1','statusDispositionTargetsFixtureV1'].map(k=>frozen.accountRoot+'/'+k+'/'+id);
            const observedRows=await readDocs(group.flatMap(m=>namesFor(m.intentId)));
            for(const marker of group){
                check();
                const [receipt,origin,targets]=namesFor(marker.intentId).map(n=>observedRows.get(n));
                for(const item of [receipt,origin,targets]){
                    if(timestamp(item.createTime)!==marker.dayUpdateTime||timestamp(item.updateTime)!==marker.dayUpdateTime)hold();
                }
                const f=receipt.fields,o=origin.fields,k=targets.fields,
                    projectId=textField(f.projectId),count=integerField(f.targetedCount),effectDigest=textField(f.effectDigest),
                    common={intentId:marker.intentId,payloadDigest:marker.payloadDigest,projectId,date:marker.date},
                    generationFields={generation:marker.generation,revision:marker.revision,operation:marker.operation};
                if(!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)||count<1||count>100||!hash(effectDigest)||
                    !fieldsMatch(f,{...common,...generationFields,protocol:'primary-attendance-receipt-v2',effectVersion:1,kind:'daily',targetedCount:count,effectDigest},['outcome','committedAt'])||
                    !fieldsMatch(o,{...common,...generationFields,protocol:'fixture-intent-origin-v1',ownerUid:uid,targetedCount:count,controlHash:control.hash,controlCount:control.count},['reservationVersion','originalReadTime'])||
                    !fieldsMatch(k,{...common,ownerUid:uid,protocol:'fixture-intent-targets-v1'},['keys']))hold();
                const original=timeField(o.originalReadTime),committed=timeField(f.committedAt);
                if(timeField(o.reservationVersion)!==timestamp(reservation.createTime)||original<timestamp(reservation.createTime)||
                    timestamp(c.updateTime)>original||committed<=original||committed!==marker.updatedAt||committed>marker.dayUpdateTime)hold();
                const outcome=mapField(f.outcome);
                if(!exact(outcome,['received','changed','keptRemote','added','untouched']))hold();
                const summary=Object.fromEntries(Object.entries(outcome).map(([key,value])=>[key,integerField(value)]));
                if(Object.values(summary).some(x=>x>100000)||summary.received!==count||summary.changed+summary.keptRemote!==count||summary.added>summary.changed)hold();
                if(!exact(k.keys,['arrayValue'])||!exact(k.keys.arrayValue,['values'])||!Array.isArray(k.keys.arrayValue.values)||k.keys.arrayValue.values.length!==count)hold();
                const keys=k.keys.arrayValue.values.map(textField),records=rawDays.get(marker.intentId),targeted=[];
                if(new Set(keys).size!==count||keys.some((key,index)=>index>0&&keys[index-1]>=key))hold();
                for(const key of keys){
                    if(!own(records,key))hold();
                    const raw=records[key],value=mapField(raw),employeeId=textField(value.employeeId);
                    // Ambiguous legacy fallback project membership is deliberately
                    // not inferred by this proof. Explicit scope is required.
                    if(!employeeId||key!==employeeId+'-'+marker.date||textField(value.date)!==marker.date||textField(value.projectId)!==projectId)hold();
                    targeted.push([key,raw]);
                }
                const digest=await canonicalPrimaryDigest(encodePrimaryCanonicalValue({protocol:'fixture-original-attendance-effect-v1',root:frozen.accountRoot,ownerUid:uid,intentId:marker.intentId,inputDigest:marker.payloadDigest,date:marker.date,projectId,records:targeted}));
                check();if(digest!==effectDigest)hold();
                entries.push(Object.freeze({name:receipt.name,intentId:marker.intentId,date:marker.date,projectId,payloadDigest:marker.payloadDigest,effectDigest,
                    targetedCount:count,generation:marker.generation,revision:marker.revision,operation:marker.operation,committedAt:committed,dayUpdateTime:marker.dayUpdateTime,readTime}));
            }
        }
    }
    check();entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    // Deliberately incompatible with the V1 adoption/existing proof envelope.
    return Object.freeze({protocol:'versioned-attendance-evidence-v2-fixture',source:frozen,receipts:Object.freeze(entries),
        ...(initialMigrationEvidence?{initialMigrationEvidence}:{}),writeAuthorized:false,adoptionAuthorized:false,retirementAuthorized:false});
}
