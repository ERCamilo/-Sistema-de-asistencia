/** Real loopback Firebase Auth, callable and Firestore source capture; no deployment. */
import assert from 'node:assert/strict';
import {preparePrimaryAttendanceIntent} from '../../js/modules/services/PrimaryCanonicalAttendanceIntent.js';
import {captureVersionedPrimarySourceAtSnapshot} from '../../js/modules/services/PrimaryVersionedSourceCapture.js';
import {verifyVersionedAttendanceSource,verifyVersionedAttendanceSourceV2ForLab} from '../../js/modules/services/PrimaryVersionedAttendanceEvidence.js';
const project='demo-sa-status-service';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:9192');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9191');
const db='projects/'+project+'/databases/(default)',base=db+'/documents',fire='http://127.0.0.1:9192/v1/';
const func='http://127.0.0.1:9190/'+project+'/us-central1/';
const wire=x=>x===null?{nullValue:null}:typeof x==='number'?Number.isInteger(x)?{integerValue:String(x)}:{doubleValue:x}:typeof x==='string'?{stringValue:x}:typeof x==='boolean'?{booleanValue:x}:Array.isArray(x)?{arrayValue:{values:x.map(wire)}}:{mapValue:{fields:fields(x)}};
const fields=x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wire(v)]));
async function post(url,data,headers={}){
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data),signal:AbortSignal.timeout(15000),redirect:'error'});
 assert.equal(r.status,200);return await r.json();
}
const dbpost=(suffix,data)=>post(fire+base+suffix,data,{Authorization:'Bearer owner'}),put=(name,data)=>({update:{name,fields:fields(data)}});
const login=await post('http://127.0.0.1:9191/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fixture-demo-key',{returnSecureToken:true});
const uid=login.localId,token=login.idToken;assert(uid&&token);
const root=base+'/users/'+uid,g='g-source-fixture',op='op-source-fixture',site='site-fixture',employee='employee-fixture',gRoot=root+'/primaryGenerationsV1/'+g,control=root+'/primaryControlV1/control';
await dbpost(':commit',{writes:[put(root+'/statusAccountFixtureV1/access',{ownerUid:uid,active:true,role:'owner',app:'SA',revision:'rev-fixture'}),
 put(root+'/statusWorksitesFixtureV1/'+site,{ownerUid:uid,projectId:site,active:true,revision:'rev-fixture'}),
 put(control,{active:g,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:op,revision:1,hash:'b'.repeat(64),count:2}),
 put(gRoot,{generation:g,revision:1,operation:op}),put(gRoot+'/projectRegistryV1/default',{canonicalProjectId:site}),put(gRoot+'/projectsV1/'+site,{id:site,status:'active'}),
 put(gRoot+'/employees/'+employee,{id:employee,projectId:site,positions:[]}),put(gRoot+'/data/current',{schemaVersion:4}),put(gRoot+'/data/settings',{settings:{schemaVersion:4}})]});
for(const [date,h] of [['2027-01-01',8],['2027-01-02',5.5]]){
 const id='intent-source-'+date,[anchor]=await dbpost(':batchGet',{documents:[control]}),[reservation]=await dbpost(':batchGet',{documents:[gRoot],readTime:anchor.readTime});
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:123,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId:id,ownerUid:uid,ownerRevision:'older-owner-fixture',datasetRevision:'older-dataset-fixture',generation:g,activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:1,controlCount:2},
  originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:site,defaultProjectId:site},ts:123,status:'pending',records:{[employee+'-'+date]:{employeeId:employee,date,projectId:site,present:true,hoursWorked:h,overtimeHours:0,updatedAt:100}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:uid});assert(prepared.ok);
 const admission=fields({protocol:'fixture-intent-admission-v1',ownerUid:uid,intentId:id,payloadDigest:prepared.digest,projectId:site,date,targetedCount:1,generation:g,revision:1,operation:op,controlHash:'b'.repeat(64),controlCount:2});
 admission.reservationVersion={timestampValue:reservation.found.createTime};admission.originalReadTime={timestampValue:anchor.readTime};
 await dbpost(':commit',{writes:[{update:{name:root+'/statusIntentAdmissionFixtureV1/'+id,fields:admission},currentDocument:{exists:false}}]});
 const created=await post(func+'saveAttendanceFixture',{data:{row,payloadDigest:prepared.digest}},{Authorization:'Bearer '+token});assert.equal(created.result.status,'committed');
}
const capture=async()=>{
 const [clock]=await dbpost(':batchGet',{documents:[control]});
 const current=()=>true,readTime=clock.readTime;
 const request=async({path,body})=>{
  assert.equal(body.readTime,readTime);
  assert(path===base+':batchGet'||path===gRoot+':runQuery');
  if(body.documents)assert(body.documents.every(n=>n.startsWith(root+'/')));
  return {status:200,server:true,body:await post(fire+path,body,{Authorization:'Bearer owner'})};
 };
 const source=await captureVersionedPrimarySourceAtSnapshot({accountRoot:root,readTime,request,isCurrent:current,pageSize:2});
 return {source,request,isCurrent:current};
};
const initial=await capture(),result=await verifyVersionedAttendanceSourceV2ForLab({...initial,batchSize:2});
assert.equal(result.receipts.length,2);assert.equal(result.writeAuthorized,false);assert.equal(result.adoptionAuthorized,false);
assert(!JSON.stringify(result.receipts).includes('hoursWorked'));
await assert.rejects(verifyVersionedAttendanceSource(initial));
console.log('PASS two authentic fixture V2 writes from authenticated loopback callable, real pinned source and receipt evidence; V1 verifier rejects V2.');
