import {encodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {projectPrimarySource,projectVersionedPrimarySource} from 'actual/services/PrimarySourceProjection.js';
const accountRoot='projects/demo-sa/databases/(default)/documents/users/fixture',generation='g-original',
 root=accountRoot+'/primaryGenerationsV1/'+generation,time='2027-01-01T12:34:56.123456Z',when='2027-01-01T12:30:56.123000Z';
const date='2026-12-21',intentId='intent-fixture',digest='a'.repeat(64),operation='op-original';
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),d=doubleValue=>({doubleValue}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}}),t=timestampValue=>({timestampValue});
const doc=(path,fields)=>({name:root+'/'+path,fields,createTime:when,updateTime:when});
const proofName=accountRoot+'/primaryIntentReceiptsV1/'+intentId;
const actualReceipt=()=>({name:proofName,createTime:when,updateTime:when,fields:{intentId:s(intentId),kind:s('daily'),date:s(date),generation:s(generation),
 revision:i(2),operation:s(operation),payloadDigest:s(digest),committedAt:t(when)}});
const attendance={employeeId:s('e1'),date:s(date),projectId:s('p1'),hoursWorked:d(5.5),overtimeHours:i(1)};
const marker={intentId:s(intentId),generation:s(generation),revision:i(2),operation:s(operation),payloadDigest:s(digest)};
function documents({marked=true}={}){
 return [
 doc('data/current',{schemaVersion:i(4)}),doc('data/settings',{settings:m({schemaVersion:i(4),localUpdatedAt:i(3)})}),
 doc('employees/e1',{id:s('e1'),number:s('005'),name:s('Fixture'),projectId:s('p1'),
  _saPayrollPackingRevisionV2:i(2),_saPayrollFingerprintPoolV1:a([m({id:s('ref'),fingerprint:s('exact-evidence')})]),
  loans:a([m({id:s('loan'),amount:i(250),payments:a([m({payrollPreviewFingerprintRefV1:s('ref')})])})])}),
 doc('positions/pos',{id:s('pos'),name:s('Puesto'),projectId:s('p1'),hourlyRate:d(12.5)}),
 doc('leaders/l',{id:s('l'),name:s('Líder'),projectId:s('p1')}),
 doc('attendance/'+date,{date:s(date),records:m({['e1-'+date]:m(attendance)}),...(marked?{updatedAt:t(when),deviceId:s('fixture'),_primaryIntent:m(marker)}:{})}),
 doc('projectsV1/p1',{id:s('p1'),name:s('Obra'),status:s('active')}),
 doc('projectRegistryV1/default',{canonicalProjectId:s('p1')})];
}
function captured(docs=documents()){
 const coverage={employees:0,positions:0,leaders:0,attendance:0,projectsV1:0,projectAliasesV1:0,'data/current':0,'data/settings':0,'projectRegistryV1/default':0};
 for(const row of docs){const p=row.name.slice(root.length+1);coverage[p in coverage?p:p.split('/')[0]]++;}
 return {root,accountRoot,generation,sourceKind:'versioned',readTime:time,count:docs.length,coverage,encoded:encodePrimarySourceDocuments(docs,{root,generation}),
  generationControl:{document:accountRoot+'/primaryControlV1/control',readTime:time,exists:true,data:{active:generation,activeKind:'replace',target:'',operation,revision:2,kind:'replace',phase:'idle',hash:'b'.repeat(64),count:2,result:'committed'}},
  reservation:{document:root,readTime:time,generation,revision:2,operation,createTime:when,updateTime:when},writeAuthorized:false,adoptionAuthorized:false};
}
const resp=(body)=>({status:200,server:true,body});
const request=()=>jest.fn(async()=>resp([{found:actualReceipt(),readTime:time}]));
const run=(source=captured(),transport=request(),extra={})=>projectVersionedPrimarySource({source,request:transport,isCurrent:()=>true,...extra});
test('marked day projects only after same-time matching receipt and preserves packed salary-related data and exact source',async()=>{
 const source=captured(),transport=request(),result=await run(source,transport);
 expect(transport).toHaveBeenCalledWith({path:'projects/demo-sa/databases/(default)/documents:batchGet',body:{documents:[proofName],readTime:time}});
 expect(result).toMatchObject({schemaVersion:4,writeAuthorized:false,adoptionAuthorized:false,records:{
   attendance:[{key:'e1-'+date,employeeId:'e1',date,projectId:'p1',hoursWorked:5.5,overtimeHours:1}],
   employees:[{id:'e1',loans:[{amount:250,payments:[{payrollPreviewFingerprint:'exact-evidence'}]}]}],
   positions:[{id:'pos',hourlyRate:12.5}]}});
 expect(result.source).toMatchObject({encoded:source.encoded,sourceKind:'versioned',generation,receipts:[{
   name:proofName,intentId,payloadDigest:digest,date,committedAt:when,readTime:time}],writeAuthorized:false,adoptionAuthorized:false});
 expect(Object.isFrozen(result.source.receipts)).toBe(true);expect(Object.isFrozen(result.records.attendance[0])).toBe(true);
 expect(()=>projectPrimarySource(source,{root})).toThrow();
});
test('exact minimal staged day has no live receipt; it is a proposed projection, not a local adoption',async()=>{
 const source=captured(documents({marked:false})),transport=request(),result=await run(source,transport);
 expect(transport).not.toHaveBeenCalled();expect(result.source.receipts).toEqual([]);expect(result.adoptionAuthorized).toBe(false);
});
test.each([
 ()=>[{missing:proofName,readTime:time}],
 ()=>[{found:{...actualReceipt(),name:proofName.replace('/fixture/','/other/')},readTime:time}],
 ()=>[{found:actualReceipt(),readTime:when}],
 ()=>{const r=actualReceipt();r.fields.kind=s('catalog-cosmetic');return [{found:r,readTime:time}];},
 ()=>{const r=actualReceipt();r.fields.date=s('2026-12-22');return [{found:r,readTime:time}];},
 ()=>{const r=actualReceipt();r.fields.payloadDigest=s('c'.repeat(64));return [{found:r,readTime:time}];},
 ()=>{const r=actualReceipt();r.fields.operation=s('op-other');return [{found:r,readTime:time}];},
 ()=>{const r=actualReceipt();r.fields.committedAt=t('2027-01-01T12:30:56.122000Z');return [{found:r,readTime:time}];},
 ()=>{const r=actualReceipt();r.updateTime=time;return [{found:r,readTime:time}];},
 ()=>[{found:actualReceipt(),readTime:time},{found:actualReceipt(),readTime:time}]
])('an unavailable, different, modified or duplicate receipt prevents every projection %#',async body=>{
 await expect(run(captured(),jest.fn(async()=>resp(body())))).rejects.toThrow();
});
test.each([
 list=>{list[5]={...list[5],fields:{...list[5].fields,unknown:s('hold')}};},
 list=>{list[5]={...list[5],fields:{...list[5].fields,_primaryIntent:m({...marker,generation:s('g-other')})}};},
 list=>{list[5]={...list[5],fields:{...list[5].fields,_primaryIntent:m({...marker,revision:i(3)})}};},
 list=>{list[5]={...list[5],fields:{...list[5].fields,updatedAt:t(time)}};},
 list=>list.push(doc('attendance/2026-12-22',{date:s('2026-12-22'),records:m({}),updatedAt:t(when),deviceId:s('fixture'),_primaryIntent:m(marker)}))
])('unknown or contradictory marked day is held before receipt request %#',async change=>{
 const list=documents();change(list);const transport=request();await expect(run(captured(list),transport)).rejects.toThrow();expect(transport).not.toHaveBeenCalled();
});
test.each([
 list=>{list[0]=doc('data/current',{schemaVersion:i(4),employees:a([m({id:s('legacy')})])});},
 list=>{list[0]=doc('data/current',{schemaVersion:i(4),attendance:m({'old':m(attendance)})});},
 list=>{list[0]=doc('data/current',{schemaVersion:i(3)});},
 list=>{list[5]=doc('attendance/'+date,{date:s(date),records:m({['e1_'+date]:m(attendance)})});},
 list=>{const row={...attendance};delete row.date;list[5]=doc('attendance/'+date,{date:s(date),records:m({['e1-'+date]:m(row)})});}
])('versioned projection does not recover legacy shadows or ambiguous attendance keys %#',async change=>{
 const list=documents({marked:false});change(list);await expect(run(captured(list))).rejects.toThrow();
});
test.each([
 source=>source.coverage.attendance=0,
 source=>source.generationControl.data.active='g-other',
 source=>source.reservation.operation='op-other',
 source=>source.reservation.readTime=when,
 source=>source.adoptionAuthorized=true,
 source=>source.root=accountRoot+'/primaryGenerationsV1/g-other'
])('source binding and explicit declared coverage cannot be changed %#',async change=>{
 const source=captured();change(source);const transport=request();await expect(run(source,transport)).rejects.toThrow();expect(transport).not.toHaveBeenCalled();
});
test('source accessor is rejected without executing it',async()=>{
 const source=captured();const get=jest.fn(()=>root);Object.defineProperty(source,'root',{enumerable:true,get});
 await expect(run(source)).rejects.toThrow();expect(get).not.toHaveBeenCalled();
});
test('proof is captured before asynchronous receipt read, and context loss blocks projection',async()=>{
 const source=captured(),transport=request(),promise=run(source,transport);
 source.encoded='changed';source.reservation.operation='op-other';
 const result=await promise;expect(result.source.reservation.operation).toBe(operation);
 let current=true;const lost=jest.fn(async()=>{current=false;return resp([{found:actualReceipt(),readTime:time}]);});
 await expect(run(captured(),lost,{isCurrent:()=>current})).rejects.toThrow();
});
test('bounded receipt count and invalid batch size hold before request',async()=>{
 const transport=request();await expect(run(captured(),transport,{maxReceipts:0})).rejects.toThrow();
 await expect(run(captured(),transport,{batchSize:101})).rejects.toThrow();expect(transport).not.toHaveBeenCalled();
});

