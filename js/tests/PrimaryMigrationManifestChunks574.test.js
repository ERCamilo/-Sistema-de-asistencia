import {webcrypto} from 'node:crypto';
import {TextEncoder,TextDecoder} from 'node:util';
import {partitionPrimaryMigrationManifest,reconstructPrimaryMigrationManifest} from 'actual/services/PrimaryMigrationManifestChunks.js';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.TextDecoder)globalThis.TextDecoder=TextDecoder;
const root='projects/demo-sa/databases/(default)/documents/users/fixture';
async function fixture(intendedDocuments='ñ𐐷🙂'.repeat(22000)){
 const b=new TextEncoder().encode(intendedDocuments),intendedDigest=Buffer.from(await webcrypto.subtle.digest('SHA-256',b)).toString('hex');
 return {protocol:'primary-initial-migration-manifest-v1',accountRoot:root,targetRoot:root+'/primaryGenerationsV1/g-fixture',generation:'g-fixture',operation:'op-initial',revision:1,
 reservationVersion:'2027-01-01T12:00:00.000000000Z',sourceReadTime:'2027-01-01T12:00:01.000000Z',sourceDigest:'a'.repeat(64),intendedDigest,count:3,
 coverage:{employees:0,positions:0,leaders:0,attendance:0,projectsV1:0,projectAliasesV1:0,'data/current':1,'data/settings':1,'projectRegistryV1/default':1},intendedDocuments};
}
const restore=pack=>reconstructPrimaryMigrationManifest({index:pack.index,chunks:pack.chunks,expectedIndexDigest:pack.indexDigest});
test('bounded byte chunks preserve UTF8 and exact manifest; neither function authorizes publication',async()=>{
 const m=await fixture(),pack=await partitionPrimaryMigrationManifest(m,{chunkBytes:65536});
 expect(pack.chunks.length).toBeGreaterThan(2);
 expect(pack.chunks.every(x=>x.data.length<=87384)).toBe(true);
 expect(await restore(pack)).toEqual({manifest:m,writeAuthorized:false,publicationAuthorized:false});
 expect(pack.publicationAuthorized).toBe(false);
});
test.each([
 x=>x.chunks.pop(),x=>x.chunks.push(x.chunks.at(-1)),x=>{[x.chunks[0],x.chunks[1]]=[x.chunks[1],x.chunks[0]];},
 x=>{const c=x.chunks[0];c.data=(c.data[0]==='A'?'B':'A')+c.data.slice(1);},
 x=>{x.index.metadata.operation='op-other';},x=>{x.index.descriptors[0].bytes--;},x=>{x.indexDigest='b'.repeat(64);}
])('missing, extra, reordered, changed chunk or mismatched immutable index rejects %#',async change=>{
 const m=await fixture(),payload=await partitionPrimaryMigrationManifest(m,{chunkBytes:65536}),candidate=JSON.parse(JSON.stringify(payload));
 change(candidate);await expect(restore(candidate)).rejects.toThrow();
});
test('intended root hash must already match canonical bytes, and no index can be self-authorized without an independently supplied digest',async()=>{
 const m=await fixture('abc');await expect(partitionPrimaryMigrationManifest({...m,intendedDigest:'c'.repeat(64)})).rejects.toThrow();
 const p=await partitionPrimaryMigrationManifest(m);
 await expect(reconstructPrimaryMigrationManifest({index:p.index,chunks:p.chunks})).rejects.toThrow();
});
test('large synthetic byte payload splits into bounded storage records and reconstructs exactly',async()=>{
 const m=await fixture('{"jornada":"ñ😀"}'.repeat(450000)),p=await partitionPrimaryMigrationManifest(m);
 expect(p.chunks.length).toBeGreaterThan(25);
 expect(p.chunks.every(x=>x.data.length<=349528)).toBe(true);
 expect((await restore(p)).manifest.intendedDocuments).toBe(m.intendedDocuments);
},30000);
