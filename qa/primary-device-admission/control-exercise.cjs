// Synthetic REST control records from the #577 emulator; no app cloud writes.
const assert=require('node:assert/strict');
const esbuild=require('esbuild');
const path=require('node:path');
const {createHash}=require('node:crypto');
const host=process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host||'',/^127\.0\.0\.1:9187$/);
const project='demo-sa-primary-generation';
const base='projects/'+project+'/databases/(default)/documents';
const url='http://'+host+'/v1/'+base;
const uid='client-a';
const token=account=>{
    const seconds=Math.floor(Date.now()/1000);
    const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
    return enc({alg:'none',typ:'JWT'})+'.'+enc({sub:account,user_id:account,aud:project,
        iss:'https://securetoken.google.com/'+project,iat:seconds,exp:seconds+3600,
        firebase:{sign_in_provider:'custom'}})+'.';
};
const field=v=>typeof v==='string'?{stringValue:v}:{integerValue:String(v)};
const decode=x=>Object.fromEntries(Object.entries(x.fields||{}).map(([k,v])=>[k,v.stringValue??Number(v.integerValue)]));
const controlPath='users/'+uid+'/primaryLabControl/control';
const marker=g=>'users/'+uid+'/primaryLabGenerations/'+g;
const write=(p,x)=>({update:{name:base+'/'+p,fields:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,field(v)]))}});
async function req(account,suffix,method='GET',body) {
    const r=await fetch(url+suffix,{method,cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token(account),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,result:await r.json()};
}
async function commit(writes) {
    const r=await req(uid,':commit','POST',{writes});assert.equal(r.status,200,JSON.stringify(r.result));
}
const beg=(active,activeKind,target,operation,revision,kind='replace')=>({active,activeKind,target,operation,revision,kind,phase:'staging',hash:'',count:0,result:''});
const manifest=rows=>({hash:createHash('sha256').update(JSON.stringify(rows)).digest('hex'),count:rows.length});
const row=(type,id,fields)=>[type,id,Object.entries(fields).sort(([a],[b])=>a.localeCompare(b))];
const sealed=(c,rows)=>({...c,phase:'sealed',...manifest(rows)});
const finished=c=>({...c,phase:'idle',active:c.target,activeKind:c.kind,target:'',result:'committed'});
async function begin(c) {await commit([write(controlPath,c),write(marker(c.target),{operation:c.operation,revision:c.revision})]);}
(async()=>{
 const bundle=await esbuild.build({stdin:{contents:`
 export {createPrimaryControlFixtureReader,observePrimaryIntentFixture} from './js/modules/services/PrimaryControlFixtureReader.js';
 `,resolveDir:path.resolve(__dirname,'../..')},bundle:true,platform:'node',format:'cjs',write:false});
 const mod={exports:{}};new Function('module','exports',bundle.outputFiles[0].text)(mod,mod.exports);
 const {createPrimaryControlFixtureReader,observePrimaryIntentFixture}=mod.exports;
 const reader=createPrimaryControlFixtureReader({projectId:project,uid,isCurrent:()=>true,
  request:async({name})=>{
   assert.equal(name,base+'/'+controlPath);
   const r=await req(uid,'/'+controlPath);
   return {status:r.status,server:true,body:r.result};
  }});
 function localBinding(device,source=null){
  const common={verified:true,ownerUid:uid,ownerRevision:'owner-'+device,
   datasetRevision:'dataset-'+device+(source?'-'+source.target:''),receiptDigest:createHash('sha256').update('synthetic-receipt-'+device+(source?.target||'legacy')).digest('hex')};
  return source?{...common,generation:source.target,activeKind:'replace',controlHash:source.hash,controlRevision:source.revision,controlCount:source.count}:
   {...common,generation:'legacy',activeKind:'legacy',controlHash:null,controlRevision:null,controlCount:null};
 }
 function intent(b,id,hours){
  return {ownerUid:uid,kind:'daily',status:'pending',records:{'day-1':{hoursWorked:hours}},primaryIntent:{...b,protocol:1,state:'bound',intentId:id}};
 }
 const prior=localBinding('B'),old=intent(prior,'intent-old',8),raw=JSON.stringify(old);
 const observe=(row,binding)=>observePrimaryIntentFixture({row,readBinding:async()=>binding,readControl:reader,isCurrent:()=>true});
 assert.equal((await observe(old,prior)).matches,true);
 const legacyDay='users/'+uid+'/attendance/2026-12-21';
 await commit([write(legacyDay,{hours:8})]);
 const first=beg('legacy','legacy','g-one','op-one',1);
 await begin(first);assert.equal((await observe(old,prior)).matches,false);
 const refused=await req(uid,':commit','POST',{writes:[write(legacyDay,{hours:0})]});
 assert.equal(refused.status,403);assert.equal(decode((await req(uid,'/'+legacyDay)).result).hours,8);
 const target=marker(first.target)+'/attendance/day-1';
 const payload={hours:8,_generation:first.target,_operation:first.operation,_intent:'stage',_writeToken:'stage-one'};
 await commit([write(target,payload)]);
 const sealedFirst=sealed(first,[row('attendance','day-1',payload)]);
 await commit([write(controlPath,sealedFirst)]);
 const frozen=await req(uid,'/'+target);assert.equal(frozen.status,200);
 assert.deepEqual(manifest([row('attendance','day-1',decode(frozen.result))]),{hash:sealedFirst.hash,count:sealedFirst.count});
 await commit([write(controlPath,finished(sealedFirst))]);
 const adopted=localBinding('A',sealedFirst),latest=intent(adopted,'intent-new',10);
 assert.equal((await observe(latest,adopted)).matches,true);
 assert.equal((await observe(old,prior)).matches,false);
 assert.equal((await req(uid,':commit','POST',{writes:[write(legacyDay,{hours:0})]})).status,403);
 assert.equal(decode((await req(uid,'/'+legacyDay)).result).hours,8);
 const bReplacement=localBinding('B',sealedFirst);
 assert.equal((await observe(old,bReplacement)).matches,false);
 assert.equal((await observe(intent(bReplacement,'intent-new-b',8),bReplacement)).matches,true);
 assert.equal(JSON.stringify(old),raw);
 const erase=beg('g-one','replace','g-empty','op-empty',2,'erase');await begin(erase);
 const emptied=sealed(erase,[]);await commit([write(controlPath,emptied)]);await commit([write(controlPath,finished(emptied))]);
 assert.equal((await observe(latest,adopted)).matches,false);
 assert.equal((await observe(old,prior)).matches,false);
 assert.equal(JSON.stringify(old),raw);
 console.log('PASS: real isolated #577 control read: explicit absence, staging, completed generation, old device held and legacy write denied, separately simulated new local binding matches; erase held, original old intent unchanged. Observation only.');
})().catch(e=>{console.error(e.message);process.exitCode=1;});
