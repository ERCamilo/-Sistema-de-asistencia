/**
 * Read-only S.3 control observation for #577's synthetic emulator project.
 * No network transport, actual credentials, binding creation or app caller.
 * An injected server-only transport must return the exact raw REST response.
 * A matching observation is not permission to write or drain an intent.
 */
import {classifyPrimaryIntent} from './PrimaryIntentFixture.js';
const fail=code=>Object.assign(Error('Primary control fixture: '+code),{code});
const blocked=reason=>Object.freeze({matches:false,reason});
const fields=['active','activeKind','target','operation','revision','kind','phase','hash','count','result'];
const keys=['verified','ownerUid','ownerRevision','datasetRevision','generation','activeKind','receiptDigest','controlHash','controlRevision','controlCount'];
const stampKeys=['protocol','state','intentId',...keys.filter(k=>k!=='verified')];
const snapshot=(o,list)=>o&&typeof o==='object'?Object.freeze(Object.fromEntries(list.map(k=>[k,o[k]]))):null;
const same=(a,b,list)=>!!a&&!!b&&list.every(k=>a[k]===b[k]);
const checkCurrent=fn=>{try{return typeof fn==='function'&&fn()===true;}catch(_){return false;}};
function timestamp(value){
    if(typeof value!=='string')throw fail('invalid-control-time');
    const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,19)!==m[1])
        throw fail('invalid-control-time');
    return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
function decode(data){
    if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).length!==fields.length||
       fields.some(k=>!Object.prototype.hasOwnProperty.call(data,k)))throw fail('invalid-control-fields');
    return Object.freeze(Object.fromEntries(fields.map(k=>{
        const v=data[k];
        if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==1)throw fail('invalid-control-type');
        if(k==='revision'||k==='count'){
            const raw=v.integerValue;
            if(typeof raw!=='string'||! /^(?:0|[1-9][0-9]{0,15})$/.test(raw)||
                !Number.isSafeInteger(Number(raw))||(k==='revision'&&Number(raw)<1))throw fail('invalid-control-integer');
            return [k,Number(raw)];
        }
        if(typeof v.stringValue!=='string')throw fail('invalid-control-type');
        return [k,v.stringValue];
    })));
}
export function createPrimaryControlFixtureReader({projectId,uid,request,isCurrent,timeoutMs=15000}={}){
    if(projectId!=='demo-sa-primary-generation'||typeof uid!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(uid)||
       typeof request!=='function'||typeof isCurrent!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw fail('invalid-fixture-options');
    const name='projects/'+projectId+'/databases/(default)/documents/users/'+uid+'/primaryLabControl/control';
    return async function read(){
        if(!checkCurrent(isCurrent))throw fail('control-context-changed');
        let timer,response;
        const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('control-timeout')),timeoutMs);});
        try{response=await Promise.race([request(Object.freeze({name})),deadline]);}
        finally{clearTimeout(timer);}
        if(!checkCurrent(isCurrent))throw fail('control-context-changed');
        if(!response||response.server!==true)throw fail('unverified-control-response');
        const {status,body}=response;
        if(status===404&&body&&Object.keys(body).length===1&&body.error?.code===404&&body.error.status==='NOT_FOUND')
            return Object.freeze({ownerUid:uid,fromCache:false,exists:false,data:null});
        if(status!==200||!body||body.name!==name||Object.keys(body).some(k=>!['name','fields','createTime','updateTime'].includes(k))||
           timestamp(body.createTime)>timestamp(body.updateTime))throw fail('unverified-control-response');
        return Object.freeze({ownerUid:uid,fromCache:false,exists:true,data:decode(body.fields)});
    };
}
/** Fresh comparison, not a cached writer guard. Read durable binding twice. */
export async function observePrimaryIntentFixture({row,readBinding,readControl,isCurrent}={}){
    if(!checkCurrent(isCurrent)||typeof readBinding!=='function'||typeof readControl!=='function')return blocked('context-unverified');
    try{
        const original=Object.freeze({ownerUid:row?.ownerUid,primaryIntent:snapshot(row?.primaryIntent,stampKeys)});
        if(!original.primaryIntent)return blocked('original-intent-needs-review');
        const first=snapshot(await readBinding(),keys);
        if(!checkCurrent(isCurrent))return blocked('context-changed');
        if(!first||first.verified!==true)return blocked('local-binding-unverified');
        const raw=await readControl();
        const control=raw?Object.freeze({ownerUid:raw.ownerUid,fromCache:raw.fromCache,exists:raw.exists,
            data:raw.data===null?null:snapshot(raw.data,fields)}):null;
        if(!checkCurrent(isCurrent))return blocked('context-changed');
        const second=snapshot(await readBinding(),keys);
        if(!checkCurrent(isCurrent))return blocked('context-changed');
        if(!same(first,second,keys))return blocked('local-binding-changed');
        return classifyPrimaryIntent(original,{binding:second,control});
    }catch(_){return blocked('control-unavailable');}
}
