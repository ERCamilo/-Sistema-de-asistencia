/** Real rules acceptance, fictional data, emulator loopback only. */
const assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const project='demo-sa-primary-generation',host=process.env.FIRESTORE_EMULATOR_HOST;
assert.equal(host,'127.0.0.1:9187','isolated emulator required');
const base='projects/'+project+'/databases/(default)/documents',url='http://'+host+'/v1/'+base;
const a='fixture-receipt-a',b='fixture-receipt-b',date='2026-12-21';
const control=uid=>'users/'+uid+'/primaryControlV1/control';
const reservation=(uid,g)=>'users/'+uid+'/primaryGenerationsV1/'+g;
const dayPath=(uid,g,d=date)=>reservation(uid,g)+'/attendance/'+d;
const receiptPath=(uid,id)=>'users/'+uid+'/primaryIntentReceiptsV1/'+id;
const legacyPath=uid=>'users/'+uid+'/attendance/'+date;
const jwt=uid=>{
 const now=Math.floor(Date.now()/1000),enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 return enc({alg:'none',typ:'JWT'})+'.'+enc({sub:uid,user_id:uid,aud:project,iss:'https://securetoken.google.com/'+project,
  iat:now,exp:now+3600,firebase:{sign_in_provider:'custom'}})+'.';
};
const wire=value=>{
 if(value===null)return {nullValue:null};
 if(typeof value==='string')return {stringValue:value};
 if(typeof value==='boolean')return {booleanValue:value};
 if(Number.isInteger(value))return {integerValue:String(value)};
 if(Array.isArray(value))return {arrayValue:{values:value.map(wire)}};
 if(value&&typeof value==='object')return {mapValue:{fields:fields(value)}};
 throw Error('unsupported fixture data');
};
const fields=obj=>Object.fromEntries(Object.entries(obj).map(([key,value])=>[key,wire(value)]));
const document=(p,data,timestamp)=>({update:{name:base+'/'+p,fields:fields(data)},
 ...(timestamp?{updateTransforms:[{fieldPath:timestamp,setToServerValue:'REQUEST_TIME'}]}:{})});
