/** Fictional loopback Firestore records only. No real transition writer or auth. */
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const base='projects/demo-sa-primary-generation/databases/(default)/documents',owner='fixture-disposition-publication',root=base+'/users/'+owner;
const control=root+'/primaryControlV1/control',date='2027-01-01',intentId='intent-fictional-publication',sha=x=>x.repeat(64);
const rpath=g=>root+'/primaryGenerationsV1/'+g,ppath=op=>root+'/primaryDispositionManifestsV1/'+op,v2=root+'/primaryIntentReceiptsV2/'+intentId;
const wire=x=>typeof x==='string'?{stringValue:x}:typeof x==='number'?{integerValue:String(x)}:{mapValue:{fields:fields(x)}};
const fields=x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wire(v)]));
const controlFor=(g,hash)=>({active:g.generation,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:g.operation,revision:g.revision,hash,count:2});
const file=name=>pathToFileURL(path.resolve(__dirname,name+'.js')).href;
const service=name=>pathToFileURL(path.resolve(__dirname,'../../js/modules/services',name+'.js')).href;
async function request(suffix,body){
 const r=await fetch('http://'+host+'/v1/'+base+suffix,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 assert.equal(r.status,200);return r.json();
}
const write=(name,data,transform=false)=>({update:{name,fields:fields(data)},...(transform?{updateTransforms:[{fieldPath:'committedAt',setToServerValue:'REQUEST_TIME'}],currentDocument:{exists:false}}:{})});
const batch=(documents,readTime)=>request(':batchGet',{documents,...(readTime?{readTime}:{})});
const norm=t=>{const m=/^(.*?)(?:\.(\d+))?Z$/.exec(t);assert(m);return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';};
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(service('PrimaryCanonicalAttendanceIntent'));
 const {buildDispositionManifestForFixture:build}=await import(file('disposition-manifest-fixture'));
 const {inspectV2DispositionChainForFixture:inspect}=await import(file('v2-disposition-chain-fixture'));
 const a={generation:'g-a',revision:1,operation:'op-a'};
 await request(':commit',{writes:[write(control,controlFor(a,sha('a'))),write(rpath(a.generation),a)]});
 const [anchor]=await batch([control]),originalReadTime=anchor.readTime,[originalReservation]=await batch([rpath(a.generation)],originalReadTime);
 a.reservationVersion=originalReservation.found.createTime;
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:100,originalKind:'daily',
 primaryIntent:{protocol:1,state:'bound',intentId,ownerUid:owner,ownerRevision:'fixture-owner',datasetRevision:'fixture-data',generation:a.generation,activeKind:'replace',
 receiptDigest:sha('b'),controlHash:sha('a'),controlRevision:1,controlCount:2},
 originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:'fixture-worksite',defaultProjectId:'fixture-worksite'},ts:100,status:'pending',
 records:{['emp-'+date]:{employeeId:'emp',date,projectId:'fixture-worksite',present:true,hoursWorked:8,overtimeHours:0,updatedAt:100}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:owner});assert.equal(prepared.ok,true);
 await request(':commit',{writes:[write(v2,{protocol:'primary-attendance-receipt-v2',effectVersion:1,intentId,kind:'daily',date,projectId:'fixture-worksite',
 generation:a.generation,revision:1,operation:a.operation,payloadDigest:prepared.digest,effectDigest:sha('c'),targetedCount:1,
 outcome:{received:1,changed:1,keptRemote:0,added:0,untouched:0}},true)]});
 const [originalV2]=await batch([v2]),receiptVersion=originalV2.found.createTime;
 const transitionProofs=[];
 async function transition(from,to,targetHash){
  const [freeze]=await batch([control]); // known fictional freeze instant, not a real freeze implementation
  await request(':commit',{writes:[write(rpath(to.generation),to)]});
  const [reservation]=await batch([rpath(to.generation)]);to.reservationVersion=reservation.found.createTime;
  const header={root,ownerUid:owner,from,to,freezeAt:freeze.readTime,pinnedAt:reservation.readTime,sealedAt:reservation.readTime,sourceDigest:sha('d'),targetDigest:targetHash};
  const entries=[{intentId,payloadDigest:prepared.digest,originalReceiptVersion:receiptVersion,sourceEffectDigest:sha('c'),targetEffectDigest:sha('c'),kind:'retained',resolutionId:null}];
  const manifest=await build({header,entries,requestedIntentId:intentId});assert.equal(manifest.ok,true,JSON.stringify(manifest));
  const publication={protocol:'fixture-disposition-publication-v1',ownerUid:owner,generation:to.generation,revision:to.revision,operation:to.operation,
   headerDigest:manifest.headerDigest,manifestDigest:manifest.manifestDigest,count:manifest.count};
  // Fictional publication records: no server authorization or actual
  // transition implementation. Root known before the commit; server
  // supplies timestamp/physical version atomically with fictional control.
  await request(':commit',{writes:[write(control,controlFor(to,targetHash)),write(ppath(to.operation),publication,true)]});
  const [c,p]=await batch([control,ppath(to.operation)]); // order not guaranteed below, identify by name
  const found=[c,p].map(x=>x.found);
  const cdoc=found.find(x=>x.name===control),pdoc=found.find(x=>x.name===ppath(to.operation));
  assert.equal(norm(cdoc.updateTime),norm(pdoc.updateTime));
  transitionProofs.push({header,publicationName:ppath(to.operation),proof:manifest.proof});
  return publication;
 }
 const b={generation:'g-b',revision:2,operation:'op-b'},c={generation:'g-c',revision:3,operation:'op-c'};
 await transition(a,b,sha('e'));await transition(b,c,sha('f'));
 async function options(){
  const [clock]=await batch([control]),names=[v2,control,rpath(a.generation),rpath(c.generation),...transitionProofs.map(x=>x.publicationName)];
  const raw=await batch(names,clock.readTime),by=new Map(raw.map(x=>[x.found?.name??x.missing,x]));
  return {receiptOptions:{row,expectedRoot:root,expectedOwnerUid:owner,expectedOperation:a.operation,expectedReservationVersion:a.reservationVersion,
    originalReadTime,expectedEffectDigest:sha('c'),observations:[v2,control,rpath(a.generation)].map(n=>by.get(n))},
    currentReservation:by.get(rpath(c.generation)),transitionProofs:transitionProofs.map(t=>({header:t.header,publicationObservation:by.get(t.publicationName),proof:t.proof}))};
 }
 const opts=await options(),verified=await inspect(opts);assert.equal(verified.status,'retained-candidate',JSON.stringify(verified));assert.equal(verified.inclusionAuthorized,false);
 for(const t of opts.transitionProofs)assert(norm(t.header.sealedAt)<norm(t.publicationObservation.found.updateTime));
 console.log('PASS hypothetical roots sealed before actual emulator commits; two immutable publication records and final control share physical version, pinned read produces retained candidate only.');
 const original=opts.transitionProofs[0].publicationObservation.found;
 // Deliberately contradictory emulator-only rewrite of identical content.
 await request(':commit',{writes:[{update:{name:original.name,fields:original.fields}}]});
 const afterNoop=await options(),pAfter=afterNoop.transitionProofs[0].publicationObservation.found;
 const noop=await inspect(afterNoop);
 // Firestore may optimize an identical write to a genuine no-op. Do not
 // claim the physical version changed unless the observed version says so.
 assert.equal(noop.status,norm(pAfter.updateTime)===norm(original.updateTime)?'retained-candidate':'unknown-needs-review');
 await request(':commit',{writes:[{update:{name:original.name,fields:{...original.fields,manifestDigest:{stringValue:sha('0')}}}}]});
 await request(':commit',{writes:[{update:{name:original.name,fields:original.fields}}]});
 const rewritten=await options();assert.notEqual(norm(rewritten.transitionProofs[0].publicationObservation.found.updateTime),norm(original.updateTime));
 const held=await inspect(rewritten);assert.equal(held.status,'unknown-needs-review');assert.equal(held.retirementAuthorized,false);
 console.log('PASS genuine no-op stays unchanged if provider preserves version; actual change and restore of identical historical fields is held by changed physical version.');
})().catch(e=>{console.error(e.stack);process.exitCode=1});
