import {captureVersionedPrimarySourceAtSnapshot} from 'actual/services/PrimaryVersionedSourceCapture.js';
import {encodePrimarySourceDocuments,decodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {projectPrimarySource} from 'actual/services/PrimarySourceProjection.js';
const accountRoot='projects/demo-sa/databases/(default)/documents/users/fixture';
const generation='g-original',root=accountRoot+'/primaryGenerationsV1/'+generation;
const readTime='2026-12-21T12:34:56.123456Z',earlier='2026-12-21T12:30:56.123456Z';
const controlName=accountRoot+'/primaryControlV1/control';
const fields=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==='number'?{integerValue:String(v)}:{stringValue:v}]));
const control={active:generation,activeKind:'replace',target:'',operation:'op-original',revision:2,kind:'replace',phase:'idle',
 hash:'a'.repeat(64),count:2,result:'committed'};
const document=(name,data)=>({name,fields:data,createTime:earlier,updateTime:earlier});
const response=body=>({status:200,server:true,body});
function fixture(){
 let current=true;
 const map=new Map([
  [controlName,document(controlName,fields(control))],
  [root,document(root,fields({generation,revision:2,operation:'op-original'}))],
  [root+'/employees/1',document(root+'/employees/1',{name:{stringValue:'Uno'},large:{integerValue:'9007199254740993'}})],
  [root+'/employees/2',document(root+'/employees/2',{name:{stringValue:'Dos'}})],
  [root+'/positions/p1',document(root+'/positions/p1',{rate:{doubleValue:12.5}})],
  [root+'/attendance/2026-12-21',document(root+'/attendance/2026-12-21',{record:{mapValue:{fields:{time:{timestampValue:earlier}}}}})],
  [root+'/projectsV1/p1',document(root+'/projectsV1/p1',fields({id:'p1'}))],
  [root+'/projectRegistryV1/default',document(root+'/projectRegistryV1/default',fields({canonicalProjectId:'p1'}))],
  [root+'/data/settings',document(root+'/data/settings',fields({schemaVersion:4}))],
  [accountRoot+'/employees/legacy',document(accountRoot+'/employees/legacy',fields({name:'legacy'}))],
  [accountRoot+'/primaryGenerationsV1/g-other/employees/foreign',document(accountRoot+'/primaryGenerationsV1/g-other/employees/foreign',fields({name:'other'}))]
 ]);
 const request=jest.fn(async ({path,body})=>{
  if(path.endsWith(':batchGet'))return response(body.documents.map(name=>map.has(name)?{found:map.get(name),readTime}:{missing:name,readTime}));
  const query=body.structuredQuery,prefix=path.slice(0,-9)+'/'+query.from[0].collectionId+'/';
  // runQuery suffix includes the colon and eight characters.
  const cursor=query.startAt?.values?.[0]?.referenceValue??'';
  const rows=[...map.values()].filter(d=>d.name.startsWith(prefix)&&!d.name.slice(prefix.length).includes('/')&&d.name>cursor)
    .sort((a,b)=>a.name.localeCompare(b.name)).slice(0,query.limit).map(document=>({document,readTime}));
  return response(rows.length?rows:[{readTime}]);
 });
 return {map,request,isCurrent:()=>current,stop:()=>{current=false;}};
}
const capture=(f,extra={})=>captureVersionedPrimarySourceAtSnapshot({accountRoot,readTime,request:f.request,isCurrent:f.isCurrent,pageSize:1,...extra});
test('exclusive versioned root and exact server time, typed data kept without legacy or other generation fallback',async()=>{
 const f=fixture(),source=await capture(f);
 expect(source).toMatchObject({accountRoot,root,generation,readTime,sourceKind:'versioned',count:7,
  coverage:{employees:2,positions:1,leaders:0,attendance:1,projectsV1:1,projectAliasesV1:0,'data/current':0,'data/settings':1,'projectRegistryV1/default':1},
  writeAuthorized:false,adoptionAuthorized:false});
 expect(source.generationControl.data.count).toBe(2); // activation count differs from current mutable snapshot.
 expect(source.reservation).toMatchObject({document:root,generation,revision:2,operation:'op-original',readTime});
 const decoded=decodePrimarySourceDocuments(source.encoded,{root,generation});
 expect(decoded).toContainEqual(f.map.get(root+'/employees/1'));
 expect(decoded.every(d=>d.name.startsWith(root+'/'))).toBe(true);
 for(const [q] of f.request.mock.calls){
  expect(q.body.readTime).toBe(readTime);
  if(q.path.endsWith(':runQuery'))expect(q.path).toBe(root+':runQuery');
 }
 expect(Object.isFrozen(source)).toBe(true);expect(Object.isFrozen(source.reservation)).toBe(true);
 expect(()=>decodePrimarySourceDocuments(source.encoded,{root})).toThrow();
 expect(()=>projectPrimarySource(source,{root})).toThrow();
});
test('versioned codec uses separate envelope and root, never decoded as legacy or alternative generation',()=>{
 const f=fixture(),doc=f.map.get(root+'/employees/1'),encoded=encodePrimarySourceDocuments([doc],{root,generation});
 expect(JSON.parse(encoded)[0]).toBe(2);
 expect(()=>encodePrimarySourceDocuments([doc],{root})).toThrow();
 expect(()=>encodePrimarySourceDocuments([doc],{root,generation:'g-other'})).toThrow();
 expect(()=>encodePrimarySourceDocuments([f.map.get(accountRoot+'/employees/legacy')],{root,generation})).toThrow();
 expect(()=>decodePrimarySourceDocuments(encoded,{root:accountRoot,generation})).toThrow();
 expect(()=>decodePrimarySourceDocuments(encoded,{root,generation:'g-other'})).toThrow();
});
test.each([
 {...control,phase:'staging'},{...control,activeKind:'erase',kind:'erase'},{...control,result:'aborted'},
 {...control,active:'legacy'},{...control,target:'g-other'},{...control,hash:'not-hash'}
])('uncommitted or non-replacement source is never queried %#',async value=>{
 const f=fixture();f.map.set(controlName,document(controlName,fields(value)));
 await expect(capture(f)).rejects.toMatchObject({code:'versioned-control-review'});
 expect(f.request).toHaveBeenCalledTimes(1);
});
test('explicit absence of control is not versioned source and no legacy fallback',async()=>{
 const f=fixture();f.map.delete(controlName);
 await expect(capture(f)).rejects.toMatchObject({code:'versioned-control-review'});
 expect(f.request).toHaveBeenCalledTimes(1);
});
test.each([
 f=>f.map.delete(root),
 f=>f.map.set(root,document(root,fields({generation:'g-other',revision:2,operation:'op-original'}))),
 f=>f.map.set(root,document(root,fields({generation,revision:3,operation:'op-original'}))),
 f=>f.map.set(root,document(root,fields({generation,revision:2,operation:'op-other'}))),
 f=>f.map.set(root,document(root,fields({generation,revision:2,operation:'op-original',unrecognized:'yes'}))),
 f=>f.map.set(root,{...f.map.get(root),updateTime:'2026-12-21T12:34:57Z'})
])('missing, mismatched or later reservation blocks before any collection read %#',async change=>{
 const f=fixture();change(f);await expect(capture(f)).rejects.toThrow();expect(f.request).toHaveBeenCalledTimes(2);
});
test('reservation readTime must actually match, no current retry',async()=>{
 const f=fixture(),original=f.request.getMockImplementation();
 f.request.mockImplementation(async req=>req.body.documents?.[0]===root?response([{found:f.map.get(root),readTime:earlier}]):original(req));
 await expect(capture(f)).rejects.toThrow();expect(f.request).toHaveBeenCalledTimes(2);
});
test('every page and singleton must use exact returned historical time; mismatched cursor or other root fails',async()=>{
 const f=fixture(),original=f.request.getMockImplementation();
 f.request.mockImplementation(async q=>q.path.endsWith(':runQuery')?response([{document:f.map.get(accountRoot+'/employees/legacy'),readTime}]):original(q));
 await expect(capture(f)).rejects.toThrow();
 const another=fixture(),prev=another.request.getMockImplementation();
 another.request.mockImplementation(async q=>q.path.endsWith(':runQuery')?response([{document:another.map.get(root+'/employees/1'),readTime:earlier}]):prev(q));
 await expect(capture(another)).rejects.toThrow();
});
test('losing original account context during a page or reservation returns no partial proof',async()=>{
 const f=fixture(),original=f.request.getMockImplementation();
 f.request.mockImplementation(async q=>{const value=await original(q);if(q.path.endsWith(':runQuery'))f.stop();return value;});
 await expect(capture(f)).rejects.toThrow();
 const another=fixture(),prev=another.request.getMockImplementation();
 another.request.mockImplementation(async q=>{const value=await prev(q);if(q.body.documents?.[0]===root)another.stop();return value;});
 await expect(capture(another)).rejects.toThrow();
});
test('document and page budget never returns a partial source',async()=>{
 const f=fixture();await expect(capture(f,{maxDocuments:1})).rejects.toThrow();
 const another=fixture();await expect(capture(another,{maxPages:1})).rejects.toThrow();
});

test('invalid read budgets fail before a server request',async()=>{
 const f=fixture();await expect(capture(f,{pageSize:301})).rejects.toMatchObject({code:'versioned-source-budget-review'});
 expect(f.request).not.toHaveBeenCalled();
});
