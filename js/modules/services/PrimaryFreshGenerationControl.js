/**
 * Inactive server-only observation of the one proposed generation control.
 * No source download, no writes, no permission to send. The original
 * authenticated session must remain valid through token and response reads.
 */
import {auth} from '../data/firebase.js';
import {isPrimaryDeviceAdmissionUser} from './PrimaryDeviceAdmission.js';
import {readFreshPrimaryGenerationControl} from './PrimaryGenerationControl.js';
const origin='https://firestore.googleapis.com/v1/';
const segment=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const fail=reason=>Object.assign(Error('Fresh generation control: '+reason),{code:reason});
const blocked=reason=>Object.freeze({ok:false,reason});
const MAX_BYTES=32*1024;

export async function observeFreshPrimaryGenerationControl({projectId,admission,token,
    getUser=()=>auth.currentUser,fetcher=globalThis.fetch,timeoutMs=15000,boundedWire=false}={}){
    const uid=token?.identity?.uid;
    if(!segment(projectId)||!segment(uid)||typeof getUser!=='function'||typeof fetcher!=='function'||
        !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||typeof boundedWire!=='boolean')
        return blocked('primary-fresh-context-changed');
    let user;try{user=getUser();}catch(_){return blocked('primary-fresh-context-changed');}
    let expired=false;
    const current=()=>{
        try{return !expired&&getUser()===user&&user.uid===uid&&isPrimaryDeviceAdmissionUser(admission,token,user);}
        catch(_){return false;}
    };
    if(!current()||typeof user.getIdToken!=='function')return blocked('primary-fresh-context-changed');
    const database='projects/'+projectId+'/databases/(default)',root=database+'/documents/users/'+uid;
    const controller=new AbortController(),signal=controller.signal;
    let timer;
    const check=()=>{
        if(expired)throw fail('primary-fresh-timeout');
        if(!current())throw fail('primary-fresh-context-changed');
    };
    async function parseBounded(result){
        if(typeof result.body?.getReader!=='function'||typeof TextDecoder!=='function')throw fail('primary-fresh-unavailable');
        const reader=result.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true}),parts=[];
        let bytes=0,chunks=0,complete=false;
        const cancel=()=>{try{Promise.resolve(reader.cancel()).catch(()=>{});}catch(_){}};
        signal.addEventListener('abort',cancel,{once:true});
        try{
            while(true){
                check();const read=await reader.read();check();
                if(read?.done===true){complete=true;break;}
                if(!(read?.value instanceof Uint8Array)||!read.value.byteLength||++chunks>4096||read.value.byteLength>MAX_BYTES-bytes)
                    throw fail('primary-fresh-unavailable');
                bytes+=read.value.byteLength;parts.push(decoder.decode(read.value,{stream:true}));
            }
            parts.push(decoder.decode());check();const value=JSON.parse(parts.join(''));check();return value;
        }finally{signal.removeEventListener('abort',cancel);if(!complete)cancel();try{reader.releaseLock();}catch(_){}}
    }
    async function request({path,body}){
        check();
        // No caller-supplied URL or document path is ever fetched.
        if(path!==database+'/documents:batchGet'||JSON.stringify(body)!==JSON.stringify({documents:[root+'/primaryControlV1/control']}))
            throw fail('primary-fresh-unavailable');
        const idToken=await user.getIdToken();
        check();
        if(typeof idToken!=='string'||!idToken||/[\r\n]/.test(idToken))throw fail('primary-fresh-unavailable');
        const result=await fetcher(origin+path,{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
            referrerPolicy:'no-referrer',signal,headers:{Authorization:'Bearer '+idToken,'Content-Type':'application/json'},
            body:JSON.stringify(body)});
        check();
        if(result?.status!==200||result.ok!==true||result.redirected!==false)throw fail('primary-fresh-unavailable');
        const parsed=boundedWire?await parseBounded(result):await result.json();
        check();
        if(!Array.isArray(parsed)||new Blob([JSON.stringify(parsed)]).size>MAX_BYTES)
            throw fail('primary-fresh-unavailable');
        return {status:200,server:true,body:parsed};
    }
    try{
        const observation=await Promise.race([readFreshPrimaryGenerationControl({root,request,isCurrent:current}),
            new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;controller.abort();reject(fail('primary-fresh-timeout'));},timeoutMs);})]);
        check();
        return Object.freeze({ok:true,observation});
    }catch(error){
        if(expired)return blocked('primary-fresh-timeout');
        if(!current())return blocked('primary-fresh-context-changed');
        // Provider responses may include private request/identity details.
        return blocked('primary-fresh-unavailable');
    }finally{clearTimeout(timer);controller.abort();}
}
