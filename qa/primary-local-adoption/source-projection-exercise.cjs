// Real local emulator only; immutable main rules copied into isolated config.
const assert=require('node:assert/strict');
const esbuild=require('esbuild');
const fs=require('node:fs');
const path=require('node:path');
const host=process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host||'',/^127\.0\.0\.1:9187$/);
const project='demo-sa-primary-generation',uid='projection-fixture';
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
const arr=values=>({arrayValue:{values}});
const fixture=[
 ['data/current',{settings:m({schemaVersion:i('4'),localUpdatedAt:i('1')})}],
 ['data/settings',{settings:m({schemaVersion:i('4'),localUpdatedAt:i('2')})}],
 ['employees/e1',{id:s('e1'),name:s('Original'),projectId:s('p1'),
  loans:arr([m({id:s('l1'),amount:i('250'),payments:arr([m({payrollPreviewFingerprint:s('exact-financial-evidence')})])})])}],
 ['employees/gone',{id:s('gone'),name:s('Tombstone'),deletedAt:i('1000')}],
 ['employees/\uE000',{id:s('\uE000'),name:s('BMP fixture')}],
 ['employees/\u{10000}',{id:s('\u{10000}'),name:s('Astral fixture')}],
 ['positions/position1',{id:s('position1'),name:s('Position')}],
 ['attendance/2026-12-21',{date:s('2026-12-21'),records:m({'e1_2026-12-21':m({employeeId:s('e1'),hoursWorked:d(5.5),projectId:s('p1')})})}],
 ['projectsV1/p1',{id:s('p1'),name:s('Project'),payrollConfig:m({updatedAt:i('100'),regularHoursPerDay:i('8'),seeded:{booleanValue:false}})}],
 ['projectAliasesV1/legacy',{legacyId:s('legacy'),canonicalId:s('p1')}],
 ['projectRegistryV1/default',{canonicalProjectId:s('p1')}]
];
(async()=>{
 const bundle=await esbuild.build({stdin:{contents:`
 export {decodePrimarySourceDocuments} from './js/modules/services/PrimarySourceDocumentCodec.js';
 export {capturePrimarySourceFromServer} from './js/modules/services/PrimarySourceServerCapture.js';
 export {projectPrimarySource} from './js/modules/services/PrimarySourceProjection.js';
 `,resolveDir:path.resolve(__dirname,'../..')},bundle:true,platform:'node',format:'cjs',write:false});
 const mod={exports:{}};
 new Function('module','exports',bundle.outputFiles[0].text)(mod,mod.exports);
 const {capturePrimarySourceFromServer,decodePrimarySourceDocuments,projectPrimarySource}=mod.exports;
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
       await commit([['employees/e1',{id:s('e1'),name:s('Later')}],
         ['employees/later',{id:s('later'),name:s('New later')}],['data/settings',{settings:m({schemaVersion:i('4'),localUpdatedAt:i('3')})}]]);
       console.log('Later synthetic write committed.');
     }
     return r;
   }});
 const docs=decodePrimarySourceDocuments(captured.encoded,{root});
 assert.equal(docs.length,fixture.length);
 assert.deepEqual(docs.map(x=>x.name).sort(),fixture.map(([p])=>root+'/'+p).sort());
 assert.equal(docs.find(x=>x.name===root+'/employees/e1').fields.name.stringValue,'Original');
 const result=projectPrimarySource(captured,{root});
 assert.equal(captured.coverage.leaders,0);
 assert.equal(result.records.employees.length,3);
 assert.equal(result.records.employees.find(x=>x.id==='e1').loans[0].payments[0].payrollPreviewFingerprint,'exact-financial-evidence');
 assert.deepEqual(result.tombstoneIds,['gone']);
 assert.deepEqual(result.records.attendance,[{employeeId:'e1',hoursWorked:5.5,projectId:'p1',key:'e1-2026-12-21',date:'2026-12-21'}]);
 assert.equal(result.records.settings[0].localUpdatedAt,2);
 assert.equal(result.catalog.aliases[0].canonicalId,'p1');
 assert.equal(result.catalog.payrollConfigs[0].regularHoursPerDay,8);
 assert.equal(result.source.encoded,captured.encoded);
 if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(captured),{flag:'wx',mode:0o600});
 console.log('PASS: '+docs.length+' typed server documents, '+pages+' pages projected at the same prior time; financial evidence, tombstone, legacy date key, settings and catalog validated.');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
