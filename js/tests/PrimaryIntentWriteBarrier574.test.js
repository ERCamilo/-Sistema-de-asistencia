import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {PRIMARY_GENERATION_INTENT_KIND} from 'actual/services/PrimaryGenerationIntentKind.js';
if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
const OUTBOX='mainSyncOutbox';
let db,protectedKey,ordinaryKey;
const ordinary=(key,h=8)=>({...(key===undefined?{}:{key}),kind:'daily',status:'pending',dateKey:'2026-12-06',ts:123,records:{fixture:{hoursWorked:h}}});
async function rawPut(row){
 return new Promise((resolve,reject)=>{
   const tx=db.db.transaction([OUTBOX],'readwrite'),request=tx.objectStore(OUTBOX).put(row);
   tx.oncomplete=()=>resolve(request.result);tx.onabort=()=>reject(tx.error||Error('fixture abort'));
 });
}
beforeEach(async()=>{
 localStorage.clear();db=new IndexedDBService('primary-write-barrier-'+Math.random());await db.init();
 protectedKey=await rawPut({kind:PRIMARY_GENERATION_INTENT_KIND,status:'pending',ts:1,ownerUid:'fictional',
  originalKind:'daily',originalEntry:ordinary(undefined),primaryIntent:{state:'unverified',intentId:'intent-fixture'}});
 ordinaryKey=await db.update(OUTBOX,ordinary(undefined));
 await db.update('settings',{key:'fictional-setting',value:1});
});
afterEach(()=>{db.db.close();localStorage.clear();jest.restoreAllMocks();});
const before=()=>db.getAll(OUTBOX);
test('generic single update may not replace a protected queue row',async()=>{
 const original=await before();
 await expect(db.update(OUTBOX,ordinary(protectedKey,99))).rejects.toThrow();
 expect(await before()).toEqual(original);
});
test('a mixed generic batch update rolls back every write if one protected row would be replaced',async()=>{
 const original=await before();
 await expect(db.batchUpdate(OUTBOX,[ordinary(ordinaryKey,12),ordinary(protectedKey,99)])).rejects.toThrow();
 expect(await before()).toEqual(original);
});
test('a mixed generic batch delete rolls back every removal if one row is protected',async()=>{
 const original=await before();
 await expect(db.batchDelete(OUTBOX,[ordinaryKey,protectedKey])).rejects.toThrow();
 expect(await before()).toEqual(original);
});
test('atomic mutation may read a protected row but not edit or retire it',async()=>{
 const original=await before();
 expect(await db.atomicMutate(OUTBOX,protectedKey,row=>({write:false,value:row.primaryIntent.intentId}))).toBe('intent-fixture');
 await expect(db.atomicMutate(OUTBOX,protectedKey,row=>({write:false,remove:true,value:true}))).rejects.toThrow();
 await expect(db.atomicMutate(OUTBOX,protectedKey,row=>({write:true,value:{...row,status:'dead'}}))).rejects.toThrow();
 expect(await before()).toEqual(original);
});
test('atomic mutation cannot redirect its new key to a protected row',async()=>{
 const original=await before();
 await expect(db.atomicMutate(OUTBOX,ordinaryKey,row=>({write:true,value:{...row,key:protectedKey}}))).rejects.toThrow();
 expect(await before()).toEqual(original);
});
test('related record batches roll back primary changes and ordinary rows on protected collision',async()=>{
 const original=await before();
 await expect(db.atomicMutateWithBatches('settings','fictional-setting',row=>({write:true,value:{...row,value:2}}),
 [{storeName:OUTBOX,records:[ordinary(ordinaryKey,12),ordinary(protectedKey,99)]}])).rejects.toThrow();
 expect(await db.get('settings','fictional-setting')).toEqual({key:'fictional-setting',value:1});
 expect(await before()).toEqual(original);
});
test('ordinary updates and deletions still work when neighboring protected rows are untouched',async()=>{
 const old=await db.get(OUTBOX,protectedKey);
 expect(await db.update(OUTBOX,ordinary(ordinaryKey,9))).toBe(ordinaryKey);
 expect(await db.batchUpdate(OUTBOX,[ordinary(ordinaryKey,10)])).toBe(1);
 expect(await db.atomicMutate(OUTBOX,ordinaryKey,row=>({write:true,value:{...row,ts:456}}))).toMatchObject({ts:456});
 expect(await db.batchDelete(OUTBOX,[ordinaryKey])).toBe(1);
 expect(await db.get(OUTBOX,protectedKey)).toEqual(old);
 expect(await db.get(OUTBOX,ordinaryKey)).toBeUndefined();
});

