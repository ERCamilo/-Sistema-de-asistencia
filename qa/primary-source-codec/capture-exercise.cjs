// Real local emulator only; immutable main rules copied into isolated config.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const host=process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host||'',/^127\.0\.0\.1:9187$/);
const project='demo-sa-primary-generation',uid='capture-fixture';
const base='projects/'+project+'/databases/(default)/documents';
const root=base+'/users/'+uid;
const url='http://'+host+'/v1/'+base;
const token=()=>{
 const now=Math.floor(Date.now()/1000),enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 return enc({alg:'none',typ:'JWT'})+'.'+enc({sub:uid,user_id:uid,aud:project,iss:'https://securetoken.google.com/'+project,
   iat:now,exp:now+3600,firebase:{sign_in_provider:'custom'}})+'.';
};
async function req(suffix,method='GET',body){
 const r=await fetch(url+suffix,{method,signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 return {status:r.status,result:await r.json()};
}
async function commit(rows){
 const r=await req(':commit','POST',{writes:rows.map(([p,fields])=>({update:{name:root+'/'+p,fields}}))});
 assert.equal(r.status,200,JSON.stringify(r.result));return r.result.commitTime;
}
const s=stringValue=>({stringValue}),i=integerValue=>({integerValue}),d=doubleValue=>({doubleValue}),m=fields=>({mapValue:{fields}});
const fixture=[
 ['data/current',{schemaVersion:i('3'),legacyEmployees:{arrayValue:{values:[m({id:s('legacy-id')})]}}}],
 ['employees/e1',{name:s('Original'),packingRevision:i('1')}],['employees/e2',{name:s('Second')}],['employees/e3',{name:s('Third')}],
 ['employees/\uE000',{name:s('BMP fixture')}],['employees/\u{10000}',{name:s('Astral fixture')}],
 ['positions/p1',{name:s('Position')}],
 ['attendance/2026-12-21',{date:s('2026-12-21'),records:m({'e1-2026-12-21':m({employeeId:s('e1'),hoursWorked:d(5.5),projectId:s('p1')})})}],
 ['projectsV1/p1',{name:s('Project')}],['projectAliasesV1/legacy',{canonicalId:s('p1')}],
 ['projectRegistryV1/default',{canonicalProjectId:s('p1')}]
];
(async()=>{
 const read=relative=>fs.readFileSync(path.join(__dirname,'../../js/modules/services',relative),'utf8');
 const dataURL=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
 const codecURL=dataURL(read('PrimarySourceDocumentCodec.js'));
 const {decodePrimarySourceDocuments}=await import(codecURL);
 const captureURL=dataURL(read('PrimarySourceCapture.js').replace("'./PrimarySourceDocumentCodec.js'",JSON.stringify(codecURL)));
 const readerURL=dataURL(read('PrimarySourceQueryReader.js').replace("'./PrimarySourceDocumentCodec.js'",JSON.stringify(codecURL)));
 const {capturePrimarySourceFromServer}=await import(dataURL(read('PrimarySourceServerCapture.js')
  .replace("'./PrimarySourceCapture.js'",JSON.stringify(captureURL))
  .replace("'./PrimarySourceQueryReader.js'",JSON.stringify(readerURL))
  .replace("'./PrimarySourceDocumentCodec.js'",JSON.stringify(codecURL))));
 await commit(fixture);
 let pages=0,clock=null;
 const fakeUser={uid,getIdToken:async()=>token()};
 const captured=await capturePrimarySourceFromServer({projectId:project,uid,getUser:()=>fakeUser,isCurrent:()=>true,pageSize:2,
   // Explicit synthetic fixture transport, only loopback; never forward a
   // production token or send a request to the official endpoint.
   fetcher:async(target,init)=>{
     const official='https://firestore.googleapis.com/v1/';
     assert(target.startsWith(official));
     const path=target.slice(official.length);
     assert(path===root+':runQuery'||path===base+':batchGet');
     assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
     assert.equal(init.credentials,'omit');
     const body=JSON.parse(init.body);
     if(body.readTime&&path.endsWith(':runQuery'))pages++;
     const r=await fetch('http://'+host+'/v1/'+path,init);
     if(!body.readTime){
       assert.equal(clock,null);
       const rows=await r.clone().json();
       assert.equal(r.status,200,JSON.stringify(rows));
       clock=rows[0].readTime;
       assert.equal(typeof clock,'string');
       console.log('Read-only server clock: '+clock);
       await commit([['employees/e1',{name:s('Later'),packingRevision:i('2')}],
         ['employees/later',{name:s('New later')}],['data/settings',{newSetting:{booleanValue:true}}]]);
       console.log('Later synthetic write committed.');
     }
     return r;
   }});
 const docs=decodePrimarySourceDocuments(captured.encoded,{root});
 assert.equal(docs.length,fixture.length);
 assert.deepEqual(docs.map(x=>x.name).sort(),fixture.map(([p])=>root+'/'+p).sort());
 assert.equal(docs.find(x=>x.name===root+'/employees/e1').fields.name.stringValue,'Original');
 assert.equal(captured.coverage['data/settings'],0);assert.equal(captured.coverage.leaders,0);
 assert.equal(captured.coverage.employees,5);
 console.log('PASS: '+docs.length+' synthetic primary/catalog documents, '+pages+' collection pages at single read-only server readTime; later edited/new docs absent, missing singleton proven.');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
