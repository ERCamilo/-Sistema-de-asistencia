/** Real Firestore rule evaluation with fictional accounts, loopback only. */
const assert=require('node:assert/strict');
const project='demo-sa-primary-generation',host=process.env.FIRESTORE_EMULATOR_HOST;
assert.equal(host,'127.0.0.1:9187','isolated emulator is mandatory');
const base='projects/'+project+'/databases/(default)/documents',url='http://'+host+'/v1/'+base;
const a='fixture-s3e-a',b='fixture-s3e-b';
const path=(user,col,id)=>'users/'+user+'/'+col+'/'+id;
const control=user=>path(user,'primaryControlV1','control');
const jwt=uid=>{
 const now=Math.floor(Date.now()/1000),enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 return enc({alg:'none',typ:'JWT'})+'.'+enc({sub:uid,user_id:uid,aud:project,
  iss:'https://securetoken.google.com/'+project,iat:now,exp:now+3600,firebase:{sign_in_provider:'custom'}})+'.';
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
const fields=data=>Object.fromEntries(Object.entries(data).map(([key,value])=>[key,wire(value)]));
const doc=(name,data)=>({update:{name:base+'/'+name,fields:fields(data)}});
const del=name=>({delete:base+'/'+name});
const partial=(name,data)=>({...doc(name,data),updateMask:{fieldPaths:Object.keys(data)}});
async function request(uid,suffix,method='GET',body,{fixtureSeed=false}={}){
 assert(uid===a||uid===b);
 // The emulator-only administrative fixture seeds one control. No real
 // credentials or non-loopback endpoint are used by this program.
 const credential=fixtureSeed?'owner':jwt(uid);
 const response=await fetch(url+suffix,{method,signal:AbortSignal.timeout(20000),
  headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},
  ...(body?{body:JSON.stringify(body)}:{})});
 return {status:response.status,result:await response.json()};
}
async function commit(uid,writes,expected=200){
 const result=await request(uid,':commit','POST',{writes});
 assert.equal(result.status,expected,JSON.stringify(result.result));return result.result;
}
async function read(uid,name,expected=200){
 const result=await request(uid,'/'+name);
 assert.equal(result.status,expected,JSON.stringify(result.result));return result.result;
}
async function freshControl(uid){
 const result=await request(uid,':batchGet','POST',{documents:[base+'/'+control(uid)]});
 assert.equal(result.status,200,JSON.stringify(result.result));assert.equal(result.result.length,1);
 assert(result.result[0].readTime);return result.result[0];
}
const legacyClosure=id=>({schemaVersion:2,id,fingerprint:'fictional-fingerprint-'+id,periodStart:'2026-12-01',
 periodEnd:'2026-12-15',status:'closed',closedAt:100,updatedAt:100,undoUntil:200,employeeCount:0,rows:[],totals:{},paymentRefs:[]});
const permit=(employee,revision)=>({...doc(path(a,'employeePackingDeletePermits',employee),{revision}),
 updateTransforms:[{fieldPath:'issuedAt',setToServerValue:'REQUEST_TIME'}]});
