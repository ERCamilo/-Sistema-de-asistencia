/**
 * Inactive versioned server read proposal. A caller supplies the original
 * authenticated user and a synchronous monotonic context guard. Requests
 * are private, fixed-path, read-only, time-pinned after one verified clock
 * observation, and bounded before parsing. No normal app caller, adoption,
 * writes, queue retirement or production deployment are installed here.
 */
import {readFreshPrimaryGenerationControl} from './PrimaryGenerationControl.js';
import {captureVersionedPrimarySourceAtSnapshot} from './PrimaryVersionedSourceCapture.js';
import {projectVersionedPrimarySource} from './PrimarySourceProjection.js';
const origin='https://firestore.googleapis.com/v1/';
const segment=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const generationId=x=>typeof x==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(x);
const operationId=x=>typeof x==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(x);
const intentId=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(o,k));
const collections=new Set(['employees','positions','leaders','attendance','projectsV1','projectAliasesV1']);
const singles=['data/current','data/settings','projectRegistryV1/default'];
const fail=code=>Object.assign(Error('Versioned primary server read: '+code),{code});
const knownErrors=new Set(['versioned-source-overall-timeout','versioned-source-request-timeout','versioned-source-context-changed',
    'versioned-source-wire-budget','versioned-source-invalid-response','versioned-source-invalid-path','versioned-source-authentication']);
const limit=(value,max,min=1)=>Number.isSafeInteger(value)&&value>=min&&value<=max;

