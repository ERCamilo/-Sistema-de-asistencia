/**
 * Read-only request/response adapter for raw Firestore REST runQuery and
 * batchGet. No network transport or credentials are installed by this module.
 * A caller must provide a server-only authenticated transport returning the
 * complete parsed HTTP response. Verify the actual response readTime rather
 * than treating a request echo as evidence. Never fall back to current reads.
 */
import {encodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
const collections=new Set(['employees','positions','leaders','attendance','projectsV1','projectAliasesV1']);
const singletons=new Set(['data/current','data/settings','projectRegistryV1/default']);
const fail=reason=>{throw Object.assign(Error('Primary source query reader: '+reason),{code:reason});};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function timestampKey(value,maxDigits=9){
    if(typeof value!=='string')fail('invalid-server-time');
    const parts=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!parts||parts[1].startsWith('0000-')||(parts[2]||'').length>maxDigits)fail('invalid-server-time');
    const ms=Date.parse(value);
    if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,19)!==parts[1])fail('invalid-server-time');
    return parts[1]+'.'+(parts[2]||'').padEnd(9,'0')+'Z';
}
// Reference values sort by path elements. All names here share the same
// parent/collection; valid Unicode scalar order is UTF-8 lexical byte order
// for the remaining document ID (not JS UTF-16 code-unit order).
function validScalars(value){
    for(const c of value){const n=c.codePointAt(0);if(n>=0xD800&&n<=0xDFFF)return false;}
    return true;
}
function compareNames(a,b){
    const x=Array.from(a,c=>c.codePointAt(0)),y=Array.from(b,c=>c.codePointAt(0));
    for(let n=0;n<Math.min(x.length,y.length);n++){if(x[n]!==y[n])return x[n]<y[n]?-1:1;}
    return x.length-y.length;
}
function freeze(value){
    if(value&&typeof value==='object'){
        Object.values(value).forEach(freeze);Object.freeze(value);
    }
    return value;
}
export function createPrimarySourceQueryReader({root,readTime,request,isCurrent,generation=null}={}){
    encodePrimarySourceDocuments([],{root,generation});
    const expectedTime=timestampKey(readTime,6);
    const database=root.split('/documents/users/')[0];
    if(typeof request!=='function'||typeof isCurrent!=='function')fail('missing-source-transport');
    const check=()=>{
        let current=false;try{current=isCurrent()===true;}catch(_){}
        if(!current)fail('capture-context-changed');
    };
    function checkRequest(req){
        check();
        if(!req||req.root!==root||req.readTime!==readTime)fail('different-source-request');
    }
    function validName(name,collection){
        return typeof name==='string'&&validScalars(name)&&name.startsWith(root+'/'+collection+'/')&&
            !!name.slice((root+'/'+collection+'/').length)&&!name.slice((root+'/'+collection+'/').length).includes('/');
    }
    async function send(path,body,allowed){
        check();
        const response=await request(freeze({path,body}));
        check();
        if(!response||response.status!==200||response.server!==true||
            !Array.isArray(response.body)||response.body.length===0)fail('unverified-server-response');
        for(const row of response.body){
            if(!row||typeof row!=='object'||Array.isArray(row)||
                Object.keys(row).some(k=>!allowed.includes(k))||
                timestampKey(row.readTime)!==expectedTime)fail('different-server-read-time');
        }
        return response.body;
    }
    async function readPage(req){
        checkRequest(req);
        const {collection,pageToken,pageSize}=req;
        if(!collections.has(collection)||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>300||
            (pageToken!==null&&!validName(pageToken,collection)))fail('invalid-query-cursor');
        const structuredQuery={from:[{collectionId:collection}],
            orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:pageSize,
            ...(pageToken===null?{}:{startAt:{values:[{referenceValue:pageToken}],before:false}})};
        const rows=await send(root+':runQuery',{readTime,structuredQuery},['document','readTime','skippedResults','done']);
        const documents=[],seen=new Set();
        let previous=pageToken;
        for(let n=0;n<rows.length;n++){
            const row=rows[n];
            if(own(row,'skippedResults')&&row.skippedResults!==0)fail('skipped-query-results');
            if(own(row,'done')&&(row.done!==true||n!==rows.length-1))fail('unfinished-query-response');
            if(!own(row,'document'))continue;
            const doc=row.document;
            if(!doc||!validName(doc.name,collection)||seen.has(doc.name)||
                (previous!==null&&compareNames(doc.name,previous)<=0))fail('contradictory-query-document');
            seen.add(doc.name);documents.push(doc);previous=doc.name;
        }
        if(documents.length>pageSize)fail('query-limit-exceeded');
        check();
        return {...req,fromCache:false,documents,nextPageToken:documents.length===pageSize?documents.at(-1).name:null};
    }
    async function readDocument(req){
        checkRequest(req);
        if(!singletons.has(req.path))fail('invalid-singleton-path');
        const name=root+'/'+req.path;
        const rows=await send(database+'/documents:batchGet',{documents:[name],readTime},['found','missing','readTime']);
        if(rows.length!==1)fail('unexpected-singleton-count');
        const [row]=rows;
        check();
        if(own(row,'missing')&&!own(row,'found')&&row.missing===name)
            return {...req,fromCache:false,exists:false,document:null};
        if(own(row,'found')&&!own(row,'missing')&&row.found?.name===name)
            return {...req,fromCache:false,exists:true,document:row.found};
        return fail('contradictory-singleton-response');
    }
    return Object.freeze({readPage,readDocument});
}