(async()=>{
 const day=path(a,'attendance','2026-12-21'),employee=path(a,'employees','e1'),cash=path(a,'pettyCash','cash-fixture');
 const primary=['data','employees','positions','leaders','attendance','projects','projectRegistryV1','projectsV1','projectAliasesV1'];
 // Legacy accounts still use exactly their original permissions.
 const samples=primary.map(col=>[col,path(a,col,col==='data'?'current':'existing')]);
 await commit(a,samples.map(([,p])=>doc(p,{fixture:'before'})));
 await commit(a,[doc(day,{hours:8}),doc(employee,{name:'Fictional employee'}),doc(cash,{amount:10}),
   doc(path(a,'cashPeriods','period'),{fixture:'before'}),doc(path(a,'snapshots','backup'),{fixture:'before'})]);
 await commit(a,Array.from({length:25},(_,i)=>doc(path(a,'attendance','batch-'+i),{hours:i})));
 await commit(b,[doc(path(b,'attendance','day'),{hours:6})]);
 await read(b,employee,403);await commit(b,[partial(employee,{name:'wrong account'})],403);
 const absent=await freshControl(a);assert.equal(absent.missing,base+'/'+control(a));
 console.log('PASS existing ordinary multi-document writes, 25-day batch, other-account isolation and explicit unregistered generation.');
 // Existing packing and closure checks must remain effective before opt-in.
 await commit(a,[doc(path(a,'employees','packed-check'),{name:'Packed',_saPayrollPackingRevisionV2:1,_saPayrollFingerprintPoolV1:[]}),
   doc(path(a,'employees','packed-retained'),{name:'Packed retained',_saPayrollPackingRevisionV2:1,_saPayrollFingerprintPoolV1:[]})]);
 await commit(a,[partial(path(a,'employees','packed-check'),{loans:[]})],403);
 await commit(a,[partial(path(a,'employees','packed-check'),{loans:[],_saPayrollPackingRevisionV2:2})]);
 await commit(a,[del(path(a,'employees','packed-check'))],403);
 await commit(a,[permit('packed-check',2),del(path(a,'employees','packed-check'))]);
 const legacy=legacyClosure('legacy-fixture'),source=legacyClosure('claim-source');
 await commit(a,[doc(path(a,'payrollClosures',legacy.id),legacy),doc(path(a,'payrollClosures',source.id),source)]);
 await commit(a,[partial(path(a,'payrollClosures',legacy.id),{fingerprint:'bad'})],403);
 await commit(a,[partial(path(a,'payrollClosures',legacy.id),{updatedAt:101})]);
 await commit(a,[doc(path(a,'payrollClosures',source.id),{...source,schemaVersion:3,identityKind:'promoted-legacy',ownershipToken:'fixture-token',projectId:'p1'}),
   doc(path(a,'payrollClosureClaims',source.id),{sourceId:source.id,kind:'promotion',targetId:source.id,projectId:'p1',claimedAt:100})]);
 console.log('PASS pre-control employee packing permit, normal payroll update, promotion+claim and original denial constraints.');
 const next={active:'g-fixture',activeKind:'replace',target:'',operation:'op-fixture',revision:2,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:1,result:'committed'};
 // Browser owner cannot activate, alter or delete the proposed barrier.
 await commit(a,[doc(control(a),next),partial(day,{hours:111})],403);
 assert.equal((await read(a,day)).fields.hours.integerValue,'8');
 // Seed exactly this fictional account's trusted server control after a
 // stale client has observed absence; no active generation data is created.
 const seeded=await request(a,':commit','POST',{writes:[doc(control(a),next)]},{fixtureSeed:true});
 assert.equal(seeded.status,200,JSON.stringify(seeded.result));
 const found=await freshControl(a);assert.equal(found.found.name,base+'/'+control(a));
 await read(b,control(a),403);
 await commit(a,[partial(control(a),{active:'g-other'})],403);
 await commit(a,[del(control(a))],403);
 // Direct delayed writes by old clients now fail at commit without trusting
 // their former observation. Reads remain available; data is untouched.
 for(const [col,p] of samples){
  await read(a,p);
  await commit(a,[partial(p,{fixture:'after'})],403);
  await commit(a,[doc(path(a,col,'new'),{fixture:'new'})],403);
  await commit(a,[del(p)],403);
  assert.equal((await read(a,p)).fields.fixture.stringValue,'before');
 }
 await commit(a,[partial(day,{hours:99}),partial(cash,{amount:999})],403);
 assert.equal((await read(a,day)).fields.hours.integerValue,'8');
 assert.equal((await read(a,cash)).fields.amount.integerValue,'10');
 await commit(a,[partial(path(a,'payrollClosures',legacy.id),{updatedAt:102})],403);
 await commit(a,[doc(path(a,'payrollClosures','late-closure'),legacyClosure('late-closure'))],403);
 await commit(a,[del(path(a,'payrollClosures',source.id)),del(path(a,'payrollClosureClaims',source.id))],403);
 await read(a,path(a,'payrollClosureClaims',source.id));
 await commit(a,[permit('packed-retained',1),del(path(a,'employees','packed-retained'))],403);
 await read(a,path(a,'employees','packed-retained'));
 await read(a,path(a,'employeePackingDeletePermits','packed-retained'),403);
 const uncommittedPermit=await request(a,'/'+path(a,'employeePackingDeletePermits','packed-retained'),'GET',undefined,{fixtureSeed:true});
 assert.equal(uncommittedPermit.status,404);
 console.log('PASS control active: all nine primary path creates/updates/deletes denied, stale mixed commit rolls back cash, linked payroll and packing writes refused, owner cannot alter control.');
 // Other account and independent data were deliberately not migrated or frozen.
 assert.equal((await freshControl(b)).missing,base+'/'+control(b));
 await commit(b,[partial(path(b,'attendance','day'),{hours:7})]);
 await commit(a,[partial(cash,{amount:11}),partial(path(a,'cashPeriods','period'),{fixture:'after'}),partial(path(a,'snapshots','backup'),{fixture:'after'})]);
 assert.equal((await read(a,cash)).fields.amount.integerValue,'11');
 assert.equal((await read(b,path(b,'attendance','day'))).fields.hours.integerValue,'7');
 console.log('PASS independent cash/snapshots and non-opted-in account retain original permissions; proposed rules are emulator-only.');
 // Even unreadable/malformed control evidence never reopens legacy paths.
 const malformed=await request(b,':commit','POST',{writes:[doc(control(b),{fixture:'malformed'})]},{fixtureSeed:true});
 assert.equal(malformed.status,200);
 await commit(b,[partial(path(b,'attendance','day'),{hours:99})],403);
 assert.equal((await read(b,path(b,'attendance','day'))).fields.hours.integerValue,'7');
 console.log('PASS malformed trusted fixture control also fails closed; no old writer may reopen it.');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
