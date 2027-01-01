/**
 * Inactive read-only server capture entry point. Not imported by app.
 * Caller owns the lifetime of the original authenticated session and supplies
 * a synchronous, monotonic identity/context guard. No storage or writes.
 */
import {capturePrimarySource} from './PrimarySourceCapture.js';
import {createPrimarySourceQueryReader} from './PrimarySourceQueryReader.js';
import {encodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
import {readPrimaryGenerationControlAtSnapshot} from './PrimaryGenerationControl.js';

const origin='https://firestore.googleapis.com/v1/';
const fail=code=>Object.assign(Error('Primary source server capture: '+code),{code});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const segment=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
function serverTime(value){
    if(typeof value!=='string')throw fail('invalid-server-time');
    const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(value))||
       new Date(value).toISOString().slice(0,19)!==m[1]||(m[2]||'').slice(6).replace(/0/g,''))
        throw fail('invalid-server-time');
    return m[1]+'.'+(m[2]||'').slice(0,6).padEnd(6,'0')+'Z';
}

export async function capturePrimarySourceFromServer({projectId,uid,getUser,isCurrent,
    fetcher=globalThis.fetch,timeoutMs=15000,overallTimeoutMs=120000,maxWireBytes=64*1024*1024,
    pageSize=100,maxPages=10000,maxDocuments=100000,includePrimaryControl=false}={}){
    if(!segment(projectId)||!segment(uid)||typeof getUser!=='function'||typeof isCurrent!=='function'||
       typeof includePrimaryControl!=='boolean'||typeof fetcher!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||
       !Number.isSafeInteger(overallTimeoutMs)||overallTimeoutMs<1||overallTimeoutMs>300000||
       !Number.isSafeInteger(maxWireBytes)||maxWireBytes<1||maxWireBytes>128*1024*1024)
        throw fail('invalid-options');
    const database='projects/'+projectId+'/databases/(default)';
    const root=database+'/documents/users/'+uid;
    let expired=false,wireBytes=0;
    const controllers=new Set();
    let original;try{original=getUser();}catch(_){throw fail('capture-context-changed');}
    function current(){
        try{return !expired&&!!original&&original.uid===uid&&getUser()===original&&isCurrent()===true;}catch(_){return false;}
    }
    function check(signal){
        if(expired)throw fail('capture-overall-timeout');
        if(signal?.aborted)throw fail('request-timeout');
        if(!current())throw fail('capture-context-changed');
    }
    check();
    if(typeof original.getIdToken!=='function')throw fail('missing-authentication');
    // Private transport can only be reached by the fixed clock query and
    // the validated query reader; no public arbitrary document or URL API.
    async function request({path,body}){
        check();
        if(path!==root+':runQuery'&&path!==database+'/documents:batchGet')throw fail('invalid-read-path');
        const controller=new AbortController();
        controllers.add(controller);
        const signal=controller.signal;
        let timer;
        const deadline=new Promise((_,reject)=>{
            timer=setTimeout(()=>{controller.abort();reject(fail('request-timeout'));},timeoutMs);
        });
        const operation=async()=>{
            try{
                const token=await original.getIdToken();
                check(signal);
                if(typeof token!=='string'||!token||/[\r\n]/.test(token))throw fail('missing-authentication');
                const result=await fetcher(origin+path,{method:'POST',cache:'no-store',redirect:'error',
                    credentials:'omit',referrerPolicy:'no-referrer',signal,
                    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
                    body:JSON.stringify(body)});
                check(signal);
                if(result?.status!==200||result.ok!==true||result.redirected!==false)throw fail('unverified-server-response');
                const parsed=await result.json();
                check(signal);
                if(!Array.isArray(parsed)||!parsed.length)throw fail('unverified-server-response');
                // Limit retained source evidence across every page; the
                // caller also selects a conservatively bounded page size.
                wireBytes+=new Blob([JSON.stringify(parsed)]).size;
                if(wireBytes>maxWireBytes)throw fail('source-wire-budget');
                return {status:200,server:true,body:parsed};
            }catch(error){
                // Transport errors can contain private request details; never
                // propagate provider messages or credentials.
                check(signal);
                if(error?.code==='source-wire-budget')throw fail('source-wire-budget');
                throw fail('server-read-failed');
            }
        };
        try{return await Promise.race([operation(),deadline]);}
        finally{clearTimeout(timer);controllers.delete(controller);controller.abort();}
    }
    async function performCapture(){
        const {body:rows}=await request({path:root+':runQuery',body:{structuredQuery:{
            from:[{collectionId:'employees'}],orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:1}}});
        const readTime=serverTime(rows[0]?.readTime);
        let documents=0;
        for(let n=0;n<rows.length;n++){
            const row=rows[n];
            if(!row||typeof row!=='object'||Array.isArray(row)||
                Object.keys(row).some(k=>!['document','readTime','done','skippedResults'].includes(k))||
                serverTime(row.readTime)!==readTime||(own(row,'skippedResults')&&row.skippedResults!==0)||
                (own(row,'done')&&(row.done!==true||n!==rows.length-1)))throw fail('invalid-clock-response');
            if(own(row,'document')){
                const doc=row.document,prefix=root+'/employees/';
                if(++documents>1||!doc||typeof doc.name!=='string'||!doc.name.startsWith(prefix)||
                    !doc.name.slice(prefix.length)||doc.name.slice(prefix.length).includes('/'))throw fail('invalid-clock-document');
                encodePrimarySourceDocuments([doc],{root});
            }
        }
        check();
        const generationControl=includePrimaryControl?await readPrimaryGenerationControlAtSnapshot({root,readTime,request,isCurrent:current}):null;
        // Once a generation control exists, the legacy collections cannot
        // be certified as the active generation. The versioned source path
        // is deliberately not implemented or activated by this step.
        if(generationControl?.exists)throw fail('primary-generation-source-review');
        check();
        const reader=createPrimarySourceQueryReader({root,readTime,request,isCurrent:current});
        const captured=await capturePrimarySource({root,readTime,...reader,isCurrent:current,pageSize,maxPages,maxDocuments});
        return generationControl?Object.freeze({...captured,generationControl}):captured;
    }
    let overallTimer;
    const totalDeadline=new Promise((_,reject)=>{
        overallTimer=setTimeout(()=>{
            expired=true;
            for(const controller of controllers)controller.abort();
            reject(fail('capture-overall-timeout'));
        },overallTimeoutMs);
    });
    try{return await Promise.race([performCapture(),totalDeadline]);}
    finally{
        clearTimeout(overallTimer);expired=true;
        for(const controller of controllers)controller.abort();
    }
}
