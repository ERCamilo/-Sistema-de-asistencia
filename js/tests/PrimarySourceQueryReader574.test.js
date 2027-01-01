import {createPrimarySourceQueryReader} from 'actual/services/PrimarySourceQueryReader.js';
const root='projects/demo-sa/databases/(default)/documents/users/fixture';
const readTime='2026-12-21T12:34:56.123456Z';
const doc=id=>({name:root+'/employees/'+id,fields:{},createTime:readTime,updateTime:readTime});
const row=id=>({document:doc(id),readTime});
let transport,reader,current;
beforeEach(()=>{
 current=true;transport=jest.fn(async()=>({status:200,server:true,body:[row('e1'),row('e2')]}));
 reader=createPrimarySourceQueryReader({root,readTime,request:transport,isCurrent:()=>current});
});
const page=(extra={})=>reader.readPage({root,readTime,collection:'employees',pageToken:null,pageSize:2,...extra});
const single=(path='data/settings')=>reader.readDocument({root,readTime,path});
test('actual readTime required; query uses unmasked body and stable document cursor',async()=>{
 const first=await page();
 expect(first).toMatchObject({fromCache:false,documents:[doc('e1'),doc('e2')],nextPageToken:doc('e2').name});
 expect(transport).toHaveBeenCalledWith({path:root+':runQuery',body:{readTime,structuredQuery:{from:[{collectionId:'employees'}],orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:2}}});
 transport.mockResolvedValueOnce({status:200,server:true,body:[row('e3')]});
 expect((await page({pageToken:first.nextPageToken})).nextPageToken).toBeNull();
 expect(transport.mock.calls[1][0].body.structuredQuery.startAt).toEqual({values:[{referenceValue:doc('e2').name}],before:false});
});
test('empty page with exact server timestamp proven',async()=>{
 transport.mockResolvedValueOnce({status:200,server:true,body:[{readTime}]});
 expect(await page()).toMatchObject({documents:[],nextPageToken:null});
});
test.each([
 {status:200,server:false,body:[row('e1')]},
 {status:403,server:true,body:[{readTime}]},
 {status:200,server:true,body:[]},
 {status:200,server:true,body:[{document:doc('e1')}]},
 {status:200,server:true,body:[{document:doc('e1'),readTime:'2026-12-21T12:34:56.123457Z'}]},
 {status:200,server:true,body:[{readTime,skippedResults:1}]},
 {status:200,server:true,body:[row('e1'),row('e1')]},
 {status:200,server:true,body:[row('e1'),row('e2'),row('e3')]},
 {status:200,server:true,body:[{readTime,document:{...doc('e1'),name:root+'/positions/e1'}}]}
])('bad query response cannot be certified',async response=>{
 transport.mockResolvedValueOnce(response);await expect(page()).rejects.toThrow();
});
test('equivalent server timestamp precision formatting accepted, not different time',async()=>{
 transport.mockResolvedValueOnce({status:200,server:true,body:[{document:doc('e1'),readTime:'2026-12-21T12:34:56.123456000Z'}]});
 expect((await page()).documents).toHaveLength(1);
});
test('invalid scope, cursor or out-of-scope collection blocked before request',async()=>{
 for(const change of [{root:root+'-other'},{readTime:'2026-12-21T12:35:00Z'},{collection:'payrollClosures'},{pageToken:root+'/positions/p1'}])
  await expect(page(change)).rejects.toThrow();
 expect(transport).not.toHaveBeenCalled();
});
test('same server readTime and exact found/missing singleton checked',async()=>{
 transport.mockResolvedValueOnce({status:200,server:true,body:[{missing:root+'/data/settings',readTime}]});
 expect(await single()).toMatchObject({exists:false,document:null});
 expect(transport).toHaveBeenCalledWith({path:'projects/demo-sa/databases/(default)/documents:batchGet',body:{documents:[root+'/data/settings'],readTime}});
 const document={...doc('e1'),name:root+'/data/current'};
 transport.mockResolvedValueOnce({status:200,server:true,body:[{found:document,readTime}]});
 expect(await single('data/current')).toMatchObject({exists:true,document});
});
test.each([
 [{missing:root+'/data/current',readTime}],
 [{missing:root+'/data/settings',readTime:'2026-12-21T12:34:56.123457Z'}],
 [{missing:root+'/data/settings',found:{...doc('e1'),name:root+'/data/settings'},readTime}],
 [{readTime}],
 [{missing:root+'/data/settings',readTime},{missing:root+'/data/settings',readTime}]
])('unverified missing response is not absence',async body=>{
 transport.mockResolvedValueOnce({status:200,server:true,body});
 await expect(single()).rejects.toThrow();
});
test('context lost during request returns no observation',async()=>{
 transport.mockImplementationOnce(async()=>{current=false;return {status:200,server:true,body:[row('e1')]};});
 await expect(page()).rejects.toThrow();
});
test('out-of-order rows and rows earlier than exclusive cursor fail closed',async()=>{
 transport.mockResolvedValueOnce({status:200,server:true,body:[row('e2'),row('e1')]});
 await expect(page()).rejects.toThrow();
 transport.mockResolvedValueOnce({status:200,server:true,body:[row('e1')]});
 await expect(page({pageToken:doc('e3').name})).rejects.toThrow();
});
test('document-name order follows UTF-8 scalar order rather than UTF-16 code units',async()=>{
 const bmp='\uE000',astral='\u{10000}';
 transport.mockResolvedValueOnce({status:200,server:true,body:[row(bmp),row(astral)]});
 expect((await page()).documents.map(x=>x.name)).toEqual([doc(bmp).name,doc(astral).name]);
 transport.mockResolvedValueOnce({status:200,server:true,body:[row(astral),row(bmp)]});
 await expect(page()).rejects.toThrow();
});
test('unpaired surrogate document identifier cannot be treated as ordered cursor',async()=>{
 const invalid='\uD800';
 await expect(page({pageToken:doc(invalid).name})).rejects.toThrow();
 expect(transport).not.toHaveBeenCalled();
});