export async function readAndProjectVersionedPrimarySourceFromServer({projectId,uid,getUser,isCurrent,fetcher=globalThis.fetch,
    timeoutMs=15000,overallTimeoutMs=120000,maxWireBytes=64*1024*1024,maxWireChunks=100000,pageSize=100,maxPages=10000,maxDocuments=100000,
    maxReceipts=10000,batchSize=50,migrationOrigin}={}){
    if(!segment(projectId)||!segment(uid)||typeof getUser!=='function'||typeof isCurrent!=='function'||typeof fetcher!=='function'||
       !limit(timeoutMs,60000)||!limit(overallTimeoutMs,300000)||!limit(maxWireBytes,128*1024*1024)||!limit(maxWireChunks,100000)||
       !limit(pageSize,300)||!limit(maxPages,10000)||!limit(maxDocuments,100000)||!limit(maxReceipts,10000,0)||!limit(batchSize,100)||
       typeof TextDecoder!=='function'||typeof AbortController!=='function'||(migrationOrigin!==undefined&&migrationOrigin!=='lab-chunked-manifest'))throw fail('versioned-source-invalid-options');
    const database='projects/'+projectId+'/databases/(default)',accountRoot=database+'/documents/users/'+uid,
        clockDocument=accountRoot+'/primaryControlV1/control',batchPath=database+'/documents:batchGet';
    const monotonic=typeof globalThis.performance?.now==='function'?()=>globalThis.performance.now():()=>Date.now();
    const started=monotonic();
    let original;
    try{original=getUser();}catch(_){throw fail('versioned-source-context-changed');}
    let expired=false,wireBytes=0,wireChunks=0,requests=0,clockStarted=false,pin=null;
    const controllers=new Set();
    function current(){
        try{return !expired&&monotonic()-started<overallTimeoutMs&&!!original&&original.uid===uid&&getUser()===original&&isCurrent()===true;}
        catch(_){return false;}
    }
    function check(signal){
        if(expired||monotonic()-started>=overallTimeoutMs)throw fail('versioned-source-overall-timeout');
        if(signal?.aborted)throw fail('versioned-source-request-timeout');
        if(!current())throw fail('versioned-source-context-changed');
    }
    check();
    if(typeof original.getIdToken!=='function')throw fail('versioned-source-authentication');

    function validateRequest(path,body){
        if(path===batchPath){
            if(pin===null){
                if(clockStarted||!exact(body,['documents'])||!Array.isArray(body.documents)||body.documents.length!==1||body.documents[0]!==clockDocument)
                    throw fail('versioned-source-invalid-path');
                clockStarted=true;return;
            }
            if(!exact(body,['documents','readTime'])||body.readTime!==pin.readTime||!Array.isArray(body.documents)||
                body.documents.length<1||body.documents.length>100||new Set(body.documents).size!==body.documents.length)
                throw fail('versioned-source-invalid-path');
            const single=body.documents.length===1&&[clockDocument,pin.root,...singles.map(p=>pin.root+'/'+p)].includes(body.documents[0]);
            const prefix=accountRoot+'/primaryIntentReceiptsV1/';
            const receipts=body.documents.every(n=>typeof n==='string'&&n.startsWith(prefix)&&intentId(n.slice(prefix.length)));
            const migrationName=accountRoot+'/primaryMigrationManifestsV1/'+pin.operation,
                migrationReceipt=accountRoot+'/primaryMigrationReceiptsV1/'+pin.operation,
                n=body.documents[0],chunkPrefix=migrationName+'/chunks/';
            const migration=migrationOrigin==='lab-chunked-manifest'&&operationId(pin.operation)&&body.documents.length===1&&
                (n===migrationName||n===migrationReceipt||typeof n==='string'&&n.startsWith(chunkPrefix)&&/^\d{4}$/.test(n.slice(chunkPrefix.length))&&
                 Number(n.slice(chunkPrefix.length))<512);
            if(!single&&!receipts&&!migration)throw fail('versioned-source-invalid-path');
            return;
        }
        if(!pin||path!==pin.root+':runQuery'||!exact(body,['readTime','structuredQuery'])||body.readTime!==pin.readTime)throw fail('versioned-source-invalid-path');
        const q=body.structuredQuery,hasCursor=Object.prototype.hasOwnProperty.call(q??{},'startAt');
        if(!exact(q,hasCursor?['from','orderBy','limit','startAt']:['from','orderBy','limit'])||
            !Array.isArray(q.from)||q.from.length!==1||!exact(q.from[0],['collectionId'])||!collections.has(q.from[0].collectionId)||
            !Array.isArray(q.orderBy)||q.orderBy.length!==1||!exact(q.orderBy[0],['field','direction'])||
            !exact(q.orderBy[0].field,['fieldPath'])||q.orderBy[0].field.fieldPath!=='__name__'||q.orderBy[0].direction!=='ASCENDING'||
            !limit(q.limit,pageSize))throw fail('versioned-source-invalid-path');
        if(hasCursor){
            const c=q.startAt,prefix=pin.root+'/'+q.from[0].collectionId+'/';
            if(!exact(c,['values','before'])||c.before!==false||!Array.isArray(c.values)||c.values.length!==1||
                !exact(c.values[0],['referenceValue'])||typeof c.values[0].referenceValue!=='string'||!c.values[0].referenceValue.startsWith(prefix)||
                !c.values[0].referenceValue.slice(prefix.length)||c.values[0].referenceValue.slice(prefix.length).includes('/'))
                throw fail('versioned-source-invalid-path');
        }
    }
    async function parseBounded(response,signal,checkRequestTime){
        if(response?.status!==200||response.ok!==true||response.redirected!==false||typeof response.body?.getReader!=='function')
            throw fail('versioned-source-invalid-response');
        const advertised=response.headers?.get?.('Content-Length');
        if(typeof advertised==='string'&&(!/^\d+$/.test(advertised)||Number(advertised)>maxWireBytes-wireBytes))
            throw fail('versioned-source-wire-budget');
        const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true}),chunks=[];
        let complete=false;
        const cancel=()=>{try{Promise.resolve(reader.cancel()).catch(()=>{});}catch(_){}};
        signal.addEventListener('abort',cancel,{once:true});
        try{
            while(true){
                checkRequestTime();
                const result=await reader.read();
                checkRequestTime();
                if(result?.done===true){complete=true;break;}
                if(!(result?.value instanceof Uint8Array)||result.value.byteLength===0)throw fail('versioned-source-invalid-response');
                // Accumulate actual decoded HTTP bytes before decoding or
                // parsing. Never rely on Content-Length or response.json().
                if(++wireChunks>maxWireChunks||result.value.byteLength>maxWireBytes-wireBytes)throw fail('versioned-source-wire-budget');
                wireBytes+=result.value.byteLength;
                chunks.push(decoder.decode(result.value,{stream:true}));
            }
            chunks.push(decoder.decode());
            checkRequestTime();
            const parsed=JSON.parse(chunks.join(''));
            checkRequestTime();
            if(!Array.isArray(parsed)||!parsed.length)throw fail('versioned-source-invalid-response');
            return {status:200,server:true,body:parsed};
        }finally{
            signal.removeEventListener('abort',cancel);
            if(!complete)cancel();
            try{reader.releaseLock();}catch(_){}
        }
    }
    async function request({path,body}){
        check();validateRequest(path,body);
        const controller=new AbortController(),signal=controller.signal,requestStarted=monotonic();controllers.add(controller);
        const checkRequestTime=()=>{check(signal);if(monotonic()-requestStarted>=timeoutMs)throw fail('versioned-source-request-timeout');};
        let timer;
        const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(fail('versioned-source-request-timeout'));},timeoutMs);});
        const operation=async()=>{
            try{
                const token=await original.getIdToken();checkRequestTime();
                if(typeof token!=='string'||!token||/[\r\n]/.test(token))throw fail('versioned-source-authentication');
                requests++;
                const response=await fetcher(origin+path,{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
                    signal,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
                checkRequestTime();
                return await parseBounded(response,signal,checkRequestTime);
            }catch(error){
                check(signal);
                throw fail(knownErrors.has(error?.code)?error.code:'versioned-source-server-read-failed');
            }
        };
        try{return await Promise.race([operation(),deadline]);}
        finally{clearTimeout(timer);controllers.delete(controller);controller.abort();}
    }
    async function perform(){
        const first=await readFreshPrimaryGenerationControl({root:accountRoot,request,isCurrent:current});
        check();
        if(first.exists!==true||!generationId(first.data?.active)||first.data.activeKind!=='replace'||first.data.kind!=='replace'||
            first.data.phase!=='idle'||first.data.result!=='committed'||first.data.target!==''||
            (migrationOrigin!==undefined&&(!operationId(first.data.operation)||first.data.revision!==1)))throw fail('versioned-source-control-review');
        pin=Object.freeze({root:accountRoot+'/primaryGenerationsV1/'+first.data.active,readTime:first.readTime,operation:first.data.operation});
        const source=await captureVersionedPrimarySourceAtSnapshot({accountRoot,readTime:pin.readTime,request,isCurrent:current,pageSize,maxPages,maxDocuments});
        check();
        if(source.root!==pin.root||source.generationControl.readTime!==first.readTime||
            Object.keys(first.data).some(key=>source.generationControl.data[key]!==first.data[key]))
            throw fail('versioned-source-control-review');
        const projection=await projectVersionedPrimarySource({source,request,isCurrent:current,maxReceipts,batchSize,...(migrationOrigin?{migrationOrigin}:{})});
        check();
        return Object.freeze({...projection,transportEvidence:Object.freeze({projectId,ownerUid:uid,readTime:pin.readTime,requests,wireBytes,wireChunks}),
            writeAuthorized:false,adoptionAuthorized:false});
    }
    let overallTimer;
    const totalDeadline=new Promise((_,reject)=>{overallTimer=setTimeout(()=>{
        expired=true;for(const controller of controllers)controller.abort();reject(fail('versioned-source-overall-timeout'));
    },overallTimeoutMs);});
    try{return await Promise.race([perform(),totalDeadline]);}
    finally{clearTimeout(overallTimer);expired=true;for(const controller of controllers)controller.abort();}
}
