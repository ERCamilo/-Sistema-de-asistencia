/**
 * Read-only capture coordinator for explicitly declared SA raw source paths.
 * No Firebase import, network transport, authorization, application import, or
 * logical state projection. The injected provider MUST issue authenticated
 * server-only, unmasked, nonrecursive REST reads at the exact supplied readTime
 * and report successful response identity; a caller echo is not proof of this.
 */
import {encodePrimarySourceDocuments,decodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
const collections=Object.freeze(['employees','positions','leaders','attendance','projectsV1','projectAliasesV1']);
const singletonPaths=Object.freeze(['data/current','data/settings','projectRegistryV1/default']);
const error=reason=>Object.assign(Error('Primary source capture: '+reason),{code:reason});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function timeKey(value,maxPrecision=9){
    if(typeof value!=='string')throw error('invalid-read-time');
    const parts=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!parts||parts[1].startsWith('0000-')||(parts[2]||'').length>maxPrecision)throw error('invalid-read-time');
    const parsed=Date.parse(value);
    if(!Number.isFinite(parsed)||new Date(parsed).toISOString().slice(0,19)!==parts[1])throw error('invalid-read-time');
    return parts[1]+'.'+(parts[2]||'').padEnd(9,'0')+'Z';
}
function positive(n,limit){return Number.isSafeInteger(n)&&n>0&&n<=limit;}

/**
 * An exact time is expected from an independently verified server source.
 * The function only proves that all declared paths and pages were returned
 * by the injected provider at that requested time. It cannot prove remote
 * authority, server clock, unknown collections or global application scope.
 * Failed/partial reads throw; no partial result is returned.
 */
export async function capturePrimarySource({root,readTime,readPage,readDocument,isCurrent,
    pageSize=100,maxPages=10000,maxDocuments=100000,generation=null}={}){
    encodePrimarySourceDocuments([],{root,generation}); // validate explicit root before any read.
    const time=timeKey(readTime,6);
    if(typeof readPage!=='function'||typeof readDocument!=='function'||typeof isCurrent!=='function'||
        !positive(pageSize,300)||!positive(maxPages,10000)||!positive(maxDocuments,100000))
        throw error('invalid-capture-options');
    function check(){
        let current=false;try{current=isCurrent()===true;}catch(_){}
        if(!current)throw error('capture-context-changed');
    }
    const documents=[],seen=new Set(),coverage={};
    let pages=0;
    function checkResponse(response,request){
        check();
        if(!response||response.fromCache!==false||Object.keys(request).some(k=>response[k]!==request[k]))
            throw error('unverified-source-response');
    }
    function collect(doc,expectedPath,exact){
        check();
        if(!doc||typeof doc.name!=='string'||(exact?doc.name!==root+'/'+expectedPath:
            !doc.name.startsWith(root+'/'+expectedPath+'/'))||seen.has(doc.name))
            throw error('contradictory-source-document');
        // Server readbacks of existing documents carry metadata. Omitted
        // fields can mean an empty document; missing metadata is not evidence
        // that a document actually exists at the claimed snapshot time.
        const created=timeKey(doc.createTime),updated=timeKey(doc.updateTime);
        if(created>updated||updated>time)throw error('source-time-contradiction');
        if(documents.length>=maxDocuments)throw error('capture-document-limit');
        // Snapshot now before another asynchronous page can mutate the adapter's
        // response object, validating full raw content without projecting SA state.
        const encoded=encodePrimarySourceDocuments([doc],{root,generation});
        const [copy]=decodePrimarySourceDocuments(encoded,{root,generation});
        seen.add(copy.name);documents.push(copy);
    }
    check();
    for(const collection of collections){
        let pageToken=null,count=0;
        const cursors=new Set();
        do{
            check();
            if(++pages>maxPages)throw error('capture-page-limit');
            const request=Object.freeze({root,readTime,collection,pageToken,pageSize});
            const response=await readPage(request);
            checkResponse(response,request);
            if(!Array.isArray(response.documents)||response.documents.length>pageSize||
                !own(response,'nextPageToken')||(response.nextPageToken!==null&&
                    (typeof response.nextPageToken!=='string'||!response.nextPageToken)))
                throw error('invalid-page-response');
            const next=response.nextPageToken;
            if(next!==null&&cursors.has(next))throw error('repeated-page-token');
            if(next!==null)cursors.add(next);
            for(const doc of response.documents){collect(doc,collection,false);count++;}
            pageToken=next;
        }while(pageToken!==null);
        coverage[collection]=count;
    }
    for(const path of singletonPaths){
        check();
        const request=Object.freeze({root,readTime,path});
        const response=await readDocument(request);
        checkResponse(response,request);
        if(response.exists===false&&response.document===null)coverage[path]=0;
        else if(response.exists===true&&response.document!=null){collect(response.document,path,true);coverage[path]=1;}
        else throw error('unverified-singleton');
    }
    check();
    const encoded=encodePrimarySourceDocuments(documents,{root,generation});
    check();
    return Object.freeze({root,readTime,count:documents.length,coverage:Object.freeze(coverage),encoded,
        ...(generation===null?{}:{generation})});
}
