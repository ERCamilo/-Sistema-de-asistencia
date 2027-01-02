/** Bounded persistence of a synthetic immutable manifest only; no active pointer or data migration. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const base='projects/demo-sa-primary-generation/databases/(default)/documents';
const n=Number(process.argv[2]);assert([95,560].includes(n));
const root=base+'/users/fixture-manifest-volume-'+n,g='g-volume',op='op-volume',target=root+'/primaryGenerationsV1/'+g;
const manifestRoot=root+'/primaryMigrationManifestsV1/'+op;
const when='2027-01-01T12:00:00.123000Z',at='2027-01-01T12:01:00.123456Z';
const coverage={employees:0,positions:0,leaders:0,attendance:0,projectsV1:0,projectAliasesV1:0,'data/current':0,'data/settings':0,'projectRegistryV1/default':0},docs=[];
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}});
const put=(p,fields)=>{coverage[p in coverage?p:p.split('/')[0]]++;docs.push({name:root+'/'+p,fields,createTime:when,updateTime:when});};
put('data/current',{schemaVersion:i(4)});put('data/settings',{settings:m({schemaVersion:i(4),businessName:s('Obra simulada')})});
put('projectsV1/p1',{id:s('p1'),name:s('Obra simulada'),status:s('active')});put('projectRegistryV1/default',{canonicalProjectId:s('p1')});
for(let j=1;j<=25;j++)put('positions/p'+j,{id:s('p'+j),name:s('Puesto '+j),projectId:s('p1'),hourlyRate:i(12)});
for(let j=1;j<=8;j++)put('leaders/l'+j,{id:s('l'+j),name:s('Líder '+j),projectId:s('p1')});
for(let j=1;j<=n;j++)put('employees/e'+j,{id:s('e'+j),name:s('Empleado ficticio '+j),projectId:s('p1'),number:s(String(j)),positions:a([s('p'+(j%25+1))]),loans:a(j%9===0?[m({id:s('loan-'+j),amount:i(1000),payments:a([m({amount:i(100)})])})]:[])});
for(let d=1;d<=31;d++){
 const day='2026-12-'+String(d).padStart(2,'0'),rows={};
 for(let j=1;j<=n;j++)rows['e'+j+'-'+day]=m({employeeId:s('e'+j),date:s(day),projectId:s('p1'),selectedPosition:s('p'+(j%25+1)),hoursWorked:i(8),overtimeHours:i(d%3===0?1:0),present:{booleanValue:true},updatedAt:i(100),notes:s(d%7===0?'Observación ficticia, nómina 🙂':''),noteUpdatedAt:i(100)});
 put('attendance/'+day,{date:s(day),records:m(rows),deviceId:s('fixture-tab'),updatedAt:{timestampValue:when}});
}
const mod=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
const expectedName=x=>x===manifestRoot||new RegExp('^'+manifestRoot.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'/chunks/[0-9]{4}$').test(x);
let writes=0,reads=0;
async function request(endpoint,body){
 if(endpoint===':commit')assert(body.writes.length===1&&expectedName(body.writes[0].update.name));else if(endpoint===':batchGet')assert(body.documents.length===1&&expectedName(body.documents[0]));else throw Error('unexpected fixture action');
 const r=await fetch('http://'+host+'/v1/'+base+endpoint,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},redirect:'error',body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const result=await r.json();assert.equal(r.status,200,JSON.stringify(result));return result;
}
async function persist(name,fields){
 await request(':commit',{writes:[{update:{name,fields},currentDocument:{exists:false}}]});writes++;
}
async function read(name){
 const r=await request(':batchGet',{documents:[name]});assert.equal(r.length,1);assert.equal(r[0].found?.name,name);reads++;return r[0].found.fields;
}
(async()=>{
 const {encodePrimarySourceDocuments}=await import(mod('PrimarySourceDocumentCodec'));
 const {createInitialPrimaryMigrationManifest}=await import(mod('PrimaryInitialMigrationManifest'));
 const {partitionPrimaryMigrationManifest,reconstructPrimaryMigrationManifest}=await import(mod('PrimaryMigrationManifestChunks'));
 const source={root,readTime:at,count:docs.length,coverage,encoded:encodePrimarySourceDocuments(docs,{root})};
 const start=performance.now();
 const manifest=await createInitialPrimaryMigrationManifest({source,accountRoot:root,generation:g,operation:op,revision:1,
 control:{document:root+'/primaryControlV1/control',readTime:at,exists:true,data:{active:'legacy',activeKind:'legacy',target:g,operation:op,revision:1,kind:'replace',phase:'staging',hash:'',count:0,result:'pending'}},
 reservation:{document:target,readTime:at,generation:g,operation:op,revision:1,createTime:when,updateTime:when}});
 const prepared=await partitionPrimaryMigrationManifest(manifest);
 const indexCanonical=JSON.stringify(prepared.index),indexDigest=prepared.indexDigest;
 await persist(manifestRoot,{index:s(indexCanonical),digest:s(indexDigest)});
 const chunkName=j=>manifestRoot+'/chunks/'+String(j).padStart(4,'0');
 for(const c of prepared.chunks)await persist(chunkName(c.index),{index:i(c.index),data:s(c.data)});
 const persistedIndex=await read(manifestRoot),chunks=[];
 assert.equal(persistedIndex.digest.stringValue,indexDigest);assert.equal(persistedIndex.index.stringValue,indexCanonical);
 for(let j=0;j<prepared.chunks.length;j++){
  const row=await read(chunkName(j));assert.equal(row.index.integerValue,String(j));chunks.push({index:j,data:row.data.stringValue});
 }
 const recovered=await reconstructPrimaryMigrationManifest({index:JSON.parse(persistedIndex.index.stringValue),chunks,expectedIndexDigest:indexDigest});
 assert.deepEqual(recovered.manifest,manifest);assert.equal(recovered.publicationAuthorized,false);
 console.log(JSON.stringify({employees:n,days:31,attendance:n*31,documents:docs.length,typedSourceBytes:Buffer.byteLength(source.encoded),intendedBytes:prepared.index.totalBytes,
  chunks:prepared.chunks.length,maxEncodedChunkBytes:Math.max(...prepared.chunks.map(c=>Buffer.byteLength(c.data))),indexBytes:Buffer.byteLength(indexCanonical),writes,reads,
  elapsedMs:Math.round(performance.now()-start),peakRssMiB:Math.round(process.resourceUsage().maxRSS/1024),exact:true,publicationAuthorized:false}));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
