import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
let db;
beforeEach(async()=>{db=new IndexedDBService('finalize-review-'+Math.random());await db.init();});
afterEach(()=>db.db.close());
test('P0-10: old receipt response must not prune a replacement confirmed while upload was in flight',async()=>{
    const id='m1';
    await db.saveReceiptOriginal(id,new Blob(['old'],{type:'image/jpeg'}),'data:image/jpeg;base64,b2xk',{ownerUid:'A',queueStatus:'confirmed',userConfirmedAt:100});
    await db.saveReceiptOriginal(id,new Blob(['new photo'],{type:'image/jpeg'}),'data:image/jpeg;base64,bmV3',{ownerUid:'A',queueStatus:'confirmed',userConfirmedAt:200});
    await db.finalizeReceiptBackup(id,{remotePath:'old-path',remoteVersion:'v1',remoteUploadToken:'v100-3',remoteVerifiedAt:300});
    const actual=await db.getReceipt(id);
    expect(actual.userConfirmedAt).toBe(200);
    expect({uploadStatus:actual.uploadStatus,originalPreserved:!!actual.originalBlob,queued:(await db.queueMetadata()).length}).toEqual({uploadStatus:'deferred',originalPreserved:true,queued:1});
});

test.each(['owner','version','session','error','ok'])('comprobante y acuse de la misma revisión (%s)',async mode=>{
    const metadata={ownerUid:'A',queueStatus:'confirmed',userConfirmedAt:100};
    const original=await db.saveReceiptOriginal('m',new Blob(['abc']),'preview',metadata);
    const expected={...metadata,originalId:original.originalId,valid:()=>mode!=='session'};
    if(mode==='owner') expected.ownerUid='B';
    if(mode==='version'||mode==='error'){
        const next=await db.saveReceiptOriginal('m',new Blob(['xyz']),'preview2',metadata);
        expect(next.originalId).not.toBe(original.originalId);
    }
    if(mode==='error') await db.updateReceiptJob('m',{uploadStatus:'retry-wait'},expected);
    else await db.finalizeReceiptBackup('m',{expected,remotePath:'A/m/'+original.originalId,
        remoteVersion:'r1',remoteUploadToken:original.originalId,remoteVerifiedAt:300});
    const row=await db.getReceipt('m');
    expect(row.uploadStatus).toBe(mode==='ok'?'uploaded':'deferred');
    expect(!!row.originalBlob).toBe(mode!=='ok');
});
test.each([0,1])('abortar al retirar la clave %i mantiene todo el grupo',async index=>{
    const name='pettyCashOutbox';
    const rows=[{op:'delete',operationId:'old'},{op:'save',operationId:'new'}]
        .map((row,i)=>({...row,key:i+1,id:'m',col:'movements',ownerUid:'A',status:'pending'}));
    for (const row of rows) await db.update(name,row);
    const stale=rows.map((row,i)=>i===index?{...row,operationId:'wrong'}:row);
    await expect(db.retireCashGroup(stale,()=>true)).rejects.toThrow();
    expect(await db.getAll(name)).toEqual(rows);
    await db.update(name,{...rows[1],key:3,operationId:'later'});
    await db.retireCashGroup(rows,()=>true);
    expect((await db.getAll(name)).map(r=>r.operationId)).toEqual(['later']);
});
