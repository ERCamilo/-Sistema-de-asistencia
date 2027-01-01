import {capturePrimarySourceFromServer} from 'actual/services/PrimarySourceServerCapture.js';
const root='projects/demo-sa/databases/(default)/documents/users/fixture';
const time='2026-12-21T12:34:56.123456Z';
const url='https://firestore.googleapis.com/v1/';
let user,active,fetcher,options;
const response=body=>({status:200,ok:true,redirected:false,json:async()=>body});
beforeEach(()=>{
 user={uid:'fixture',getIdToken:jest.fn(async()=> 'synthetic-token')};
 active=true;
 fetcher=jest.fn(async(target,init)=>{
   const body=JSON.parse(init.body);
   if(target.endsWith(':batchGet'))return response([{missing:body.documents[0],readTime:time}]);
   return response([{readTime:time}]);
 });
 options={projectId:'demo-sa',uid:'fixture',getUser:()=>user,isCurrent:()=>active,fetcher,timeoutMs:1000};
});
test('server timestamp acquired by current read then every declared path read at exact time',async()=>{
 const result=await capturePrimarySourceFromServer(options);
 expect(result).toMatchObject({root,readTime:time,count:0});
 expect(fetcher).toHaveBeenCalledTimes(10);
 const [target,init]=fetcher.mock.calls[0];
 expect(target).toBe(url+root+':runQuery');
 expect(init).toMatchObject({method:'POST',cache:'no-store',redirect:'error',credentials:'omit',headers:{Authorization:'Bearer synthetic-token','Content-Type':'application/json'}});
 expect(JSON.parse(init.body)).toEqual({structuredQuery:{from:[{collectionId:'employees'}],orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}],limit:1}});
 for(const [,next] of fetcher.mock.calls.slice(1))expect(JSON.parse(next.body).readTime).toBe(time);
});
test.each([
 [{readTime:'not-a-time'}], [{readTime:time,skippedResults:1}], [],
 [{readTime:time,document:{name:root+'/positions/not-employee'}}],
 [{readTime:time},{readTime:'2026-12-21T12:34:56.123457Z'}],
 [{readTime:time,unexpected:true}]
].map(body=>[body]))('reject malformed initial server response',async body=>{
 fetcher.mockResolvedValueOnce(response(body));
 await expect(capturePrimarySourceFromServer(options)).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
});
test('deny wrong user before any token or network',async()=>{
 await expect(capturePrimarySourceFromServer({...options,uid:'someone-else'})).rejects.toThrow();
 expect(user.getIdToken).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
});
test('context change while token pending prevents request',async()=>{
 user.getIdToken.mockImplementationOnce(async()=>{active=false;return 'synthetic-token';});
 await expect(capturePrimarySourceFromServer(options)).rejects.toThrow();
 expect(fetcher).not.toHaveBeenCalled();
});
test('same uid but different user reference cannot continue',async()=>{
 user.getIdToken.mockImplementationOnce(async()=>{user={...user};return 'synthetic-token';});
 await expect(capturePrimarySourceFromServer(options)).rejects.toThrow();
 expect(fetcher).not.toHaveBeenCalled();
});
test('context change during parse rejects partial result',async()=>{
 fetcher.mockResolvedValueOnce({...response([]),json:async()=>{active=false;return [{readTime:time}];}});
 await expect(capturePrimarySourceFromServer(options)).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
});
test.each([{status:403,ok:false},{redirected:true},{status:206,ok:true}])('non-exact response fails closed',async change=>{
 fetcher.mockResolvedValueOnce({...response([{readTime:time}]),...change});
 await expect(capturePrimarySourceFromServer(options)).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
});
test('timeout during token or response is finite, no continuation',async()=>{
 user.getIdToken.mockReturnValueOnce(new Promise(()=>{}));
 await expect(capturePrimarySourceFromServer({...options,timeoutMs:20})).rejects.toThrow();
 expect(fetcher).not.toHaveBeenCalled();
 fetcher.mockReturnValueOnce(new Promise(()=>{}));
 await expect(capturePrimarySourceFromServer({...options,timeoutMs:20})).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
});
test.each(['../other','a/b','a?b','a#b','a%2Fb'])('reject invalid account path',async uid=>{
 await expect(capturePrimarySourceFromServer({...options,uid})).rejects.toThrow();
 expect(fetcher).not.toHaveBeenCalled();
});
test('the total read deadline stops a slow sequence even when each request has a longer deadline',async()=>{
    fetcher.mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve(response([{readTime:time}])),50)));
    await expect(capturePrimarySourceFromServer({...options,timeoutMs:1000,overallTimeoutMs:15})).rejects.toMatchObject({code:'capture-overall-timeout'});
    await new Promise(resolve=>setTimeout(resolve,60));
    expect(fetcher).toHaveBeenCalledTimes(1);
});
test('a complete source exceeding the cumulative wire budget never returns a partial plan',async()=>{
    const large={name:root+'/employees/e1',createTime:time,updateTime:time,fields:{
        id:{stringValue:'e1'},notes:{stringValue:'fictional'.repeat(50)}
    }};
    fetcher.mockResolvedValueOnce(response([{readTime:time}]));
    fetcher.mockResolvedValueOnce(response([{readTime:time,document:large}]));
    await expect(capturePrimarySourceFromServer({...options,maxWireBytes:180})).rejects.toMatchObject({code:'source-wire-budget'});
    expect(fetcher).toHaveBeenCalledTimes(2);
});
const controlPath=root+'/primaryControlV1/control';
test('actual source read can require explicit absence of the generation control at the same clock',async()=>{
 const captured=await capturePrimarySourceFromServer({...options,includePrimaryControl:true});
 expect(captured.generationControl).toEqual({document:controlPath,readTime:time,exists:false});
 expect(fetcher).toHaveBeenCalledTimes(11);
 const [,init]=fetcher.mock.calls[1];
 expect(JSON.parse(init.body)).toEqual({documents:[controlPath],readTime:time});
});
test.each([
 [{missing:root+'/different/control',readTime:time}],
 [{missing:controlPath,readTime:'2026-12-21T12:34:56.123457Z'}],
 [{missing:controlPath,readTime:time,found:{}}],
 [{missing:controlPath,readTime:time},{missing:controlPath,readTime:time}]
].map(body=>[body]))('a control absence is not inferred from a contradictory response',async body=>{
 fetcher.mockResolvedValueOnce(response([{readTime:time}])).mockResolvedValueOnce(response(body));
 await expect(capturePrimarySourceFromServer({...options,includePrimaryControl:true})).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(2);
});
test('a present control stops legacy source capture, rather than reading the old collections',async()=>{
 const fields={active:{stringValue:'g-demo'},activeKind:{stringValue:'replace'},target:{stringValue:''},operation:{stringValue:'op-demo'},
   revision:{integerValue:'2'},kind:{stringValue:'replace'},phase:{stringValue:'idle'},hash:{stringValue:'a'.repeat(64)},count:{integerValue:'1'},result:{stringValue:'committed'}};
 fetcher.mockResolvedValueOnce(response([{readTime:time}])).mockResolvedValueOnce(response([{readTime:time,
   found:{name:controlPath,fields,createTime:time,updateTime:time}}]));
 await expect(capturePrimarySourceFromServer({...options,includePrimaryControl:true})).rejects.toMatchObject({code:'primary-generation-source-review'});
 expect(fetcher).toHaveBeenCalledTimes(2);
});

test('a denied control read cannot be inferred as legacy or read the old source',async()=>{
 fetcher.mockResolvedValueOnce(response([{readTime:time}])).mockResolvedValueOnce({status:403,ok:false,redirected:false});
 await expect(capturePrimarySourceFromServer({...options,includePrimaryControl:true})).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(2);
});
