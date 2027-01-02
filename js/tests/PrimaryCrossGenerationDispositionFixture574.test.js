import {TextEncoder} from 'node:util';
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
import {classifyCrossGenerationDispositionForFixture} from '../../qa/primary-generation-migration/cross-generation-disposition-fixture.js';
const digest=c=>c.repeat(64);
const root='projects/demo-fixture/databases/(default)/documents/users/fixture-owner';
const owner='fixture-owner',intent='intent-origin';
const time=n=>'2027-01-01T10:00:'+String(n).padStart(2,'0')+'.000000Z';
const gen=(generation,revision,operation,reservationVersion)=>({generation,revision,operation,reservationVersion});
const a=gen('g-a',1,'op-a',time(0)),b=gen('g-b',2,'op-b',time(3)),c=gen('g-c',3,'op-c',time(7));
const original=()=>({root,ownerUid:owner,intentId:intent,payloadDigest:digest('a'),effectDigest:digest('b'),generation:{...a},receiptVersion:time(1)});
const transition=(from,to,freeze,pin,publish)=>({
 root,ownerUid:owner,from:{...from},to:{...to},freezeAt:time(freeze),pinnedAt:time(pin),publishedAt:time(publish),
 manifestDigest:digest('c'),disposition:{intentId:intent,payloadDigest:digest('a'),originalReceiptVersion:time(1),sourceEffectDigest:digest('b'),
 targetEffectDigest:digest('b'),kind:'retained',resolutionId:null}
});
const fixture=()=>({root,ownerUid:owner,origin:original(),current:{...c,readTime:time(12)},transitions:[transition(a,b,2,4,5),transition(b,c,6,8,9)]});
const check=opts=>classifyCrossGenerationDispositionForFixture(opts);
const hold=result=>expect(result).toMatchObject({retirementAuthorized:false,writeAuthorized:false,resendAuthorized:false});
test('same-generation receipt can only be recorded diagnostically',()=>{
 const o=fixture();o.current={...a,readTime:time(12)};o.transitions=[];
 const res=check(o);expect(res.status).toBe('same-generation-observation');hold(res);
});
test('every adjacent transition with exact retained effect is only a retained candidate, never authority',()=>{
 const opts=fixture(),before=JSON.stringify(opts),res=check(opts);
 expect(res).toMatchObject({status:'retained-candidate',hops:2});hold(res);expect(JSON.stringify(opts)).toBe(before);
});
test.each([
 ['missing chain','unknown-needs-review',o=>o.transitions=[]],
 ['missing middle','unknown-needs-review',o=>o.transitions.shift()],
 ['skipped revision','unknown-needs-review',o=>o.transitions[1].to.revision=4],
 ['forked original generation','unknown-needs-review',o=>o.transitions[1].from.generation='g-other'],
 ['same generation reused','unknown-needs-review',o=>o.transitions[1].to.generation='g-a'],
 ['wrong account path','unknown-needs-review',o=>o.transitions[1].root=root.replace(owner,'other-owner')],
 ['wrong owner','unknown-needs-review',o=>o.transitions[1].ownerUid='other-owner'],
 ['changed intent payload','unknown-needs-review',o=>o.transitions[0].disposition.payloadDigest=digest('d')],
 ['changed original receipt','unknown-needs-review',o=>o.transitions[0].disposition.originalReceiptVersion=time(2)],
 ['missing original effect','unknown-needs-review',o=>delete o.origin.effectDigest],
 ['retained effect differs','unknown-needs-review',o=>o.transitions[1].disposition.targetEffectDigest=digest('d')],
 ['source effect differs','unknown-needs-review',o=>o.transitions[0].disposition.sourceEffectDigest=digest('d')],
 ['receipt newer than freeze','unknown-needs-review',o=>o.origin.receiptVersion=time(3)],
 ['pinned before freeze','unknown-needs-review',o=>o.transitions[0].pinnedAt=time(1)],
 ['source pin after publish','unknown-needs-review',o=>o.transitions[0].pinnedAt=time(7)],
 ['control not newer than final publication','unknown-needs-review',o=>o.current.readTime=time(8)],
 ['impossible date','unknown-needs-review',o=>o.transitions[0].pinnedAt='2027-02-30T10:00:04.000000Z'],
 ['reservation physical version changed','unknown-needs-review',o=>o.transitions[1].from.reservationVersion=time(4)],
 ['unexpected disposition shape','unknown-needs-review',o=>o.transitions[1].disposition.extra='ignore'],
 ['unknown disposition','unknown-needs-review',o=>Object.assign(o.transitions[0].disposition,{kind:'unknown',targetEffectDigest:null})],
 ['explicit supersession remains review','superseded-needs-review',o=>{Object.assign(o.transitions[1].disposition,{kind:'superseded',targetEffectDigest:digest('d'),resolutionId:'resolution-fixture'});}],
 ['deliberate exclusion remains review','excluded-needs-review',o=>Object.assign(o.transitions[1].disposition,{kind:'excluded',targetEffectDigest:null,resolutionId:'resolution-fixture'})],
 ['missing supersession authorization reference','unknown-needs-review',o=>Object.assign(o.transitions[1].disposition,{kind:'superseded',targetEffectDigest:digest('d')})]
])('%s',(_label,status,mutate)=>{
 const opts=fixture();mutate(opts);const before=JSON.stringify(opts),res=check(opts);
 expect(res.status).toBe(status);hold(res);expect(JSON.stringify(opts)).toBe(before);
});
test('unknown or excluded at an intermediate transition cannot become retained later',()=>{
 const opts=fixture();Object.assign(opts.transitions[0].disposition,{kind:'excluded',targetEffectDigest:null,resolutionId:'resolution-fixture'});
 const res=check(opts);expect(res.status).toBe('excluded-needs-review');hold(res);
});
test('bounded history refuses oversized list and no arbitrary accessors run',()=>{
 const opts=fixture();opts.transitions=Array.from({length:33},()=>opts.transitions[0]);hold(check(opts));expect(check(opts).status).toBe('unknown-needs-review');
 const getter=jest.fn(()=>root),other=fixture();Object.defineProperty(other,'root',{enumerable:true,get:getter});
 expect(check(other).status).toBe('unknown-needs-review');expect(getter).not.toHaveBeenCalled();
});
