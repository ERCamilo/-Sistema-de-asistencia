// Real Firestore loopback emulator only. Original #577 lab rules; no production.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const host=process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host||'',/^127\.0\.0\.1:9187$/);
const project='demo-sa-primary-generation',uid='codec-fixture';
const base='projects/'+project+'/databases/(default)/documents';
const root=base+'/users/'+uid;
const url='http://'+host+'/v1/'+base;
const token=()=>{
 const now=Math.floor(Date.now()/1000),enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 return enc({alg:'none',typ:'JWT'})+'.'+enc({sub:uid,user_id:uid,aud:project,iss:'https://securetoken.google.com/'+project,
    iat:now,exp:now+3600,firebase:{sign_in_provider:'custom'}})+'.';
};
async function req(suffix,method='GET',body){
 const r=await fetch(url+suffix,{method,headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 return {status:r.status,result:await r.json()};
}
const s=stringValue=>({stringValue}),i=integerValue=>({integerValue}),d=doubleValue=>({doubleValue}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}});
const fixture=[
 ['data/current',{schemaVersion:i('3'),employees:a([m({id:s('e1'),loans:a([m({amount:d(250.75),paid:d(100.5)})])})]),settings:m({empty:{nullValue:null}})}],
 ['employees/e1',{name:s('Synthetic'),packingRevision:i('9007199254740993'),pool:a([s('receipt')]),deletedAt:i('1797876000000'),nan:d('NaN'),plus:d('Infinity'),minus:d('-Infinity')}],
 ['employees/e2',{name:s('Synthetic two'),number:i('9223372036854775807'),small:i('-9223372036854775808')}],
 ['employees/e3',{name:s('Synthetic three'),emptyString:s(''),emptyMap:m({}),emptyArray:a([]),falseValue:{booleanValue:false},zero:i('0'),zeroGeo:{geoPointValue:{latitude:0,longitude:0}}}],
 ['attendance/2026-12-21',{date:s('2026-12-21'),records:m({'e1-2026-12-21':m({employeeId:s('e1'),hoursWorked:d(5.5),confirmed:{booleanValue:true}})})}],
 ['positions/p1',{name:s('Position')}],['leaders/l1',{name:s('Leader')}],
 ['data/settings',{created:{timestampValue:'2026-12-21T12:34:56.123456Z'},photo:{bytesValue:'AAEC'},ref:{referenceValue:root+'/employees/e1'},geo:{geoPointValue:{latitude:18.5,longitude:-69.9}}}]
];
(async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../../js/modules/services/PrimarySourceDocumentCodec.js'),'utf8');
 const {encodePrimarySourceDocuments,decodePrimarySourceDocuments}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const result=await req(':commit','POST',{writes:fixture.map(([p,fields])=>({update:{name:root+'/'+p,fields}}))});
 assert.equal(result.status,200,JSON.stringify(result.result));
 const received=[];let pages=0;
 for(const type of ['employees','positions','leaders','attendance']){
   let cursor='';
   do{
     const r=await req('/users/'+uid+'/'+type+'?pageSize=2'+(cursor?'&pageToken='+encodeURIComponent(cursor):''));
     assert.equal(r.status,200,JSON.stringify(r.result));pages++;
     received.push(...(r.result.documents||[]));cursor=r.result.nextPageToken||'';
   }while(cursor);
 }
 for(const id of ['current','settings']){
   const r=await req('/users/'+uid+'/data/'+id);assert.equal(r.status,200,JSON.stringify(r.result));received.push(r.result);
 }
 assert.equal(received.length,fixture.length);
 const wire=received.find(x=>x.name.endsWith('/employees/e3'));
 console.log('Observed default shapes: '+JSON.stringify(wire.fields));
 const canonical=encodePrimarySourceDocuments(received,{root});
 const decoded=decodePrimarySourceDocuments(canonical,{root});
 assert.deepEqual(decoded,[...received].sort((a,b)=>a.name<b.name?-1:1));
 assert.equal(encodePrimarySourceDocuments([...received].reverse(),{root}),canonical);
 assert.equal(decoded.find(x=>x.name.endsWith('/employees/e1')).fields.packingRevision.integerValue,'9007199254740993');
 assert.equal(decoded.find(x=>x.name.endsWith('/attendance/2026-12-21')).fields.records.mapValue.fields['e1-2026-12-21'].mapValue.fields.hoursWorked.doubleValue,5.5);
 console.log('PASS: '+received.length+' raw synthetic REST documents across '+pages+' collection pages round-trip exactly, including typed nested values and document metadata.');
 console.log('Catalog/aliases are covered only by synthetic codec unit tests; original #577 rules do not include them.');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
