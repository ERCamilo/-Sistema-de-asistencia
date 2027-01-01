// Firestore REST, emulator only, no credentials or production access.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const project = 'demo-sa-primary-generation';
const host = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host || '', /^127\.0\.0\.1:9187$/);
const base = 'projects/'+project+'/databases/(default)/documents';
const url = 'http://'+host+'/v1/'+base;
const account = 'lab-a', other = 'lab-b';
const token = uid => {
  const now = Math.floor(Date.now()/1000);
  const enc = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  return enc({alg:'none',typ:'JWT'})+'.'+enc({sub:uid,user_id:uid,aud:project,iss:'https://securetoken.google.com/'+project,iat:now,exp:now+3600,firebase:{sign_in_provider:'custom'}})+'.';
};
const value = x => typeof x==='string'?{stringValue:x}:Number.isInteger(x)?{integerValue:String(x)}:typeof x==='boolean'?{booleanValue:x}:(()=>{throw Error('unsupported synthetic value')})();
const decode = d=>Object.fromEntries(Object.entries(d.fields||{}).map(([k,v])=>[k, v.stringValue??(v.integerValue!==undefined?Number(v.integerValue):v.booleanValue)]));
const doc = (path,fields,precondition) => ({update:{name:base+'/'+path,fields:Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,value(v)]))},...(precondition?{currentDocument:precondition}:{})});
const del = path => ({delete:base+'/'+path});
const partial=(p,fields)=>({...doc(p,fields),updateMask:{fieldPaths:Object.keys(fields)}});
const path = (uid,type,id)=>'users/'+uid+'/'+type+'/'+id;
const control = uid=>path(uid,'primaryLabControl','control');
const marker = (uid,g)=>path(uid,'primaryLabGenerations',g);
const dataPath = (uid,g,type,id)=>marker(uid,g)+'/'+type+'/'+id;
async function req(uid,suffix,method='GET',body) {
  const r=await fetch(url+suffix,{method,headers:{Authorization:'Bearer '+token(uid),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const result = await r.json();
  return {status:r.status,result};
}
async function commit(uid,writes,expected=200) {
  const r=await req(uid,':commit','POST',{writes});
  assert.equal(r.status,expected,JSON.stringify(r.result));
  return r.result;
}
async function read(uid,p,expected=200) {
  const r=await req(uid,'/'+p);
  assert.equal(r.status,expected,JSON.stringify(r.result));
  return expected===200?{data:decode(r.result),updateTime:r.result.updateTime}:r.result;
}
const beginState=(active,revision,target,operation,kind='replace',activeKind=active==='legacy'?'legacy':'replace')=>({active,activeKind,revision,target,operation,kind,phase:'staging',hash:'',count:0,result:''});
const reserve=(uid,state)=>doc(marker(uid,state.target),{operation:state.operation,revision:state.revision},{exists:false});
let tokenCounter=0;
const stageDoc=(uid,c,type,id,fields)=>doc(dataPath(uid,c.target,type,id),{...fields,_generation:c.target,_operation:c.operation,_intent:'stage',_writeToken:'stage-'+(++tokenCounter)});
const liveDoc=(uid,c,type,id,fields)=>doc(dataPath(uid,c.target,type,id),{...fields,_generation:c.target,_operation:c.operation,_intent:'live',_writeToken:'live-'+(++tokenCounter)});
const sealed=(c,hash,count)=>({...c,phase:'sealed',hash,count});
const finished=c=>({...c,phase:'idle',active:c.target,activeKind:c.kind,target:'',result:'committed'});
const aborted=c=>({...c,phase:'idle',target:'',result:'aborted'});
const types=['data','employees','positions','leaders','attendance'];
function hashRows(rows) {
  const identities=rows.map(([type,id])=>JSON.stringify([type,id]));
  assert.equal(new Set(identities).size,identities.length,'duplicate intended key');
  rows.sort((a,b)=>JSON.stringify(a.slice(0,2)).localeCompare(JSON.stringify(b.slice(0,2))));
  return {hash:createHash('sha256').update(JSON.stringify(rows)).digest('hex'),count:rows.length};
}
// This expectation is derived from the intended frozen synthetic payload, not
// from the staged data we later verify. Production source capture is pending.
function intendedManifest(writes) {
  return hashRows(writes.map(({update})=>{
    const [type,id]=update.name.split('/').slice(-2);
    return [type,id,Object.entries(decode(update)).sort(([a],[b])=>a.localeCompare(b))];
  }));
}
async function digest(uid,g) {
  const rows=[];
  for(const type of types) {
    if(type==='data') {
      for(const id of ['current','settings']) {
        const r=await req(uid,'/'+dataPath(uid,g,type,id));
        if(r.status===404) continue;
        assert.equal(r.status,200,JSON.stringify(r.result));
        rows.push([type,id,Object.entries(decode(r.result)).sort(([a],[b])=>a.localeCompare(b))]);
      }
      continue;
    }
    let pageToken='';
    do {
      const q='?pageSize=100'+(pageToken?'&pageToken='+encodeURIComponent(pageToken):'');
      const response=await req(uid,'/'+marker(uid,g)+'/'+type+q);
      assert.equal(response.status,200,JSON.stringify(response.result));
      for(const d of response.result.documents||[]) {
        const id=d.name.split('/').pop();
        const fields=decode(d);
        rows.push([type,id,Object.entries(fields).sort(([a],[b])=>a.localeCompare(b))]);
      }
      pageToken=response.result.nextPageToken||'';
    } while(pageToken);
  }
  return hashRows(rows);
}
async function verifyAndActivate(uid, expected) {
  const {data:current,updateTime}=await read(uid,control(uid));
  assert.deepEqual(current,expected);
  if(current.phase!=='sealed') throw Error('not sealed');
  const actual=await digest(uid,current.target);
  if(actual.hash!==current.hash||actual.count!==current.count) throw Error('sealed dataset does not match manifest');
  await commit(uid,[doc(control(uid),finished(current),{updateTime})]);
}
(async()=>{
  const legacyEmployee=path(account,'employees','e1'),legacyDay=path(account,'attendance','2026-12-30');
  await commit(account,[doc(legacyEmployee,{name:'Original',loan:250}),doc(legacyDay,{hours:8}),doc(path(account,'pettyCash','c1'),{amount:200})]);
  await commit(other,[doc(path(other,'employees','e1'),{name:'Other account'})]);
  await read(other,legacyEmployee,403);
  await commit(other,[doc(legacyEmployee,{name:'Cross account'})],403);
  console.log('PASS 1: ordinary legacy use and account isolation before opt-in');
  const c=beginState('legacy',1,'g-first','op-first');
  await commit(account,[doc(control(account),c,{exists:false})],403);
  await commit(account,[doc(control(account),c,{exists:false}),reserve(account,c),doc(legacyDay,{hours:0})],403);
  await commit(account,[doc(control(account),c,{exists:false}),reserve(account,c)]);
  await commit(account,[doc(legacyDay,{hours:0})],403);
  await commit(account,[del(legacyEmployee)],403);
  assert.equal((await read(account,legacyDay)).data.hours,8);
  const rival=beginState('legacy',2,'g-rival','op-rival');
  await commit(account,[doc(control(account),rival),reserve(account,rival)],403);
  await commit(other,[doc(control(account),rival),reserve(account,rival)],403);
  await commit(account,[doc(path(account,'pettyCash','c1'),{amount:250})]);
  console.log('PASS 2: atomic opt-in freezes primary legacy writes but not independent collections');
  const firstPayload=[stageDoc(account,c,'employees','e1',{name:'New',loan:250}),stageDoc(account,c,'attendance','2026-12-30',{hours:9})];
  await commit(account,firstPayload);
  await commit(account,[partial(dataPath(account,c.target,'attendance','2026-12-30'),{hours:0})],403);
  await commit(account,[doc(dataPath(account,c.target,'attendance','bad'),{hours:2,_generation:'g-wrong',_operation:c.operation,_intent:'stage',_writeToken:'stage-wronggen'})],403);
  await commit(account,[doc(dataPath(account,c.target,'attendance','bad'),{hours:2,_generation:c.target,_operation:'op-wrong',_intent:'stage',_writeToken:'stage-wrongop'})],403);
  const expected=intendedManifest(firstPayload);
  assert.deepEqual(await digest(account,c.target),expected);
  const s=sealed(c,expected.hash,expected.count);
  await commit(account,[doc(control(account),s)]);
  await commit(account,[stageDoc(account,c,'attendance','2026-12-30',{hours:0})],403);
  // Must be impossible to change the sealed generation in the very batch
  // that publishes its pointer, otherwise read-back is not a proof.
  await commit(account,[doc(control(account),finished(s)),stageDoc(account,c,'attendance','2026-12-30',{hours:0})],403);
  console.log('PASS 3: sealed generation cannot be altered during publication');
  await verifyAndActivate(account,s);
  assert.equal((await read(account,control(account))).data.active,c.target);
  assert.equal((await read(account,legacyDay)).data.hours,8);
  assert.equal((await read(account,dataPath(account,c.target,'attendance','2026-12-30'))).data.hours,9);
  await commit(account,[doc(legacyDay,{hours:0})],403);
  await commit(account,[del(control(account))],403);
  await commit(account,[liveDoc(account,c,'attendance','2026-12-30',{hours:10})]);
  // A delayed staging request must not be considered an ordinary live edit.
  await commit(account,[stageDoc(account,c,'attendance','2026-12-30',{hours:9})],403);
  assert.equal((await read(account,dataPath(account,c.target,'attendance','2026-12-30'))).data.hours,10);
  // Legacy-style partial payload without an explicit live-intent marker must
  // not inherit the current document's marker and be admitted.
  await commit(account,[partial(dataPath(account,c.target,'attendance','2026-12-30'),{hours:0})],403);
  await commit(account,[partial(dataPath(account,c.target,'attendance','2026-12-30'),{hours:0,_writeToken:'stage-latepartial'})],403);
  await commit(account,[partial(dataPath(account,c.target,'attendance','2026-12-30'),{hours:10,_writeToken:'live-partialok'})]);
  console.log('PASS 4: atomic pointer publication preserves previous legacy data and accepts current-generation writes');
  const next=beginState(c.target,2,'g-second','op-second');
  await commit(account,[doc(control(account),next),reserve(account,next)]);
  await commit(account,[stageDoc(account,c,'attendance','2026-12-30',{hours:0})],403);
  const intended=[stageDoc(account,next,'attendance','2026-12-30',{hours:7}),stageDoc(account,next,'employees','e1',{name:'Missing intended employee',loan:250})];
  await commit(account,[intended[0]]); // interrupted: the second intended row never arrived
  const missing=intendedManifest(intended);
  assert.equal((await digest(account,next.target)).count,1);
  const mismatch=sealed(next,missing.hash,missing.count);
  await commit(account,[doc(control(account),mismatch)]);
  await assert.rejects(verifyAndActivate(account,mismatch),/does not match/);
  assert.equal((await read(account,control(account))).data.active,c.target);
  await commit(account,[doc(control(account),aborted(mismatch))]);
  await commit(account,[doc(control(account),beginState(c.target,3,next.target,'op-reused')),reserve(account,{...next,revision:3,operation:'op-reused'})],403);
  console.log('PASS 5: missing intended row prevents activation; abort preserves prior generation; no ID reuse');
  const erase=beginState(c.target,3,'g-empty','op-empty','erase');
  await commit(account,[doc(control(account),erase),reserve(account,erase)]);
  await commit(account,[stageDoc(account,erase,'attendance','2026-12-30',{hours:0})],403);
  const zero=intendedManifest([]);
  assert.deepEqual(await digest(account,erase.target),zero);
  const es=sealed(erase,zero.hash,zero.count);
  await commit(account,[doc(control(account),es)]);
  await verifyAndActivate(account,es);
  assert.equal((await read(account,dataPath(account,c.target,'attendance','2026-12-30'))).data.hours,10);
  // Legacy-style partial payload without an explicit live-intent marker must
  // not inherit the current document's marker and be admitted.
  await commit(account,[partial(dataPath(account,c.target,'attendance','2026-12-30'),{hours:0})],403);
  await commit(account,[stageDoc(account,c,'attendance','2026-12-30',{hours:0})],403);
  // Erased active generation stays held until explicit verified rebuild.
  await commit(account,[liveDoc(account,erase,'attendance','2026-12-30',{hours:0})],403);
  const rebuild=beginState(erase.target,4,'g-rebuild','op-rebuild','replace','erase');
  await commit(account,[doc(control(account),rebuild),reserve(account,rebuild)]);
  await commit(account,[doc(control(account),{...aborted(rebuild),activeKind:'replace'})],403);
  await commit(account,[doc(control(account),aborted(rebuild))]);
  await commit(account,[liveDoc(account,erase,'attendance','2026-12-30',{hours:0})],403);
  assert.equal((await read(account,path(account,'pettyCash','c1'))).data.amount,250);
  assert.equal((await read(other,path(other,'employees','e1'))).data.name,'Other account');
  console.log('PASS 6: erase publishes an empty generation without deleting earlier data; hold survives abort');
  const restored=beginState(erase.target,5,'g-restored','op-restored','replace','erase');
  await commit(account,[doc(control(account),restored),reserve(account,restored)]);
  // Verify a multi-page collection and a batch, not only two tiny documents.
  const rows=Array.from({length:205},(_,i)=>stageDoc(account,restored,'attendance','day-'+String(i).padStart(3,'0'),{hours:i%11}));
  for(let i=0;i<rows.length;i+=100) await commit(account,rows.slice(i,i+100));
  const meta=[stageDoc(account,restored,'data','current',{schema:4}),stageDoc(account,restored,'data','settings',{workHours:8})];
  await commit(account,meta);
  const complete=intendedManifest([...rows,...meta]);
  assert.deepEqual(await digest(account,restored.target),complete);
  assert.equal(complete.count,207);
  const rs=sealed(restored,complete.hash,complete.count);
  await commit(account,[doc(control(account),rs)]);
  const frozen=await read(account,control(account));
  await verifyAndActivate(account,rs);
  // A second device's stale CAS cannot publish the previous receipt again.
  const stale=await req(account,':commit','POST',{writes:[doc(control(account),finished(rs),{updateTime:frozen.updateTime})]});
  assert.ok([400,403,409,412].includes(stale.status),JSON.stringify(stale));
  assert.equal((await read(account,control(account))).data.active,restored.target);
  await commit(account,[liveDoc(account,restored,'attendance','day-204',{hours:12})]);
  await commit(account,[liveDoc(account,c,'attendance','2026-12-30',{hours:0})],403);
  console.log('PASS 7: verified multi-page rebuild releases hold; stale CAS and old-generation writes rejected');
  // This is a known scope limitation, NOT a certification that financial
  // paths are safe with legacy clients. No production enablement is allowed.
  await commit(account,[doc(path(account,'payrollClosures','legacy-closure'),{synthetic:true})]);
  assert.equal((await read(account,path(account,'payrollClosures','legacy-closure'))).data.synthetic,true);
  console.log('BOUNDARY: independent legacy closure writes remain possible; production activation prohibited');
})().catch(e=>{console.error(e);process.exitCode=1});