const del=p=>({delete:base+'/'+p});
const partial=(p,data)=>({...document(p,data),updateMask:{fieldPaths:Object.keys(data)}});
async function request(uid,suffix,method='GET',body,seed=false){
 assert(uid===a||uid===b);
 // Only the local emulator admin fixture seeds a fictional trusted control
 // and reservation; ordinary writes always use the synthetic owner JWT.
 const response=await fetch(url+suffix,{method,signal:AbortSignal.timeout(20000),headers:{
  Authorization:'Bearer '+(seed?'owner':jwt(uid)),'Content-Type':'application/json'},
  ...(body?{body:JSON.stringify(body)}:{})});
 return {status:response.status,result:await response.json()};
}
async function commit(uid,writes,expected=200){
 const result=await request(uid,':commit','POST',{writes});assert.equal(result.status,expected,JSON.stringify(result.result));return result.result;
}
async function read(uid,p,expected=200){
 const result=await request(uid,'/'+p);assert.equal(result.status,expected,JSON.stringify(result.result));return result.result;
}
async function seedActive(uid,g,revision,operation,phase='idle'){
 const data={active:g,activeKind:'replace',target:phase==='idle'?'':'g-staged',operation,revision,kind:'replace',phase,
   hash:'a'.repeat(64),count:1,result:phase==='idle'?'committed':''};
 const result=await request(uid,':commit','POST',{writes:[
    document(control(uid),data),document(reservation(uid,g),{generation:g,revision,operation})
 ]},true);
 assert.equal(result.status,200,JSON.stringify(result.result));
}
const payload=(hours,dateKey)=>({date:dateKey,deviceId:'fixture-device',records:{fictional:{hoursWorked:hours}}});
function pair(uid,g,revision,operation,id,hours,dateKey=date){
 const body=payload(hours,dateKey),payloadDigest=createHash('sha256').update(JSON.stringify(body)).digest('hex');
 const marker={intentId:id,generation:g,revision,operation,payloadDigest};
 return [
  document(dayPath(uid,g,dateKey),{...body,_primaryIntent:marker},'updatedAt'),
  document(receiptPath(uid,id),{intentId:id,kind:'daily',date:dateKey,generation:g,revision,operation,payloadDigest},'committedAt')
 ];
}
async function verifyPair(uid,g,id,hours){
 const day=await read(uid,dayPath(uid,g)),receipt=await read(uid,receiptPath(uid,id));
 assert.equal(day.fields.records.mapValue.fields.fictional.mapValue.fields.hoursWorked.integerValue,String(hours));
 assert.equal(day.fields._primaryIntent.mapValue.fields.intentId.stringValue,id);
 assert.equal(day.fields._primaryIntent.mapValue.fields.payloadDigest.stringValue,receipt.fields.payloadDigest.stringValue);
 assert.equal(day.fields.updatedAt.timestampValue,receipt.fields.committedAt.timestampValue);
 return {day,receipt};
}
(async()=>{
 const g='g-first',op='op-first';
 await commit(a,[document(legacyPath(a),{hours:3})]);
 await commit(a,pair(a,g,1,op,'intent-no-control',4),403);
 await seedActive(a,g,1,op);
 await commit(a,pair(a,g,1,op,'intent-first',5));
 const original=await verifyPair(a,g,'intent-first',5);
 await commit(a,[partial(legacyPath(a),{hours:99})],403);
 assert.equal((await read(a,legacyPath(a))).fields.hours.integerValue,'3');
 console.log('PASS active versioned date and immutable paired receipt share one commit; legacy path stays frozen.');
 await commit(a,pair(a,g,1,op,'intent-first',5),403);
 await commit(a,pair(a,g,1,op,'intent-first',99),403);
 assert.deepEqual(await verifyPair(a,g,'intent-first',5),original);
 const orphan=pair(a,g,1,op,'intent-orphan',6);
 await commit(a,[orphan[0]],403);await commit(a,[orphan[1]],403);
 await read(a,receiptPath(a,'intent-orphan'),404);
 const mismatch=pair(a,g,1,op,'intent-mismatch',6);
 mismatch[1].update.fields.payloadDigest={stringValue:'f'.repeat(64)};
 await commit(a,mismatch,403);
 await commit(b,pair(a,g,1,op,'intent-other',6),403);
 await commit(a,[partial(receiptPath(a,'intent-first'),{kind:'other'})],403);
 await commit(a,[del(receiptPath(a,'intent-first'))],403);
 await commit(a,[del(dayPath(a,g))],403);
 await commit(a,[partial(dayPath(a,g),{records:{fictional:{hoursWorked:99}}})],403);
 await commit(a,pair(a,g,1,op,'intent-second',7));
 await verifyPair(a,g,'intent-second',7);
 console.log('PASS receipts cannot be separated, reused, relabeled, updated, deleted or mismatched; ordinary new intent updates same day atomically.');
 await seedActive(a,'g-next',2,'op-next');
 const stale=pair(a,g,1,op,'intent-stale',99);
 await commit(a,stale,403);await read(a,receiptPath(a,'intent-stale'),404);await verifyPair(a,g,'intent-second',7);
 await commit(a,pair(a,'g-next',2,'op-next','intent-first',99),403);
 await commit(a,pair(a,'g-next',2,'op-next','intent-current',8));
 await verifyPair(a,'g-next','intent-current',8);
 await commit(a,[document(reservation(a,'g-untrusted'),{generation:'g-untrusted',revision:3,operation:'op-untrusted'})],403);
 await commit(a,[partial(control(a),{active:'g-untrusted'})],403);
 await commit(a,[document(reservation(a,'g-next')+'/employees/e1',{name:'Not enabled'})],403);
 await seedActive(a,'g-next',2,'op-next','staging');
 await commit(a,pair(a,'g-next',2,'op-next','intent-during-stage',9),403);
 await verifyPair(a,'g-next','intent-current',8);
 console.log('PASS generation switch denies delayed old writes, global receipt reuse, staging, browser control/reservation edits and unimplemented financial paths; current generation can write only with fresh receipt.');
})().catch(err=>{console.error(err.message);process.exitCode=1;});
