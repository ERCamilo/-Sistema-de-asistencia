import {createReceiptStatusEndpointFixture} from '../../qa/primary-generation-migration/receipt-status-endpoint-fixture.js';
const digest='a'.repeat(64), item={intentId:'intent-abc',payloadDigest:digest};
const owner='fixture-owner',root='projects/demo-fixture/databases/(default)/documents/users/'+owner;
const identity={uid:owner,accountUid:owner,role:'owner',app:'SA',revision:'fixture-context-1'};
const meta={ownerUid:owner,intentId:item.intentId,payloadDigest:digest,projectId:'fixture-site'};
function setup(overrides={}){
 const repo={metadata:jest.fn(async()=>meta),hasWorksite:jest.fn(async()=>true),evidence:jest.fn(async()=>({status:'retained-candidate',privatePayload:'never return this'})),...overrides.repo};
 const auth=overrides.auth||jest.fn(async()=>identity);
 const endpoint=createReceiptStatusEndpointFixture({fixtureProject:'demo-fixture',auth,repo,inspect:overrides.inspect|| (async x=>x),timeoutMs:overrides.timeoutMs??1000});
 return {repo,auth,endpoint};
}
const req={items:[item]};
const held={intentId:item.intentId,status:'unknown-needs-review'};
test('owner-only exact bounded request, metadata then membership then proof, minimal diagnostic result',async()=>{
 const {repo,endpoint}=setup(),r=await endpoint(req);
 expect(r).toEqual({status:'diagnostic-only',items:[{intentId:item.intentId,status:'retained-candidate'}]});
 expect(repo.metadata).toHaveBeenCalledTimes(1);
 expect(repo.metadata.mock.calls[0][0]).toEqual({root,ownerUid:owner,intentId:item.intentId});
 expect(repo.hasWorksite.mock.calls[0][0]).toEqual({root,ownerUid:owner,projectId:'fixture-site'});
 expect(repo.evidence.mock.calls[0][0]).toEqual({root,ownerUid:owner,...item,projectId:'fixture-site'});
 expect(repo.metadata.mock.invocationCallOrder[0]).toBeLessThan(repo.hasWorksite.mock.invocationCallOrder[0]);
 expect(repo.hasWorksite.mock.invocationCallOrder[0]).toBeLessThan(repo.evidence.mock.invocationCallOrder[0]);
});
test.each([null,{...identity,role:'delegate'},{...identity,app:'Mini'},{...identity,accountUid:'other'},{...identity,revision:''}])('unverified identity performs no repository lookup',async principal=>{
 const {repo,endpoint}=setup({auth:async()=>principal});expect(await endpoint(req)).toEqual({status:'held',items:[]});
 expect(repo.metadata).not.toHaveBeenCalled();expect(repo.evidence).not.toHaveBeenCalled();
});
test.each([null,{}, {items:[]},{items:[item,item]},{items:[{...item,ownerUid:owner}]},{items:[{...item,payloadDigest:'short'}]}, {items:[{...item,intentId:''}]},{items:[item],root},{items:Array.from({length:21},(_,i)=>({...item,intentId:'intent-'+i}))}])('invalid request performs no repository lookup',async body=>{
 const {repo,endpoint}=setup();expect(await endpoint(body)).toEqual({status:'held',items:[]});expect(repo.metadata).not.toHaveBeenCalled();
});
test.each([null,{...meta,ownerUid:'other'},{...meta,intentId:'intent-other'},{...meta,payloadDigest:'b'.repeat(64)},{...meta,projectId:''}])('unmatched metadata returns same held result without proof',async m=>{
 const {repo,endpoint}=setup({repo:{metadata:jest.fn(async()=>m)}});expect(await endpoint(req)).toEqual({status:'diagnostic-only',items:[held]});expect(repo.evidence).not.toHaveBeenCalled();
});
test('unapproved worksite has no proof lookup',async()=>{
 const {repo,endpoint}=setup({repo:{hasWorksite:jest.fn(async()=>false)}});expect(await endpoint(req)).toEqual({status:'diagnostic-only',items:[held]});expect(repo.evidence).not.toHaveBeenCalled();
});
test.each(['retained-candidate','same-generation-observation','superseded-needs-review','excluded-needs-review','unknown-needs-review','unrecognized'])('only recognized diagnostic statuses cross boundary',async status=>{
 const {endpoint}=setup({inspect:async()=>({status,retirementAuthorized:true,writeAuthorized:true,raw:{secret:'fixture'}})});
 expect(await endpoint(req)).toEqual({status:'diagnostic-only',items:[{intentId:item.intentId,status:status==='unrecognized'?'unknown-needs-review':status}]});
});
test('auth context changes during lookup, no answer emerges',async()=>{
 const auth=jest.fn().mockResolvedValueOnce(identity).mockResolvedValue({...identity,revision:'changed'});
 const {endpoint}=setup({auth});expect(await endpoint(req)).toEqual({status:'held',items:[]});
});
test('mock read rejects or times out, no partial result or subsequent lookup',async()=>{
 for(const metadata of [jest.fn(async()=>{throw Error('synthetic read failed')}),jest.fn(()=>new Promise(()=>{}))]){
  const {repo,endpoint}=setup({repo:{metadata},timeoutMs:25});expect(await endpoint(req)).toEqual({status:'held',items:[]});
  expect(repo.hasWorksite).not.toHaveBeenCalled();expect(repo.evidence).not.toHaveBeenCalled();
 }
});
test('request mutation after invocation does not alter original validated snapshot',async()=>{
 const body={items:[{...item}]};const {repo,endpoint}=setup();const p=endpoint(body);body.items[0].intentId='intent-mutated';body.items.push({...item,intentId:'intent-other'});
 expect(await p).toEqual({status:'diagnostic-only',items:[{intentId:item.intentId,status:'retained-candidate'}]});expect(repo.metadata).toHaveBeenCalledTimes(1);
});
test('valid bounded mixed batch holds only missing entries, preserving request order',async()=>{
 const absent={intentId:'intent-absent',payloadDigest:digest};
 const metadata=jest.fn(async q=>q.intentId===item.intentId?meta:null);
 const {repo,endpoint}=setup({repo:{metadata}});
 expect(await endpoint({items:[absent,item]})).toEqual({status:'diagnostic-only',items:[
  {intentId:absent.intentId,status:'unknown-needs-review'},{intentId:item.intentId,status:'retained-candidate'}]});
 expect(repo.evidence).toHaveBeenCalledTimes(1);
});
test('identity changes before evidence, lookup stops before reading proof',async()=>{
 const auth=jest.fn().mockResolvedValueOnce(identity).mockResolvedValueOnce(identity).mockResolvedValueOnce(identity)
  .mockResolvedValue({...identity,revision:'changed'});
 const {repo,endpoint}=setup({auth});expect(await endpoint(req)).toEqual({status:'held',items:[]});
 expect(repo.hasWorksite).toHaveBeenCalledTimes(1);expect(repo.evidence).not.toHaveBeenCalled();
});
test('worksite permission withdrawn during observation holds diagnostic',async()=>{
 const member=jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
 const {endpoint}=setup({repo:{hasWorksite:member}});
 expect(await endpoint(req)).toEqual({status:'diagnostic-only',items:[held]});
});
