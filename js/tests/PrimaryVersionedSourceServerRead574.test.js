import {TextEncoder,TextDecoder} from 'node:util';
import {ReadableStream} from 'node:stream/web';
import {readAndProjectVersionedPrimarySourceFromServer} from 'actual/services/PrimaryVersionedSourceServerRead.js';
if(!globalThis.TextDecoder)globalThis.TextDecoder=TextDecoder;
const projectId='demo-sa',uid='fixture',db='projects/demo-sa/databases/(default)',account=db+'/documents/users/'+uid,
 g='g-first',root=account+'/primaryGenerationsV1/'+g,clock=account+'/primaryControlV1/control',date='2026-12-21',
 time='2027-01-01T12:34:56.123456Z',when='2027-01-01T12:30:56.123000Z',intent='intent-day',receipt=account+'/primaryIntentReceiptsV1/'+intent,
 origin='https://firestore.googleapis.com/v1/',digest='a'.repeat(64);
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),m=fields=>({mapValue:{fields}}),t=timestampValue=>({timestampValue});
const doc=(name,fields)=>({name,fields,createTime:when,updateTime:when});
const control={active:s(g),activeKind:s('replace'),target:s(''),operation:s('op-first'),revision:i(1),kind:s('replace'),phase:s('idle'),hash:s('b'.repeat(64)),count:i(2),result:s('committed')};
function response(rows,{chunkSize=11,contentLength=null,status=200,redirected=false,bytes=null,cancel=()=>{}}={}){
 const encoded=bytes??new TextEncoder().encode(JSON.stringify(rows));let offset=0;
 const body=new ReadableStream({pull(controller){
  if(offset>=encoded.length){controller.close();return;}
  const end=Math.min(encoded.length,offset+chunkSize);controller.enqueue(new Uint8Array(encoded.slice(offset,end)));offset=end;
 },cancel});
 return {status,ok:status===200,redirected,headers:{get:()=>contentLength},body,json:jest.fn(()=>{throw Error('unbounded parser called');})};
}
function fixture(){
 let current=true,actualUser;const user={uid,getIdToken:jest.fn(async()=> 'synthetic-only-token')};actualUser=user;
 const map=new Map([
  [clock,doc(clock,control)],[root,doc(root,{generation:s(g),revision:i(1),operation:s('op-first')})],
  [root+'/employees/e1',doc(root+'/employees/e1',{id:s('e1'),name:s('Niño'),number:s('005'),projectId:s('p1')})],
  [root+'/positions/p',doc(root+'/positions/p',{id:s('p'),name:s('Puesto'),projectId:s('p1')})],
  [root+'/leaders/l',doc(root+'/leaders/l',{id:s('l'),name:s('Líder'),projectId:s('p1')})],
  [root+'/data/current',doc(root+'/data/current',{schemaVersion:i(4)})],
  [root+'/data/settings',doc(root+'/data/settings',{settings:m({schemaVersion:i(4)})})],
  [root+'/projectsV1/p1',doc(root+'/projectsV1/p1',{id:s('p1'),name:s('Obra'),status:s('active')})],
  [root+'/projectRegistryV1/default',doc(root+'/projectRegistryV1/default',{canonicalProjectId:s('p1')})],
  [root+'/attendance/'+date,doc(root+'/attendance/'+date,{date:s(date),records:m({['e1-'+date]:m({employeeId:s('e1'),date:s(date),projectId:s('p1'),hoursWorked:i(8)})}),
    deviceId:s('fixture'),updatedAt:t(when),_primaryIntent:m({intentId:s(intent),generation:s(g),revision:i(1),operation:s('op-first'),payloadDigest:s(digest)})})],
  [receipt,doc(receipt,{intentId:s(intent),kind:s('daily'),date:s(date),generation:s(g),revision:i(1),operation:s('op-first'),payloadDigest:s(digest),committedAt:t(when)})]
 ]);
 const replies=[];
 const fetcher=jest.fn(async(url,opts)=>{
  const path=url.slice(origin.length),body=JSON.parse(opts.body);
  let rows;
  if(path===db+'/documents:batchGet')rows=body.documents.map(n=>map.has(n)?{found:map.get(n),readTime:time}:{missing:n,readTime:time});
  else{
   if(path!==root+':runQuery')throw Error('wrong path');
   const q=body.structuredQuery,prefix=root+'/'+q.from[0].collectionId+'/',cursor=q.startAt?.values?.[0]?.referenceValue??'';
   rows=[...map.values()].filter(d=>d.name.startsWith(prefix)&&d.name>cursor).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,q.limit).map(document=>({document,readTime:time}));
   if(!rows.length)rows=[{readTime:time}];
  }
  const r=response(rows);replies.push(r);return r;
 });
 return {user,map,fetcher,replies,getUser:()=>actualUser,isCurrent:()=>current,stop:()=>{current=false;},switchUser:()=>{actualUser={...user};}};
}
const run=(f,extra={})=>readAndProjectVersionedPrimarySourceFromServer({projectId,uid,getUser:f.getUser,isCurrent:f.isCurrent,fetcher:f.fetcher,pageSize:1,...extra});
test('one unpinned clock then all fixed same-time reads, real byte chunks with multibyte names, no generic JSON parser or writes',async()=>{
 const f=fixture(),out=await run(f);
 expect(out).toMatchObject({writeAuthorized:false,adoptionAuthorized:false,records:{employees:[{name:'Niño'}],attendance:[{hoursWorked:8}]},
  transportEvidence:{projectId,ownerUid:uid,readTime:time,requests:f.fetcher.mock.calls.length,wireBytes:expect.any(Number)}});
 expect(out.transportEvidence.wireBytes).toBeGreaterThan(0);
 const calls=f.fetcher.mock.calls,first=JSON.parse(calls[0][1].body);
 expect(calls[0][0]).toBe(origin+db+'/documents:batchGet');expect(first).toEqual({documents:[clock]});
 for(const [url,opts] of calls.slice(1)){
  expect(JSON.parse(opts.body).readTime).toBe(time);
  expect([origin+db+'/documents:batchGet',origin+root+':runQuery']).toContain(url);
  expect(opts).toMatchObject({method:'POST',cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',headers:{Authorization:'Bearer synthetic-only-token'}});
 }
 expect(calls.some(([,opts])=>JSON.parse(opts.body).documents?.includes(receipt))).toBe(true);
 expect(f.replies.every(r=>r.json.mock.calls.length===0)).toBe(true);expect(Object.isFrozen(out.transportEvidence)).toBe(true);
});
test('wrong user object before token completes stops all fetches',async()=>{
 const f=fixture();f.user.getIdToken.mockImplementation(async()=>{f.switchUser();return 'synthetic-only-token';});
 await expect(run(f)).rejects.toMatchObject({code:'versioned-source-context-changed'});expect(f.fetcher).not.toHaveBeenCalled();
});
test('context change after fetch stops before other reads, even same UID',async()=>{
 const f=fixture(),original=f.fetcher.getMockImplementation();
 f.fetcher.mockImplementation(async(...args)=>{const r=await original(...args);f.switchUser();return r;});
 await expect(run(f)).rejects.toMatchObject({code:'versioned-source-context-changed'});expect(f.fetcher).toHaveBeenCalledTimes(1);
});
test.each([
 ()=>response([{readTime:time}],{status:403}),
 ()=>response([{readTime:time}],{redirected:true}),
 ()=>({...response([]),body:null}),
 ()=>response([]),
 ()=>response(undefined,{bytes:new Uint8Array([0xff,0xfe])}),
 ()=>response(undefined,{bytes:new Uint8Array([123,110])})
])('unverified response or malformed byte stream does not continue %#',async bad=>{
 const f=fixture();f.fetcher.mockImplementationOnce(async()=>bad());
 await expect(run(f)).rejects.toThrow();expect(f.fetcher).toHaveBeenCalledTimes(1);
});
test('wire limit rejects oversized body before parsing, including missing length and cumulative later responses',async()=>{
 const f=fixture();await expect(run(f,{maxWireBytes:80})).rejects.toMatchObject({code:'versioned-source-wire-budget'});
 expect(f.fetcher).toHaveBeenCalledTimes(1);expect(f.replies[0].json).not.toHaveBeenCalled();
 const another=fixture();await expect(run(another,{maxWireBytes:1000})).rejects.toMatchObject({code:'versioned-source-wire-budget'});
 expect(another.fetcher.mock.calls.length).toBeGreaterThan(1);expect(another.replies.every(r=>r.json.mock.calls.length===0)).toBe(true);
});
test('advertised length over budget rejected before accessing stream reader',async()=>{
 const f=fixture(),r=response([{readTime:time}],{contentLength:'99999'}),spy=jest.spyOn(r.body,'getReader');
 f.fetcher.mockResolvedValueOnce(r);
 await expect(run(f,{maxWireBytes:500})).rejects.toMatchObject({code:'versioned-source-wire-budget'});expect(spy).not.toHaveBeenCalled();
});
test('token timeout stops late token from triggering any request',async()=>{
 const f=fixture();let resolve;
 f.user.getIdToken.mockImplementation(()=>new Promise(r=>{resolve=r;}));
 await expect(run(f,{timeoutMs:20,overallTimeoutMs:1000})).rejects.toMatchObject({code:'versioned-source-request-timeout'});
 resolve('synthetic-only-token');await Promise.resolve();await Promise.resolve();expect(f.fetcher).not.toHaveBeenCalled();
});
test('stalled stream is cancelled and requested only once',async()=>{
 const f=fixture(),cancel=jest.fn(),body=new ReadableStream({pull(){return new Promise(()=>{});},cancel});
 f.fetcher.mockResolvedValueOnce({status:200,ok:true,redirected:false,headers:{get:()=>null},body});
 await expect(run(f,{timeoutMs:30,overallTimeoutMs:1000})).rejects.toMatchObject({code:'versioned-source-request-timeout'});
 expect(f.fetcher).toHaveBeenCalledTimes(1);await Promise.resolve();expect(cancel).toHaveBeenCalled();
});
test('overall deadline bounds all stages, even when token request timeout is longer',async()=>{
 const f=fixture();f.user.getIdToken.mockImplementation(()=>new Promise(()=>{}));
 await expect(run(f,{timeoutMs:1000,overallTimeoutMs:20})).rejects.toMatchObject({code:'versioned-source-overall-timeout'});
 expect(f.fetcher).not.toHaveBeenCalled();
});
test('pinned control with manipulated same-time hash is held before projection/receipt request',async()=>{
 const f=fixture(),original=f.fetcher.getMockImplementation();
 f.fetcher.mockImplementation(async(url,opts)=>{
   const b=JSON.parse(opts.body);
   if(b.documents?.[0]===clock&&b.readTime)return response([{found:doc(clock,{...control,hash:s('c'.repeat(64))}),readTime:time}]);
   return original(url,opts);
 });
 await expect(run(f)).rejects.toMatchObject({code:'versioned-source-control-review'});
 expect(f.fetcher.mock.calls.some(([,opts])=>JSON.parse(opts.body).documents?.includes(receipt))).toBe(false);
});
test('explicit missing control, invalid options or private provider failure never fall back or leak credentials',async()=>{
 const f=fixture();f.map.delete(clock);await expect(run(f)).rejects.toMatchObject({code:'versioned-source-control-review'});expect(f.fetcher).toHaveBeenCalledTimes(1);
 const another=fixture();await expect(run(another,{projectId:'bad/path'})).rejects.toThrow();expect(another.fetcher).not.toHaveBeenCalled();
 const third=fixture();third.fetcher.mockRejectedValueOnce(Error('secret token synthetic'));await expect(run(third)).rejects.not.toThrow('secret token');
});

test('many tiny chunks are bounded separately from byte size; empty nonterminal chunks cannot stall the parser',async()=>{
 const f=fixture();await expect(run(f,{maxWireChunks:2})).rejects.toMatchObject({code:'versioned-source-wire-budget'});expect(f.fetcher).toHaveBeenCalledTimes(1);
 const another=fixture(),body=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(0));controller.close();}});
 another.fetcher.mockResolvedValueOnce({status:200,ok:true,redirected:false,headers:{get:()=>null},body});
 await expect(run(another)).rejects.toMatchObject({code:'versioned-source-invalid-response'});expect(another.fetcher).toHaveBeenCalledTimes(1);
});