test('generic APIs cannot insert a protected marker or an unadmitted wrapper',async()=>{
 const original=await before();
 const flagged={...ordinary(undefined),primaryIntent:{fixture:true}};
 await expect(db.update(OUTBOX,flagged)).rejects.toMatchObject({code:'primary-intent-write-protected'});
 await expect(db.batchUpdate(OUTBOX,[ordinary(ordinaryKey,11),flagged])).rejects.toThrow();
 await expect(db.atomicMutate(OUTBOX,ordinaryKey,row=>({write:true,value:{...row,primaryIntent:{fixture:true}}}))).rejects.toThrow();
 await expect(db.coalesceMainQueue(PRIMARY_GENERATION_INTENT_KIND,()=>({entry:{
  kind:PRIMARY_GENERATION_INTENT_KIND,status:'pending',ts:1,primaryIntent:{fixture:true}
 },remove:[]}))).rejects.toThrow();
 expect(await before()).toEqual(original);
});
test('generic atomic primary batch cannot change protected record or its unrelated companion',async()=>{
 const original=await before();
 await expect(db.atomicMutateWithBatches(OUTBOX,protectedKey,row=>({write:true,value:{...row,status:'dead'}}),
 [{storeName:'settings',records:[{key:'fictional-setting',value:2}]}])).rejects.toThrow();
 expect(await db.get('settings','fictional-setting')).toEqual({key:'fictional-setting',value:1});
 expect(await before()).toEqual(original);
});
test('mutator modifying its readonly input cannot bypass protected-original check',async()=>{
 const original=await before();
 await expect(db.atomicMutate(OUTBOX,protectedKey,row=>{
    delete row.primaryIntent;row.kind='daily';return {write:true,value:row};
 })).rejects.toThrow();
 expect(await before()).toEqual(original);
});

test('generic atomicUpdate refuses a protected collision and rolls back its companion',async()=>{
 const original=await before();
 await expect(db.atomicUpdate([{storeName:'settings',data:{key:'fictional-setting',value:2}},
   {storeName:OUTBOX,data:ordinary(protectedKey,99)}])).rejects.toThrow();
 expect(await db.get('settings','fictional-setting')).toEqual({key:'fictional-setting',value:1});
 expect(await before()).toEqual(original);
});
test('protected append admission has no public branding function',async()=>{
 const module=await import('actual/services/PrimaryGenerationIntentKind.js');
 expect(module.admitPrimaryIntentAppend).toBeUndefined();
});
test('ordinary mixed explicit and automatic keys keep enqueue order in a batch',async()=>{
 const next=ordinaryKey+1;
 expect(await db.batchUpdate(OUTBOX,[ordinary(next,12),ordinary(undefined,13)])).toBe(2);
 expect(await db.get(OUTBOX,next)).toMatchObject(ordinary(next,12));
 expect(await db.get(OUTBOX,next+1)).toMatchObject(ordinary(next+1,13));
});
test('ordinary mixed explicit and auto keys preserve order in a generic atomic update',async()=>{
 const next=ordinaryKey+1;
 expect(await db.atomicUpdate([{storeName:OUTBOX,data:ordinary(next,12)},{storeName:OUTBOX,data:ordinary(undefined,13)}])).toBe(true);
 expect(await db.get(OUTBOX,next)).toMatchObject(ordinary(next,12));
 expect(await db.get(OUTBOX,next+1)).toMatchObject(ordinary(next+1,13));
});
test('ordinary mixed explicit and auto keys preserve order across related batches',async()=>{
 const next=ordinaryKey+1;
 expect(await db.atomicMutateWithBatches('settings','fictional-setting',row=>({write:true,value:{...row,value:2}}),
 [{storeName:OUTBOX,records:[ordinary(next,12)]},{storeName:OUTBOX,records:[ordinary(undefined,13)]}])).toMatchObject({value:2});
 expect(await db.get(OUTBOX,next)).toMatchObject(ordinary(next,12));
 expect(await db.get(OUTBOX,next+1)).toMatchObject(ordinary(next+1,13));
});
test('cash-specific writer refuses misuse as an arbitrary primary queue mutation',async()=>{
 const original=await before();
 await expect(db.commitPettyCash(OUTBOX,{id:protectedKey,op:'delete',ownerUid:'fictional',ts:5},null,()=>true)).rejects.toThrow();
 expect(await before()).toEqual(original);
 expect(await db.getAll('pettyCashOutbox')).toEqual([]);
});

test('ordinary cold IndexedDB and coalescing do not initialize the protected producer',async()=>{
 await jest.isolateModulesAsync(async()=>{
   const producer=jest.fn(()=>{throw Error('protected producer loaded for ordinary work');});
   jest.doMock('../modules/services/PrimaryGenerationIntentOutbox.js',producer);
   let cold;
   try{
      const {IndexedDBService:ColdDB}=await import('actual/services/IndexedDBService.js');
      cold=new ColdDB('cold-ordinary-queue-'+Math.random());await cold.init();
      expect(await cold.coalesceMainQueue('daily',()=>({entry:ordinary(undefined,4),remove:[]}))).toBe(true);
      expect((await cold.getAll(OUTBOX))).toHaveLength(1);
      expect(producer).not.toHaveBeenCalled();
   }finally{
      cold?.db?.close();jest.dontMock('../modules/services/PrimaryGenerationIntentOutbox.js');
   }
 });
});
