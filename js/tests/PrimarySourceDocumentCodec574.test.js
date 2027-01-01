import {encodePrimarySourceDocuments,decodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
const root='projects/demo-sa/databases/(default)/documents/users/fixture';
const doc=(path,fields,extra={})=>({name:root+'/'+path,fields,...extra});
const t='2026-12-21T12:34:56.123456Z';
const i=value=>({integerValue:value}), d=value=>({doubleValue:value}), s=value=>({stringValue:value});
const arr=values=>({arrayValue:{values}}), map=fields=>({mapValue:{fields}});
const docs=()=>[
 doc('data/current',{schemaVersion:i('3'),employees:arr([map({id:s('e1'),loans:arr([map({amount:d(250.75),paid:d(100.5)})])})]),settings:map({mark:s('custom'),empty:{nullValue:null}})},{createTime:t,updateTime:t}),
 doc('employees/e2',{name:s('Old fixture'),deletedAt:i('1797876000000'),packingRevision:i('9007199254740993'),pool:arr([s('receipt')]),amount:d(-0)}),
 doc('attendance/2026-12-21',{date:s('2026-12-21'),records:map({'e1-2026-12-21':map({employeeId:s('e1'),hoursWorked:d(5.5),projectId:s('p1'),confirmed:{booleanValue:true}})})}),
 doc('positions/p1',{name:s('Position')}),
 doc('leaders/l1',{name:s('Leader')}),
 doc('data/settings',{created:{timestampValue:t},photo:{bytesValue:'AAEC'},link:{referenceValue:root+'/projectsV1/p1'},geo:{geoPointValue:{latitude:18.5,longitude:-69.9}}}),
 doc('projectsV1/p1',{name:s('Obra'),status:s('active')}),
 doc('projectAliasesV1/old',{canonicalId:s('p1')}),
 doc('projectRegistryV1/default',{canonicalProjectId:s('p1')})
];
test('mixed raw source preserves nested maps/arrays, exact paths/types and metadata',()=>{
 const source=docs(),encoded=encodePrimarySourceDocuments(source,{root});
 expect(typeof encoded).toBe('string');
 const decoded=decodePrimarySourceDocuments(encoded,{root});
 expect(decoded).toEqual([...source].sort((a,b)=>a.name<b.name?-1:1));
 expect(Object.is(decoded.find(x=>x.name.endsWith('employees/e2')).fields.amount.doubleValue,-0)).toBe(true);
});
test('deterministic independent of document/field insertion order, sensitive to array order and scalar types',()=>{
 const source=docs(),encoded=encodePrimarySourceDocuments(source,{root});
 const shuffled=[...source].reverse().map(x=>({...x,fields:Object.fromEntries(Object.entries(x.fields).reverse())}));
 expect(encodePrimarySourceDocuments(shuffled,{root})).toBe(encoded);
 const first=doc('employees/one',{value:i('1')});
 expect(encodePrimarySourceDocuments([first],{root})).not.toBe(encodePrimarySourceDocuments([doc('employees/one',{value:d(1)})],{root}));
 expect(encodePrimarySourceDocuments([doc('employees/one',{values:arr([i('1'),i('2')])})],{root}))
 .not.toBe(encodePrimarySourceDocuments([doc('employees/one',{values:arr([i('2'),i('1')])})],{root}));
});
test('full signed 64-bit integers and special double values preserve precise types',()=>{
 const source=[doc('employees/one',{min:i('-9223372036854775808'),max:i('9223372036854775807'),n:d('NaN'),plus:d('Infinity'),minus:d('-Infinity'),zero:d(-0)})];
 expect(decodePrimarySourceDocuments(encodePrimarySourceDocuments(source,{root}),{root})).toEqual(source);
});
test('empty map, empty array, null, false and missing field remain distinct',()=>{
 const source=[doc('employees/one',{m:map({}),a:arr([]),nil:{nullValue:null},no:{booleanValue:false}})];
 const result=decodePrimarySourceDocuments(encodePrimarySourceDocuments(source,{root}),{root});
 expect(result).toEqual(source);expect(result[0].fields.missing).toBeUndefined();
});
test('maps preserve unusual field names as own fields without coercion',()=>{
 const fields=Object.fromEntries([['__proto__',s('literal')],['constructor',s('ctor')],['2',i('2')],['10',i('10')],['á',s('a')],['a',s('other')]]);
 const decoded=decodePrimarySourceDocuments(encodePrimarySourceDocuments([doc('employees/one',fields)],{root}),{root});
 expect(Object.hasOwn(decoded[0].fields,'__proto__')).toBe(true);
 expect(decoded[0].fields).toEqual(fields);
});
test.each([
 ()=>[docs()[0],docs()[0]],()=>[{...docs()[0],name:root.replace('fixture','other')+'/data/current'}],
 ()=>[doc('payrollClosures/one',{amount:d(100)})],()=>[doc('data/current/further/path',{})],
 ()=>[doc('employees/one',{v:i('9223372036854775808')})],()=>[doc('employees/one',{v:i(9)})],
 ()=>[doc('employees/one',{v:{stringValue:'x',integerValue:'1'}})],()=>[doc('employees/one',{v:{unsupportedValue:1}})],
 ()=>[doc('employees/one',{v:{timestampValue:'2026-02-30T12:00:00Z'}})],
 ()=>[doc('employees/one',{v:{arrayValue:{values:[undefined]}}})],
 ()=>[doc('employees/one',{v:{doubleValue:'1.2'}})],()=>[doc('employees/one',{v:{mapValue:{unknown:true}}})]
])('reject invalid/unknown or out of scope data rather than silently lose it',build=>{
 expect(()=>encodePrimarySourceDocuments(build(),{root})).toThrow();
});
test('decoder refuses noncanonical or unexpected encoding',()=>{
 const encoded=encodePrimarySourceDocuments(docs(),{root});
 expect(()=>decodePrimarySourceDocuments(encoded+' ',{root})).toThrow();
 expect(()=>decodePrimarySourceDocuments(encoded,{root:root.replace('fixture','other')})).toThrow();
 expect(()=>decodePrimarySourceDocuments('{"version":999}',{root})).toThrow();
});
test('collection path reference is rejected; nested document reference retained',()=>{
 const invalid=doc('employees/one',{ref:{referenceValue:root+'/employees'}});
 expect(()=>encodePrimarySourceDocuments([invalid],{root})).toThrow();
 const valid=doc('employees/one',{ref:{referenceValue:root+'/employees/one/subcollection/child'}});
 expect(decodePrimarySourceDocuments(encodePrimarySourceDocuments([valid],{root}),{root})).toEqual([valid]);
});
test('actual emulator protobuf defaults: omitted coordinates and empty wrappers preserve exact wire shape',()=>{
 const source=[doc('employees/one',{
    zeroGeo:{geoPointValue:{}},partialGeo:{geoPointValue:{longitude:-69.9}},
    explicitZero:{geoPointValue:{latitude:0,longitude:0}},
    emptyMap:{mapValue:{}},emptyArray:{arrayValue:{}}
 })];
 expect(decodePrimarySourceDocuments(encodePrimarySourceDocuments(source,{root}),{root})).toEqual(source);
 expect(()=>encodePrimarySourceDocuments([doc('employees/one',{geo:{geoPointValue:{latitude:null}}})],{root})).toThrow();
 expect(encodePrimarySourceDocuments([doc('employees/one',{geo:{geoPointValue:{}}})],{root}))
  .not.toBe(encodePrimarySourceDocuments([doc('employees/one',{geo:{geoPointValue:{latitude:0,longitude:0}}})],{root}));
});
