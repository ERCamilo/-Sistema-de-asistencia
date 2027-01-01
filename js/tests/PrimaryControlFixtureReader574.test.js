import {createPrimaryControlFixtureReader,observePrimaryIntentFixture} from 'actual/services/PrimaryControlFixtureReader.js';
const root='projects/demo-sa-primary-generation/databases/(default)/documents/users/fixture/primaryLabControl/control';
const time='2026-12-21T12:34:56.123456Z',hash='b'.repeat(64),receiptDigest='a'.repeat(64);
const control={active:'g-one',activeKind:'replace',phase:'idle',result:'committed',target:'',kind:'replace',operation:'op-one',revision:1,count:1,hash};
const fields=Object.fromEntries(Object.entries(control).map(([k,v])=>[k,typeof v==='string'?{stringValue:v}:{integerValue:String(v)}]));
const document={name:root,fields,createTime:time,updateTime:time};
const binding={verified:true,ownerUid:'fixture',ownerRevision:'owner-r1',datasetRevision:'dataset-r1',generation:'g-one',activeKind:'replace',receiptDigest,controlHash:hash,controlRevision:1,controlCount:1};
const row={ownerUid:'fixture',kind:'daily',primaryIntent:{...binding,protocol:1,state:'bound',intentId:'intent-old'}};
let current,request,reader;
beforeEach(()=>{
 current=true;request=jest.fn(async()=>({status:200,server:true,body:document}));
 reader=createPrimaryControlFixtureReader({projectId:'demo-sa-primary-generation',uid:'fixture',request,isCurrent:()=>current});
});
test('requests exact fixture document and validates raw server identity/types',async()=>{
 expect(await reader()).toEqual({ownerUid:'fixture',fromCache:false,exists:true,data:control});
 expect(request).toHaveBeenCalledWith({name:root});
});
test('verified missing document is distinct from errors or cached absence',async()=>{
 request.mockResolvedValueOnce({status:404,server:true,body:{error:{code:404,status:'NOT_FOUND'}}});
 expect(await reader()).toEqual({ownerUid:'fixture',fromCache:false,exists:false,data:null});
 for(const response of [
  {status:403,server:true,body:{error:{code:403,status:'PERMISSION_DENIED'}}},
  {status:404,server:false,body:{error:{code:404,status:'NOT_FOUND'}}},
  {status:404,server:true,body:{}},
  {status:200,server:false,body:document}
 ]){request.mockResolvedValueOnce(response);await expect(reader()).rejects.toThrow();}
});
test.each([
 {...document,name:root.replace('/fixture/','/other/')},
 {...document,createTime:'not-time'},
 {...document,fields:{...fields,count:{integerValue:'9007199254740993'}}},
 {...document,fields:{...fields,count:{integerValue:'01'}}},
 {...document,fields:{...fields,active:{stringValue:'g-one',integerValue:'1'}}},
 {...document,fields:{...fields,extra:{stringValue:'unexpected'}}}
])('unverified or malformed control does not become ready',async body=>{
 request.mockResolvedValueOnce({status:200,server:true,body});
 await expect(reader()).rejects.toThrow();
});
test('fixture project/uid and current context checked before requests',async()=>{
 expect(()=>createPrimaryControlFixtureReader({projectId:'real-project',uid:'fixture',request,isCurrent:()=>true})).toThrow();
 expect(()=>createPrimaryControlFixtureReader({projectId:'demo-sa-primary-generation',uid:'../other',request,isCurrent:()=>true})).toThrow();
 current=false;await expect(reader()).rejects.toThrow();expect(request).not.toHaveBeenCalled();
});
test('observation reads binding before and after actual control read; change during response requires review',async()=>{
 let value=binding,complete;
 request.mockImplementationOnce(()=>new Promise(r=>complete=r));
 const readBinding=jest.fn(async()=>value);
 const flight=observePrimaryIntentFixture({row,readBinding,readControl:reader,isCurrent:()=>current});
 await Promise.resolve();await Promise.resolve();
 value={...binding,datasetRevision:'changed'};
 complete({status:200,server:true,body:document});
 expect(await flight).toEqual({matches:false,reason:'local-binding-changed'});
 expect(readBinding).toHaveBeenCalledTimes(2);
});
test('matching snapshot is observation only; original row remains unchanged with changed server manifest',async()=>{
 const before=JSON.stringify(row);
 const args={row,readBinding:async()=>binding,readControl:reader,isCurrent:()=>current};
 expect(await observePrimaryIntentFixture(args)).toEqual({matches:true,reason:'original-generation-matches'});
 request.mockResolvedValueOnce({status:200,server:true,body:{...document,fields:{...fields,revision:{integerValue:'2'}}}});
 expect((await observePrimaryIntentFixture(args)).matches).toBe(false);
 expect(JSON.stringify(row)).toBe(before);
});
test('context lost or unavailable binding fails closed and never reads control for absent binding',async()=>{
 const args={row,readBinding:async()=>undefined,readControl:reader,isCurrent:()=>current};
 expect((await observePrimaryIntentFixture(args)).matches).toBe(false);
 expect(request).not.toHaveBeenCalled();
 current=false;
 expect((await observePrimaryIntentFixture({...args,readBinding:async()=>binding})).matches).toBe(false);
});
test('a contradictory 404 with document content cannot be verified absence',async()=>{
 request.mockResolvedValueOnce({status:404,server:true,body:{error:{code:404,status:'NOT_FOUND'},...document}});
 await expect(reader()).rejects.toThrow();
});
test('unresolved transport is bounded and cannot complete later',async()=>{
 const slow=createPrimaryControlFixtureReader({projectId:'demo-sa-primary-generation',uid:'fixture',request:()=>new Promise(()=>{}),isCurrent:()=>true,timeoutMs:20});
 await expect(slow()).rejects.toThrow('control-timeout');
},1000);
