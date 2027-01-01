/**
 * Inactive read-only proposal: read only the committed versioned primary
 * source at one independently observed server instant. No live identity
 * authentication, storage, local adoption, activation or write permission.
 * The transport must be authenticated, server-only and truly time-pinned.
 */
import {readPrimaryGenerationControlAtSnapshot} from './PrimaryGenerationControl.js';
import {createPrimarySourceQueryReader} from './PrimarySourceQueryReader.js';
import {capturePrimarySource} from './PrimarySourceCapture.js';
const fail=code=>{throw Object.assign(Error('Versioned primary source requires review: '+code),{code});};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>!!o&&typeof o==='object'&&!Array.isArray(o)&&[Object.prototype,null].includes(Object.getPrototypeOf(o));
const exact=(o,keys)=>plain(o)&&Object.keys(o).length===keys.length&&keys.every(k=>own(o,k));
const accountRootPattern=/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/;
function timeKey(value){
    const m=typeof value==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(value))||
        new Date(value).toISOString().slice(0,19)!==m[1])fail('versioned-source-time-review');
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
function committed(control){
    const c=control?.data;
    return control?.exists===true&&plain(c)&&typeof c.active==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(c.active)&&
        c.activeKind==='replace'&&c.kind==='replace'&&c.phase==='idle'&&c.result==='committed'&&c.target===''&&
        typeof c.operation==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(c.operation)&&
        Number.isSafeInteger(c.revision)&&c.revision>0&&Number.isSafeInteger(c.count)&&c.count>=0&&
        typeof c.hash==='string'&&/^[a-f0-9]{64}$/.test(c.hash);
}
function reservationFromResponse(response,document,readTime,control){
    const expected=timeKey(readTime);
    if(response?.status!==200||response.server!==true||!Array.isArray(response.body)||response.body.length!==1)
        fail('versioned-reservation-review');
    const row=response.body[0];
    if(!exact(row,['found','readTime'])||timeKey(row.readTime)!==expected)fail('versioned-reservation-review');
    const found=row.found;
    if(!exact(found,['name','fields','createTime','updateTime'])||found.name!==document||
        timeKey(found.createTime)>timeKey(found.updateTime)||timeKey(found.updateTime)>expected||
        !exact(found.fields,['generation','revision','operation']))fail('versioned-reservation-review');
    const {generation,revision,operation}=found.fields;
    if(!exact(generation,['stringValue'])||generation.stringValue!==control.active||
        !exact(revision,['integerValue'])||revision.integerValue!==String(control.revision)||
        !exact(operation,['stringValue'])||operation.stringValue!==control.operation)fail('versioned-reservation-review');
    return Object.freeze({document,readTime,generation:generation.stringValue,revision:control.revision,operation:operation.stringValue,
        createTime:found.createTime,updateTime:found.updateTime});
}
export async function captureVersionedPrimarySourceAtSnapshot({accountRoot,readTime,request,isCurrent,
    pageSize=100,maxPages=10000,maxDocuments=100000}={}){
    if(typeof accountRoot!=='string'||!accountRootPattern.test(accountRoot)||typeof request!=='function'||typeof isCurrent!=='function')
        fail('versioned-source-context-review');
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>300||!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>10000||
        !Number.isSafeInteger(maxDocuments)||maxDocuments<1||maxDocuments>100000)fail('versioned-source-budget-review');
    const check=()=>{
        let current=false;try{current=isCurrent()===true;}catch(_){}
        if(!current)fail('versioned-source-context-review');
    };
    check();
    const at=await readPrimaryGenerationControlAtSnapshot({root:accountRoot,readTime,request,isCurrent});
    check();
    if(!committed(at))fail('versioned-control-review');
    const generation=at.data.active,root=accountRoot+'/primaryGenerationsV1/'+generation;
    const db=accountRoot.split('/documents/users/')[0];
    const reservation=reservationFromResponse(await request(Object.freeze({path:db+'/documents:batchGet',
        body:Object.freeze({documents:Object.freeze([root]),readTime})})),root,readTime,at.data);
    check();
    const reader=createPrimarySourceQueryReader({root,generation,readTime,request,isCurrent});
    const source=await capturePrimarySource({root,generation,readTime,...reader,isCurrent,pageSize,maxPages,maxDocuments});
    check();
    // The activation manifest hash/count are historical intent evidence,
    // not the hash/count of current editable versioned data. Do not assert
    // equivalence or use them to certify a different snapshot.
    return Object.freeze({...source,accountRoot,sourceKind:'versioned',generationControl:at,reservation,
        writeAuthorized:false,adoptionAuthorized:false});
}
