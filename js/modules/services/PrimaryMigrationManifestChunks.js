/** Inactive lab-only bounded encoding of a migration's already computed intention.
 * Not a storage writer, trusted index, stream reader, or permission to publish.
 * A trusted immutable caller must bind expectedIndexDigest before staging.
 */
const MAX_TOTAL=128*1024*1024,MAX_CHUNK=256*1024,MIN_CHUNK=64*1024,MAX_INDEX=256*1024;
const metadataKeys=['protocol','accountRoot','targetRoot','generation','operation','revision','reservationVersion','sourceReadTime','sourceDigest','intendedDigest','count','coverage'];
const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const exact=(o,ks)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&[Object.prototype,null].includes(Object.getPrototypeOf(o))&&Reflect.ownKeys(o).length===ks.length&&ks.every(k=>{
 const d=Object.getOwnPropertyDescriptor(o,k);return d?.enumerable===true&&own(d,'value');
});
const reject=()=>{throw Object.assign(Error('Migration manifest chunk requires review'),{code:'migration-manifest-chunk-review'});};
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const bounded=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const encoder=()=>new TextEncoder();
function decoder(){return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});}
async function sha(bytes){
 if(typeof globalThis.crypto?.subtle?.digest!=='function')reject();
 return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
}
function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
function metadata(m){
 if(!exact(m,metadataKeys)||m.protocol!=='primary-initial-migration-manifest-v1'||
 typeof m.accountRoot!=='string'||typeof m.targetRoot!=='string'||typeof m.generation!=='string'||typeof m.operation!=='string'||
 !/^projects\/[A-Za-z0-9_-]{1,128}\/databases\/\(default\)\/documents\/users\/[A-Za-z0-9_-]{1,128}$/.test(m.accountRoot)||
 !/^g-[A-Za-z0-9_-]{1,64}$/.test(m.generation)||!/^op-[A-Za-z0-9_-]{1,64}$/.test(m.operation)||
 m.targetRoot!==m.accountRoot+'/primaryGenerationsV1/'+m.generation||m.revision!==1||
 typeof m.reservationVersion!=='string'||m.reservationVersion.length>40||typeof m.sourceReadTime!=='string'||m.sourceReadTime.length>40||
 !hash(m.sourceDigest)||!hash(m.intendedDigest)||!bounded(m.count,1,100000)||!exact(m.coverage,paths)||
 paths.some(p=>!bounded(m.coverage[p],0,100000))||paths.reduce((n,p)=>n+m.coverage[p],0)!==m.count)reject();
 return Object.fromEntries(metadataKeys.map(k=>[k,k==='coverage'?Object.fromEntries(paths.map(p=>[p,m.coverage[p]])):m[k]]));
}
function toBase64(bytes){
 let str='';for(let o=0;o<bytes.length;o+=8192)str+=String.fromCharCode(...bytes.subarray(o,o+8192));
 return btoa(str);
}
function fromBase64(text,n){
 if(typeof text!=='string'||text.length!==4*Math.ceil(n/3)||!(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/).test(text))reject();
 const s=atob(text),out=new Uint8Array(s.length);for(let j=0;j<s.length;j++)out[j]=s.charCodeAt(j);
 if(out.length!==n||toBase64(out)!==text)reject();return out;
}
function normalizedIndex(index){
 if(!exact(index,['protocol','metadata','chunkBytes','totalBytes','descriptors'])||index.protocol!=='primary-migration-chunks-v1'||
 !bounded(index.chunkBytes,MIN_CHUNK,MAX_CHUNK)||!bounded(index.totalBytes,1,MAX_TOTAL)||
 !Array.isArray(index.descriptors)||index.descriptors.length!==Math.ceil(index.totalBytes/index.chunkBytes)||
 Object.keys(index.descriptors).length!==index.descriptors.length)reject();
 const head=metadata(index.metadata);
 const descriptors=Array.from(index.descriptors,(x,j)=>{
  const n=Math.min(index.chunkBytes,index.totalBytes-j*index.chunkBytes);
  if(!exact(x,['index','bytes','digest'])||x.index!==j||x.bytes!==n||!hash(x.digest))reject();
  return {index:j,bytes:n,digest:x.digest};
 });
 const out={protocol:index.protocol,metadata:head,chunkBytes:index.chunkBytes,totalBytes:index.totalBytes,descriptors};
 if(encoder().encode(JSON.stringify(out)).length>MAX_INDEX)reject();return out;
}
export async function partitionPrimaryMigrationManifest(manifest,{chunkBytes=MAX_CHUNK}={}){
 if(!exact(manifest,[...metadataKeys,'intendedDocuments'])||!bounded(chunkBytes,MIN_CHUNK,MAX_CHUNK)||
 typeof manifest.intendedDocuments!=='string'||manifest.intendedDocuments.length>MAX_TOTAL)reject();
 const head=metadata(Object.fromEntries(metadataKeys.map(k=>[k,manifest[k]]))),original=manifest.intendedDocuments,bytes=encoder().encode(original);
 if(!bounded(bytes.length,1,MAX_TOTAL)||decoder().decode(bytes)!==original||await sha(bytes)!==head.intendedDigest)reject();
 const descriptors=[],chunks=[];
 for(let o=0,j=0;o<bytes.length;o+=chunkBytes,j++){
  const part=bytes.subarray(o,Math.min(o+chunkBytes,bytes.length)),digest=await sha(part);
  descriptors.push({index:j,bytes:part.length,digest});chunks.push({index:j,data:toBase64(part)});
 }
 const index=freeze(normalizedIndex({protocol:'primary-migration-chunks-v1',metadata:head,chunkBytes,totalBytes:bytes.length,descriptors}));
 return freeze({index,indexDigest:await sha(encoder().encode(JSON.stringify(index))),chunks,writeAuthorized:false,publicationAuthorized:false});
}
// Read-only verified index inspection before requesting any chunk path.
export async function inspectPrimaryMigrationChunkIndex({index,expectedIndexDigest}={}){
 if(!hash(expectedIndexDigest))reject();
 const canonical=normalizedIndex(index);
 if(await sha(encoder().encode(JSON.stringify(canonical)))!==expectedIndexDigest)reject();
 return freeze({index:canonical,writeAuthorized:false,publicationAuthorized:false});
}
export async function reconstructPrimaryMigrationManifest({index,chunks,expectedIndexDigest}={}){
 if(!hash(expectedIndexDigest))reject();
 const canonical=normalizedIndex(index);
 if(!Array.isArray(chunks)||chunks.length!==canonical.descriptors.length||Object.keys(chunks).length!==chunks.length)reject();
 // Snapshot caller evidence before asynchronous hash checks.
 const pieces=Array.from(chunks,(x,j)=>{
  if(!exact(x,['index','data'])||x.index!==j||typeof x.data!=='string'||x.data.length!==4*Math.ceil(canonical.descriptors[j].bytes/3))reject();
  return {index:j,data:x.data};
 });
 if(await sha(encoder().encode(JSON.stringify(canonical)))!==expectedIndexDigest)reject();
 const joined=new Uint8Array(canonical.totalBytes);
 for(let j=0;j<pieces.length;j++){
  const descriptor=canonical.descriptors[j],bytes=fromBase64(pieces[j].data,descriptor.bytes);
  if(await sha(bytes)!==descriptor.digest)reject();
  joined.set(bytes,j*canonical.chunkBytes);
 }
 if(await sha(joined)!==canonical.metadata.intendedDigest)reject();
 const intendedDocuments=decoder().decode(joined);
 return freeze({manifest:{...canonical.metadata,intendedDocuments},writeAuthorized:false,publicationAuthorized:false});
}
