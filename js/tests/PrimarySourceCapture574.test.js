import {capturePrimarySource} from 'actual/services/PrimarySourceCapture.js';
import {decodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
const root='projects/demo-sa/databases/(default)/documents/users/fixture';
const time='2026-12-21T12:34:56.123456Z',prior='2026-12-21T12:34:55.999999Z';
const doc=(path,fields={x:{stringValue:'fixture'}})=>({name:root+'/'+path,fields,createTime:prior,updateTime:prior});
const input={
 employees:[doc('employees/e1'),doc('employees/e2')],positions:[doc('positions/p1')],leaders:[],
 attendance:[doc('attendance/2026-01-01',{records:{mapValue:{fields:{'e1-2026-01-01':{mapValue:{fields:{hoursWorked:{doubleValue:5.5}}}}}}}})],
 projectsV1:[doc('projectsV1/p1')],projectAliasesV1:[doc('projectAliasesV1/legacy')]
};
const singles={'data/current':doc('data/current'),'data/settings':null,'projectRegistryV1/default':doc('projectRegistryV1/default')};
let current,readPage,readDocument;
beforeEach(()=>{
 current=true;
 readPage=jest.fn(async req=>{
   const list=input[req.collection],first=req.pageToken===null;
   return {...req,fromCache:false,documents:first?list.slice(0,1):list.slice(1),nextPageToken:first&&list.length>1?'next':null};
 });
 readDocument=jest.fn(async req=>{
   const document=singles[req.path];
   return {...req,fromCache:false,exists:document!==null,document};
 });
});
const capture=(extra={})=>capturePrimarySource({root,readTime:time,isCurrent:()=>current,readPage,readDocument,...extra});
test('captures all declared primary/catalog surfaces and pages at one fixed snapshot time; explicit absence retained',async()=>{
 const result=await capture();
 expect(result).toMatchObject({root,readTime:time,count:8,coverage:{employees:2,positions:1,leaders:0,attendance:1,projectsV1:1,projectAliasesV1:1,'data/current':1,'data/settings':0,'projectRegistryV1/default':1}});
 const all=[...Object.values(input).flat(),...Object.values(singles).filter(Boolean)].sort((a,b)=>a.name<b.name?-1:1);
 expect(decodePrimarySourceDocuments(result.encoded,{root})).toEqual(all);
 expect(readPage).toHaveBeenCalledTimes(7);
 expect(readDocument).toHaveBeenCalledTimes(3);
 for(const [req] of [...readPage.mock.calls,...readDocument.mock.calls])expect(req.readTime).toBe(time);
});
test('short page with next token still read; empty intermediate page also followed',async()=>{
 const original=readPage.getMockImplementation();
 readPage.mockImplementation(async req=>req.collection==='employees'&&req.pageToken===null?
   {...req,fromCache:false,documents:[],nextPageToken:'empty-next'}:
   req.collection==='employees'&&req.pageToken==='empty-next'?{...req,fromCache:false,documents:input.employees,nextPageToken:null}:original(req));
 expect((await capture()).coverage.employees).toBe(2);
});
test.each([
 {fromCache:true},{readTime:'2026-12-21T12:34:56.123457Z'},{root:'other'},
 {pageToken:'different'},{collection:'positions'},{documents:undefined},{nextPageToken:undefined},
 {documents:[doc('positions/p1')]}
])('invalid page must fail whole source, not become empty/complete',async change=>{
 readPage.mockImplementationOnce(async req=>({...req,fromCache:false,documents:[],nextPageToken:null,...change}));
 await expect(capture()).rejects.toThrow();
});
test('failed singleton is not verified absence',async()=>{
 readDocument.mockImplementationOnce(async()=>{throw Error('network');});
 await expect(capture()).rejects.toThrow();
});
test('explicit missing singleton with unexpected document rejected',async()=>{
 readDocument.mockImplementationOnce(async req=>({...req,fromCache:false,exists:false,document:doc(req.path)}));
 await expect(capture()).rejects.toThrow();
});
test('duplicate document across pages and repeating cursor rejected',async()=>{
 readPage.mockImplementation(async req=>({...req,fromCache:false,documents:[input.employees[0]],nextPageToken:'next'}));
 await expect(capture()).rejects.toThrow();
});
test('cursor cycle with no documents is bounded',async()=>{
 readPage.mockImplementation(async req=>({...req,fromCache:false,documents:[],nextPageToken:'next'}));
 await expect(capture()).rejects.toThrow();
});
test('invalid or future document metadata rejected, microsecond comparison exact',async()=>{
 const later={...doc('employees/e1'),updateTime:'2026-12-21T12:34:56.123457Z'};
 readPage.mockImplementationOnce(async req=>({...req,fromCache:false,documents:[later],nextPageToken:null}));
 await expect(capture()).rejects.toThrow();
});
test('no partial result after scope loss while page is in flight',async()=>{
 const original=readPage.getMockImplementation();
 readPage.mockImplementationOnce(async req=>{const page=await original(req);current=false;return page;});
 await expect(capture()).rejects.toThrow();
});
test('page/document bounds and verified empty source distinct from failure',async()=>{
 await expect(capture({maxPages:1})).rejects.toThrow();
 await expect(capture({maxDocuments:1})).rejects.toThrow();
 readPage.mockImplementation(async req=>({...req,fromCache:false,documents:[],nextPageToken:null}));
 readDocument.mockImplementation(async req=>({...req,fromCache:false,exists:false,document:null}));
 const result=await capture();expect(result.count).toBe(0);expect(Object.values(result.coverage)).toEqual(Array(9).fill(0));
});
test('returned page object mutation after read cannot alter earlier captured content',async()=>{
 const item=doc('employees/e1'),initial=item.fields.x.stringValue;
 const original=readPage.getMockImplementation();
 readPage.mockImplementation(async req=>{
  if(req.collection==='employees')return {...req,fromCache:false,documents:[item],nextPageToken:null};
  item.fields.x.stringValue='changed after capture';return original(req);
 });
 const result=await capture();
 expect(decodePrimarySourceDocuments(result.encoded,{root}).find(x=>x.name===item.name).fields.x.stringValue).toBe(initial);
});
