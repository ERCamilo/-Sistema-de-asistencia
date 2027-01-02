/**
 * QA-only boundary model. All adapters are synthetic and injected by the
 * test harness. This is NOT a callable service or actual authentication,
 * IAM, database access, trusted evidence, or permission to mutate data.
 * The inspect adapter remains a laboratory proof evaluator; the real
 * compact-receipt reader needs its own metadata-only verifier.
 */
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from '../../js/modules/services/PrimaryIntentCanonicalCodec.js';
import {preparePrimaryAttendanceIntent} from '../../js/modules/services/PrimaryCanonicalAttendanceIntent.js';
import {inspectV2DispositionChainForFixture} from './v2-disposition-chain-fixture.js';
const exact=(o,keys)=>o!==null&&typeof o==='object'&&
 (Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null)&&
 Reflect.ownKeys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k)&&Object.getOwnPropertyDescriptor(o,k)?.get===undefined&&
 Object.getOwnPropertyDescriptor(o,k)?.set===undefined);
const segment=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const intent=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const safeProject=x=>typeof x==='string'&&x.length>0&&x.length<=256&&x.trim()===x&&!/[\/\u0000-\u001f\u007f]/.test(x);
const statuses=new Set(['same-generation-observation','retained-candidate','superseded-needs-review','excluded-needs-review','unknown-needs-review']);
const unknown='unknown-needs-review';
const held=()=>({status:'held',items:[]});
function snapshot(body){
 if(!exact(body,['items'])||!Array.isArray(body.items)||body.items.length<1||body.items.length>20)return null;
 const items=[],seen=new Set();
 for(const x of body.items){
  if(!exact(x,['intentId','payloadDigest'])||!intent(x.intentId)||!hash(x.payloadDigest)||seen.has(x.intentId))return null;
  seen.add(x.intentId);items.push({intentId:x.intentId,payloadDigest:x.payloadDigest});
 }
 return items;
}
function principal(p){
 if(!exact(p,['uid','accountUid','role','app','revision'])||!segment(p.uid)||p.uid!==p.accountUid||
    p.role!=='owner'||p.app!=='SA'||!segment(p.revision))return null;
 return {...p};
}
// The isolated fixture still possesses a synthetic original row. A real
// deployed reader must instead use an authoritative compact metadata verifier.
export async function inspectReceiptStatusEvidenceFixture(evidence,expected){
 try{
  const copy=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(evidence,{maxBytes:1024*1024}));
  expected=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(expected,{maxBytes:4096}));
  const options=copy?.receiptOptions,row=options?.row;
  if(options?.expectedRoot!==expected.root||options?.expectedOwnerUid!==expected.ownerUid||
     row?.primaryIntent?.intentId!==expected.intentId||row?.originalEntry?.scope?.projectId!==expected.projectId||
     row?.originalEntry?.scope?.enabled!==true)return {status:unknown};
  const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:expected.ownerUid});
  if(!prepared.ok||prepared.digest!==expected.payloadDigest)return {status:unknown};
  return await inspectV2DispositionChainForFixture(copy);
 }catch(_){return {status:unknown};}
}
export function createReceiptStatusEndpointFixture({fixtureProject,auth,repo,inspect=inspectReceiptStatusEvidenceFixture,timeoutMs=1000}){
 if(!segment(fixtureProject)||!fixtureProject.startsWith('demo-')||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw Error('invalid QA options');
 return async body=>{
  let timer,expired=false;
  const controller=new AbortController();
  try{
   const items=snapshot(body);if(!items)return held();
   const stop=()=>{if(expired)throw Error('fixture timeout');};
   const run=async()=>{
    const p=principal(await auth(controller.signal));stop();if(!p)return held();
    const ownerUid=p.uid,root='projects/'+fixtureProject+'/databases/(default)/documents/users/'+ownerUid;
    const scope={root,ownerUid};
    async function check(){
     stop();const q=principal(await auth(controller.signal));stop();
     if(!q||q.uid!==p.uid||q.revision!==p.revision)throw Error('fixture principal changed');
    }
    const result=[],authorizedResults=new Map();
    for(const item of items){
     await check();const m=await repo.metadata({...scope,intentId:item.intentId},controller.signal);stop();
     const hold=()=>result.push({intentId:item.intentId,status:unknown});
     if(!exact(m,['ownerUid','intentId','payloadDigest','projectId'])||m.ownerUid!==ownerUid||
       m.intentId!==item.intentId||m.payloadDigest!==item.payloadDigest||!safeProject(m.projectId)){hold();continue;}
     const projectId=m.projectId;
     await check();const member=await repo.hasWorksite({...scope,projectId},controller.signal);stop();
     if(member!==true){hold();continue;}
     await check();const evidence=await repo.evidence({...scope,...item,projectId},controller.signal);stop();
     const diagnostic=await inspect(evidence,{...scope,...item,projectId});stop();
     const status=statuses.has(diagnostic?.status)?diagnostic.status:unknown;
     if(status!==unknown){
      if(!authorizedResults.has(projectId))authorizedResults.set(projectId,[]);
      authorizedResults.get(projectId).push(result.length);
     }
     result.push({intentId:item.intentId,status});
    }
    // Simulated revocation after a read. The real service still needs a
    // coherent authoritative authorization/read snapshot.
    for(const [projectId,indexes] of authorizedResults){
     await check();const member=await repo.hasWorksite({...scope,projectId},controller.signal);stop();
     if(member!==true)for(const i of indexes)result[i].status=unknown;
    }
    await check();
    return {status:'diagnostic-only',items:result};
   };
   const deadline=new Promise(resolve=>{timer=setTimeout(()=>{expired=true;controller.abort();resolve(held());},timeoutMs);});
   return await Promise.race([run(),deadline]);
  }catch(_){return held();}
  finally{clearTimeout(timer);expired=true;controller.abort();}
 };
}