test('receipt batches bind every exact document and accept reordering only; any missing member holds the whole projection',async()=>{
 const secondId='intent-second',secondDate='2026-12-22',secondName=accountRoot+'/primaryIntentReceiptsV1/'+secondId;
 const list=documents();
 list.push(doc('attendance/'+secondDate,{date:s(secondDate),records:m({['e1-'+secondDate]:m({...attendance,date:s(secondDate)})}),
  deviceId:s('fixture'),updatedAt:t(when),_primaryIntent:m({...marker,intentId:s(secondId)})}));
 const r=actualReceipt();r.name=secondName;r.fields.intentId=s(secondId);r.fields.date=s(secondDate);
 const transport=jest.fn(async()=>resp([{found:r,readTime:time},{found:actualReceipt(),readTime:time}]));
 const source=captured(list),result=await run(source,transport,{batchSize:2});
 expect(result.records.attendance).toHaveLength(2);expect(result.source.receipts.map(r=>r.name)).toEqual([proofName,secondName]);
 const split=jest.fn(async q=>resp([{found:q.body.documents[0]===proofName?actualReceipt():r,readTime:time}]));
 expect((await run(source,split,{batchSize:1})).source.receipts).toHaveLength(2);expect(split).toHaveBeenCalledTimes(2);
 await expect(run(source,jest.fn(async()=>resp([{found:actualReceipt(),readTime:time}])))).rejects.toThrow();
 await expect(run(source,jest.fn(async()=>resp([{found:actualReceipt(),readTime:time},{found:actualReceipt(),readTime:time}])))).rejects.toThrow();
});

test('a later day document with the old marker and original valid receipt is not evidence of their same atomic commit',async()=>{
 const list=documents();list[5]={...list[5],updateTime:time};
 const transport=request();await expect(run(captured(list),transport)).rejects.toMatchObject({code:'versioned-receipt-review'});
 expect(transport).toHaveBeenCalledTimes(1);
});
