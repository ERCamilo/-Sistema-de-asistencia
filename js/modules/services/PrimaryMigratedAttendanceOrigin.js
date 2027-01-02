/** Inactive read-only migration origin proof for initial migration lab.
 * No production authentication, source-proof adoption or write permission.
 */
import {decodePrimarySourceDocuments,encodePrimarySourceDocuments} from './PrimarySourceDocumentCodec.js';
import {inspectPrimaryMigrationChunkIndex,reconstructPrimaryMigrationManifest} from './PrimaryMigrationManifestChunks.js';
const fail=()=>{throw Object.assign(Error('Migrated attendance origin requires review'),{code:'migration-attendance-origin-review'});};
const exact=(o,ks)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&[Object.prototype,null].includes(Object.getPrototypeOf(o))&&Reflect.ownKeys(o).length===ks.length&&ks.every(k=>{
 const d=Object.getOwnPropertyDescriptor(o,k);return d?.enumerable===true&&Object.prototype.hasOwnProperty.call(d,'value');
});
const time=x=>{
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}|\d{6}|\d{9}))?Z$/.exec(x);
 if(!m||m[1].startsWith('0000-')||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,19)!==m[1])fail();
 return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
};
const paths=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1','data/current','data/settings','projectRegistryV1/default'];
const LEGACY=['date','records','deviceId','updatedAt'],MINIMAL=['date','records'];
const MAX_SINGLE_MANIFEST=700000; // intentionally small lab shape; large persisted chunks not wired here
async function sha(text){
 if(typeof text!=='string'||text.length>MAX_SINGLE_MANIFEST||typeof globalThis.crypto?.subtle?.digest!=='function')fail();
 const bytes=new TextEncoder().encode(text);if(bytes.length>MAX_SINGLE_MANIFEST)fail();
 return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
}
const check=fn=>{if(typeof fn!=='function'||fn()!==true)fail();};
const fieldsOnly=(d,source)=>encodePrimarySourceDocuments([{name:d.name,fields:d.fields}],{root:source.root,generation:source.generation});
async function pinnedDocument(name,source,request,isCurrent){
 check(isCurrent);
 const r=await request({path:source.accountRoot.split('/documents/users/')[0]+'/documents:batchGet',body:{documents:[name],readTime:source.readTime}});
 check(isCurrent);
 if(r?.status!==200||r.server!==true||!Array.isArray(r.body)||r.body.length!==1||!exact(r.body[0],['found','readTime']))fail();
 const row=r.body[0],d=row.found;
 if(time(row.readTime)!==time(source.readTime)||!exact(d,['name','fields','createTime','updateTime'])||d.name!==name||
    time(d.createTime)>time(d.updateTime)||time(d.updateTime)>time(source.readTime))fail();
 // Snapshot raw data before further async reads.
 return JSON.parse(JSON.stringify(d));
}
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const stringField=x=>{if(!exact(x,['stringValue'])||typeof x.stringValue!=='string')fail();return x.stringValue;};
const intField=x=>{if(!exact(x,['integerValue'])||typeof x.integerValue!=='string'||! /^(0|[1-9][0-9]*)$/.test(x.integerValue)||!Number.isSafeInteger(Number(x.integerValue)))fail();return Number(x.integerValue);};
const MAX_CHUNKS_IN_LAB=512;
async function readChunkedManifest({source,request,isCurrent,raw,control,ctl,res}){
 const receiptName=source.accountRoot+'/primaryMigrationReceiptsV1/'+ctl.operation;
 const receipt=await pinnedDocument(receiptName,source,request,isCurrent),f=receipt.fields;
 if(!exact(f,['generation','operation','revision','reservationVersion','sourceDigest','intendedDigest','indexDigest','count','committedAt'])||
    time(receipt.createTime)!==time(receipt.updateTime)||time(receipt.updateTime)!==time(control.updateTime)||
    !exact(f.committedAt,['timestampValue'])||time(f.committedAt.timestampValue)>time(receipt.updateTime)||time(f.committedAt.timestampValue)<time(raw.createTime)||
    stringField(f.generation)!==source.generation||stringField(f.operation)!==ctl.operation||intField(f.revision)!==ctl.revision||
    stringField(f.reservationVersion)!==time(res.createTime)||stringField(f.intendedDigest)!==ctl.hash||intField(f.count)!==ctl.count||
    !hash(stringField(f.sourceDigest))||!hash(stringField(f.indexDigest))||
    !exact(raw.fields,['index','digest'])||stringField(raw.fields.digest)!==stringField(f.indexDigest))fail();
 const indexText=stringField(raw.fields.index),indexDigest=stringField(f.indexDigest);
 if(indexText.length>262144||new TextEncoder().encode(indexText).length>262144)fail();
 const index=JSON.parse(indexText);
 if(JSON.stringify(index)!==indexText)fail();
 const verified=await inspectPrimaryMigrationChunkIndex({index,expectedIndexDigest:indexDigest});check(isCurrent);
 if(verified.index.descriptors.length>MAX_CHUNKS_IN_LAB)fail();
 let readyTime=time(raw.createTime);const chunks=[];
 for(const d of verified.index.descriptors){
  const name=raw.name+'/chunks/'+String(d.index).padStart(4,'0'),chunk=await pinnedDocument(name,source,request,isCurrent);
  const created=time(chunk.createTime);
  if(created!==time(chunk.updateTime)||created<time(raw.createTime)||created>=time(control.updateTime)||
    !exact(chunk.fields,['index','data'])||intField(chunk.fields.index)!==d.index)fail();
  const data=stringField(chunk.fields.data);if(data.length!==4*Math.ceil(d.bytes/3))fail();
  if(created>readyTime)readyTime=created;chunks.push({index:d.index,data});
 }
 const recovered=await reconstructPrimaryMigrationManifest({index:verified.index,chunks,expectedIndexDigest:indexDigest});check(isCurrent);
 if(recovered.manifest.sourceDigest!==stringField(f.sourceDigest)||recovered.manifest.intendedDigest!==stringField(f.intendedDigest))fail();
 return {manifest:recovered.manifest,manifestDigest:indexDigest,readyTime,chunkProof:Object.freeze({receiptName,indexDigest,receiptUpdateTime:receipt.updateTime,chunkCount:chunks.length})};
}
export async function readInitialMigratedAttendanceOriginForLab({source,request,isCurrent,format='lab-single-manifest'}={}){
 // Called only after the existing source's frozen control/reservation binding.
 check(isCurrent);const ctl=source.generationControl.data,res=source.reservation;
 if(ctl.revision!==1||time(res.createTime)!==time(res.updateTime)||!['lab-single-manifest','lab-chunked-manifest'].includes(format))fail();
 const manifestName=source.accountRoot+'/primaryMigrationManifestsV1/'+ctl.operation;
 const raw=await pinnedDocument(manifestName,source,request,isCurrent);
 if(time(raw.createTime)!==time(raw.updateTime))fail();
 // Reread the same pinned control but retain physical commit revision.
 const control=await pinnedDocument(source.generationControl.document,source,request,isCurrent),cf=control.fields;
 if(!exact(cf,Object.keys(ctl))||Object.entries(ctl).some(([k,v])=>typeof v==='number'?
    !exact(cf[k],['integerValue'])||cf[k].integerValue!==String(v):!exact(cf[k],['stringValue'])||cf[k].stringValue!==v)||
    time(raw.createTime)>=time(control.updateTime))fail();
 let manifest,manifestDigest,readyTime,chunkProof=null;
 if(format==='lab-chunked-manifest'){
  ({manifest,manifestDigest,readyTime,chunkProof}=await readChunkedManifest({source,request,isCurrent,raw,control,ctl,res}));
 }else{
  if(!exact(raw.fields,['canonical']))fail();
  const canonical=stringField(raw.fields.canonical);
  if(canonical.length>MAX_SINGLE_MANIFEST)fail();
  manifest=JSON.parse(canonical);if(JSON.stringify(manifest)!==canonical)fail();
  manifestDigest=await sha(canonical);readyTime=time(raw.createTime);
  if(await sha(manifest.intendedDocuments)!==manifest.intendedDigest)fail();
 }
 const {validInitialMigrationManifestForLab}=await import('./PrimaryInitialMigrationManifest.js');check(isCurrent);
 if(!validInitialMigrationManifestForLab(manifest)||
    manifest.accountRoot!==source.accountRoot||manifest.targetRoot!==source.root||manifest.generation!==source.generation||
    manifest.operation!==ctl.operation||manifest.revision!==ctl.revision||manifest.count!==ctl.count||
    manifest.intendedDigest!==ctl.hash||manifest.reservationVersion!==time(res.createTime)||
    time(manifest.sourceReadTime)>=time(raw.createTime)||time(res.createTime)>time(manifest.sourceReadTime))fail();
 const intendedDigest=manifest.intendedDigest;
 const intended=decodePrimarySourceDocuments(manifest.intendedDocuments,{root:source.root,generation:source.generation}),
 current=decodePrimarySourceDocuments(source.encoded,{root:source.root,generation:source.generation});
 const counts=Object.fromEntries(paths.map(p=>[p,0]));
 if(intended.length!==manifest.count)fail();
 for(const d of intended){
  const rel=d.name.slice(source.root.length+1),p=paths.includes(rel)?rel:rel.split('/')[0];if(!paths.includes(p)||!exact(d,['name','fields']))fail();counts[p]++;
 }
 if(paths.some(p=>counts[p]!==manifest.coverage[p]))fail();
 const byName=new Map(intended.map(d=>[d.name,d])),days=[];
 for(const d of current){
  const minimal=exact(d.fields,MINIMAL),hasLegacyMetadata=exact(d.fields,LEGACY);
  if(!d.name.startsWith(source.root+'/attendance/')||!(minimal||hasLegacyMetadata))continue;
  const old=byName.get(d.name),created=time(d.createTime),updated=time(d.updateTime);
  if(!old||created!==updated||created<readyTime||created>=time(control.updateTime)||
    (hasLegacyMetadata&&(!exact(d.fields.updatedAt,['timestampValue'])||time(d.fields.updatedAt.timestampValue)>created||
    !exact(d.fields.deviceId,['stringValue'])||typeof d.fields.deviceId.stringValue!=='string'||!d.fields.deviceId.stringValue||
    d.fields.deviceId.stringValue.length>256||d.fields.deviceId.stringValue.trim()!==d.fields.deviceId.stringValue||/[\u0000-\u001f\u007f]/.test(d.fields.deviceId.stringValue)))||
    fieldsOnly(d,source)!==fieldsOnly(old,source))fail();
  days.push(Object.freeze({name:d.name,createTime:d.createTime,updateTime:d.updateTime,fieldDigest:await sha(fieldsOnly(d,source))}));check(isCurrent);
 }
 return Object.freeze({kind:'lab-initial-migration-origin-v1',manifestName,manifestDigest,intendedDigest,readTime:source.readTime,
    manifestCreateTime:raw.createTime,manifestReadyTime:readyTime,controlUpdateTime:control.updateTime,...(chunkProof?{chunkProof}:{}),days:Object.freeze(days),writeAuthorized:false,adoptionAuthorized:false});
}
