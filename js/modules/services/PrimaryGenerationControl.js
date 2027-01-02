/**
 * Read-only proposed account-generation control for the inactive primary
 * restoration route. Production rules are NOT changed here. A control
 * observation identifies a source generation, never grants write authority.
 * The primary source can only use legacy paths while absence is explicitly
 * confirmed at the exact same server readTime.
 */
export const PRIMARY_GENERATION_CONTROL_PATH='primaryControlV1/control';
const fields=['active','activeKind','target','operation','revision','kind','phase','hash','count','result'];
const fail=code=>Object.assign(Error('Primary generation control: '+code),{code});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const rootPattern=/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/;
function timeKey(value,maxDigits=9){
    if(typeof value!=='string')throw fail('primary-control-time-invalid');
    const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(value);
    if(!match||match[1].startsWith('0000-')||!Number.isFinite(Date.parse(value))||
        new Date(value).toISOString().slice(0,19)!==match[1]||(match[2]||'').slice(maxDigits).replace(/0/g,''))
        throw fail('primary-control-time-invalid');
    return match[1]+'.'+(match[2]||'').padEnd(9,'0')+'Z';
}
function decodeFields(value){
    if(!plain(value)||Object.keys(value).length!==fields.length||fields.some(key=>!own(value,key)))
        throw fail('primary-control-fields-invalid');
    return Object.freeze(Object.fromEntries(fields.map(key=>{
        const field=value[key];
        if(!plain(field)||Object.keys(field).length!==1)throw fail('primary-control-fields-invalid');
        if(key==='revision'||key==='count'){
            const raw=field.integerValue;
            if(typeof raw!=='string'||!/^(?:0|[1-9][0-9]{0,15})$/.test(raw)||
                !Number.isSafeInteger(Number(raw))||(key==='revision'&&Number(raw)<1))throw fail('primary-control-fields-invalid');
            return [key,Number(raw)];
        }
        if(typeof field.stringValue!=='string'||field.stringValue.length>256)throw fail('primary-control-fields-invalid');
        return [key,field.stringValue];
    })));
}
const checkCurrent=fn=>{try{return typeof fn==='function'&&fn()===true;}catch(_){return false;}};
function decodeObservation(root,readTime,observation){
    const expectedTime=timeKey(readTime,6),document=root+'/'+PRIMARY_GENERATION_CONTROL_PATH;
    if(observation?.status!==200||observation.server!==true||!Array.isArray(observation.body)||observation.body.length!==1)
        throw fail('primary-control-unverified');
    const row=observation.body[0];
    if(!plain(row)||timeKey(row.readTime)!==expectedTime||Object.keys(row).length!==2)
        throw fail('primary-control-unverified');
    if(own(row,'missing')&&row.missing===document&&!own(row,'found'))
        return Object.freeze({document,readTime,exists:false});
    const found=row.found;
    if(!own(row,'found')||own(row,'missing')||!plain(found)||found.name!==document||
        Object.keys(found).some(key=>!['name','createTime','updateTime','fields'].includes(key))||
        timeKey(found.createTime)>timeKey(found.updateTime)||timeKey(found.updateTime)>expectedTime)
        throw fail('primary-control-unverified');
    return Object.freeze({document,readTime,exists:true,data:decodeFields(found.fields)});
}
function checkRequest(root,request,isCurrent){
    if(typeof root!=='string'||!rootPattern.test(root)||typeof request!=='function'||!checkCurrent(isCurrent))
        throw fail('primary-control-context-unverified');
}
export async function readPrimaryGenerationControlAtSnapshot({root,readTime,request,isCurrent}={}){
    checkRequest(root,request,isCurrent);
    timeKey(readTime,6);
    const document=root+'/'+PRIMARY_GENERATION_CONTROL_PATH;
    const database=root.split('/documents/users/')[0];
    const observation=await request({path:database+'/documents:batchGet',body:{documents:[document],readTime}});
    if(!checkCurrent(isCurrent))throw fail('primary-control-context-changed');
    return decodeObservation(root,readTime,observation);
}
// Unpinned means a new server observation, not the historical adoption
// snapshot. A missing document must be explicit in a successful batchGet.
export async function readFreshPrimaryGenerationControl({root,request,isCurrent}={}){
    checkRequest(root,request,isCurrent);
    const document=root+'/'+PRIMARY_GENERATION_CONTROL_PATH;
    const database=root.split('/documents/users/')[0];
    const observation=await request({path:database+'/documents:batchGet',body:{documents:[document]}});
    if(!checkCurrent(isCurrent))throw fail('primary-control-context-changed');
    return decodeObservation(root,observation?.body?.[0]?.readTime,observation);
}
export function isVerifiedLegacyControlEvidence(evidence,root,readTime){
    return plain(evidence)&&Object.keys(evidence).length===3&&
        evidence.document===root+'/'+PRIMARY_GENERATION_CONTROL_PATH&&evidence.readTime===readTime&&evidence.exists===false;
}

// A new observation must be newer than the durable origin. Compare the
// canonical fractional timestamp, not browser wall clock or Date's ms
// precision. Equal evidence conservatively requires another observation.
export function isNewerPrimaryControlReadTime(fresh,original){
    try{return timeKey(fresh,6)>timeKey(original,6);}catch(_){return false;}
}
